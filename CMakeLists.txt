cmake_minimum_required(VERSION 3.20)
project(prisma-arcade CXX C)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release CACHE STRING "" FORCE)
endif()

# ── Lux, vendored as plain source (vendor/lux, copied in as-is, not a git
# submodule: no network dependency to build this project once cloned) ───────
# Built exactly as Lux itself builds it -- nothing here patches its
# CMakeLists.txt or its source. LUX_EXAMPLES/LUX_FUZZ are switched off only
# because this project has no use for Lux's own examples or fuzz harnesses,
# not because anything about them is incompatible.
set(LUX_EXAMPLES OFF CACHE BOOL "" FORCE)
set(LUX_FUZZ     OFF CACHE BOOL "" FORCE)

# Windows has no system libsqlite3: build the vendored amalgamation and hand it to Lux's own
# find_path/find_library by pre-setting their cache variables -- vendor/lux's CMakeLists stays untouched.
if(WIN32)
    add_library(sqlite3_vendored STATIC third_party/sqlite/sqlite3.c)
    target_compile_definitions(sqlite3_vendored PRIVATE SQLITE_ENABLE_FTS5 SQLITE_THREADSAFE=1 SQLITE_OMIT_LOAD_EXTENSION)
    set(SQLITE3_INC ${CMAKE_CURRENT_SOURCE_DIR}/third_party/sqlite CACHE PATH "" FORCE)
    set(SQLITE3_LIB sqlite3_vendored CACHE STRING "" FORCE)
    # app.lux imports gzip, and Lux silently skips that module without zlib: the app would then build but not start.
    # libz.a by name: a plain "z" finds libz.dll.a first, and users don't have zlib1.dll.
    find_path(LUX_LUX_GZIP_H_zlib_h zlib.h HINTS /usr/x86_64-w64-mingw32/include REQUIRED)
    find_library(LUX_LUX_GZIP_L_z NAMES libz.a HINTS /usr/x86_64-w64-mingw32/lib REQUIRED)
endif()

add_subdirectory(vendor/lux EXCLUDE_FROM_ALL)


# Lux's own CMakeLists.txt already finds this, but the resulting imported
# target isn't guaranteed visible back up in this scope -- cheap and
# idempotent to ask for it again here.
set(THREADS_PREFER_PTHREAD_FLAG ON)
find_package(Threads REQUIRED)

# ── Window shell ──────────────────────────────────────────────────────────
# Linux: GTK3 + WebKitGTK. Windows: WebView2 (webview.h's EDGE backend; needs only WebView2.h, vendored in
# third_party/webview2, and the Evergreen runtime that Windows 10/11 already have).
# respack runs on the BUILD machine: a cross build passes the host one, -DLUX_HOST_RESPACK=build/respack.
if(WIN32 AND CMAKE_CROSSCOMPILING)
    if(NOT LUX_HOST_RESPACK)
        message(FATAL_ERROR "Cross build: build respack on the host first and pass -DLUX_HOST_RESPACK=<path>")
    endif()
    add_executable(respack IMPORTED)
    set_target_properties(respack PROPERTIES IMPORTED_LOCATION ${LUX_HOST_RESPACK})
else()
    add_executable(respack tools/respack/respack.cpp)
    target_include_directories(respack PRIVATE include)
endif()
if(WIN32)
    set(LUX_WEBVIEW2_INCLUDE_DIR ${CMAKE_CURRENT_SOURCE_DIR}/third_party/webview2)
else()
    find_package(PkgConfig REQUIRED)
    pkg_check_modules(LUX_GTK REQUIRED gtk+-3.0)
    pkg_check_modules(LUX_WEBKIT QUIET webkit2gtk-4.1)
    if(NOT LUX_WEBKIT_FOUND)
        pkg_check_modules(LUX_WEBKIT REQUIRED webkit2gtk-4.0)
    endif()
endif()

# Shared by every target that embeds the Lux runtime + native window
# (the packaged `app` binary below).
function(_lux_desktop_link name)
    target_include_directories(${name} PRIVATE
        ${CMAKE_CURRENT_SOURCE_DIR}/include
        ${CMAKE_CURRENT_SOURCE_DIR}/third_party
        ${LUX_GTK_INCLUDE_DIRS} ${LUX_WEBKIT_INCLUDE_DIRS})
    if(WIN32)
        target_include_directories(${name} PRIVATE ${LUX_WEBVIEW2_INCLUDE_DIR})
        target_compile_definitions(${name} PRIVATE WIN32_LEAN_AND_MEAN NOMINMAX UNICODE _UNICODE)
        set_target_properties(${name} PROPERTIES WIN32_EXECUTABLE ON)
        # Sin DLLs de MinGW que repartir; --allow-multiple-definition: ld duplica el TLS init de los thread_local inline
        # bajo --whole-archive.
        target_link_options(${name} PRIVATE -static -static-libgcc -static-libstdc++ -Wl,--allow-multiple-definition)
        target_link_libraries(${name} PRIVATE ole32 oleaut32 shlwapi shell32 version advapi32 user32 gdi32 comdlg32 comctl32 dwmapi ws2_32)
    else()
        target_link_directories(${name} PRIVATE
            ${LUX_GTK_LIBRARY_DIRS} ${LUX_WEBKIT_LIBRARY_DIRS})
    endif()
    # --whole-archive: liblux_script.a is linked member-by-member, and a
    # module .cpp with nothing else in this binary referencing it (true of
    # sqlite/hash/regex/... whenever the app doesn't happen to call
    # window_config() into pulling it in some other way) would otherwise be
    # silently dropped -- along with the LUX_REGISTER_MODULE side effect
    # that makes `import <it>` work at all. Same trick Lux's own
    # lux_link_script() uses for lux-bin (vendor/lux/CMakeLists.txt), just
    # not reachable from here since that function's scope does not extend
    # back up past add_subdirectory().
    target_link_libraries(${name} PRIVATE
        -Wl,--whole-archive lux_script -Wl,--no-whole-archive
        lux Threads::Threads
        ${LUX_GTK_LIBRARIES} ${LUX_WEBKIT_LIBRARIES})
endfunction()

# Declares one app: DIR's own directory (LuxScript + templates + static
# assets -- window title/size included, see app/app.lux's `window:` block)
# gets embedded into a single native executable called NAME. Nothing about
# the app is read at configure time beyond its file list -- respack runs at
# BUILD time, so editing app.lux and rebuilding is enough, no need to
# reconfigure, and nothing here needs editing when the app's own config
# changes.
function(add_lux_desktop_app name)
    cmake_parse_arguments(APP "" "DIR;ID" "" ${ARGN})
    if(NOT APP_DIR)
        message(FATAL_ERROR "add_lux_desktop_app(${name}): DIR is required")
    endif()
    if(NOT APP_ID)
        set(APP_ID ${name})
    endif()

    file(GLOB_RECURSE _app_files CONFIGURE_DEPENDS ${APP_DIR}/*)
    # ./data/ is the app's own RUNTIME state (SQLite database, WAL files):
    # never embedded into the binary -- extracting a stale build-time copy
    # over it at boot would destroy the user's library.
    list(FILTER _app_files EXCLUDE REGEX "${APP_DIR}/data/.*")
    set(_generated ${CMAKE_CURRENT_BINARY_DIR}/generated/${name}_resources.cpp)
    add_custom_command(
        OUTPUT  ${_generated}
        COMMAND respack ${APP_DIR} ${_generated}
        DEPENDS respack ${_app_files}
        COMMENT "luxdesktop: embedding resources for ${name}"
        VERBATIM
    )

    set(_lux_main ${CMAKE_CURRENT_SOURCE_DIR}/vendor/lux/src/lux_script/main.cpp)
    set_source_files_properties(${_lux_main} PROPERTIES COMPILE_DEFINITIONS LUX_EMBEDDED)
    add_executable(${name} src/runtime.cpp src/desktop_window.cpp src/savetar.cpp ${_lux_main} ${_generated})
    target_compile_definitions(${name} PRIVATE LUXDESKTOP_APP_ID="${APP_ID}")
    _lux_desktop_link(${name})
endfunction()

# ── The app ──
add_lux_desktop_app(prisma-arcade DIR ${CMAKE_CURRENT_SOURCE_DIR}/app ID prisma-arcade)
