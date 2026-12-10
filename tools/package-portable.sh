#!/usr/bin/env bash
# Portable builds: a "Prisma Arcade" folder with the program and portable.txt. With that file next to it, the
# program's folder is the library and nothing is written outside it (see src/runtime.cpp).
#   dist/PrismaArcade-Portable-Linux.tar.gz   (needs GTK 3 and WebKitGTK 4.1 installed on the system)
#   dist/PrismaArcade-Portable-Windows.zip    (needs the WebView2 runtime, already in Windows 10/11)
# Plus the bare binaries the in-app updater downloads (app/update.lux):
#   dist/prisma-arcade-linux-x86_64, dist/prisma-arcade-windows-x86_64.exe
set -euo pipefail
cd "$(dirname "$0")/.."

cmake -S . -B build -DCMAKE_BUILD_TYPE=Release >/dev/null
cmake --build build --target prisma-arcade -j"$(nproc)"
./tools/package-windows.sh >/dev/null

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

make_dir() {   # $1 = binary, $2 = system
    local d="$stage/$2/Prisma Arcade"
    mkdir -p "$d"
    cp "$1" "$d/"
    cat > "$d/portable.txt" <<'EOF'
Prisma Arcade, portable.

While this file sits next to the program, this folder is the library: the games and emulators you add are
copied here, and here live the app's data (.prisma), the emulators' settings and saves (Emuladores/) and the
Wine prefix (Wine/). Nothing is written outside the folder.

To take it to another machine, copy the whole folder. Delete this file to use the regular install
(~/Games/Prisma Arcade).
EOF
}

make_dir build/prisma-arcade linux
strip "$stage/linux/Prisma Arcade/prisma-arcade"
make_dir build-win/prisma-arcade.exe windows

mkdir -p dist
tar -C "$stage/linux" -czf dist/PrismaArcade-Portable-Linux.tar.gz "Prisma Arcade"
(cd "$stage/windows" && rm -f "$OLDPWD/dist/PrismaArcade-Portable-Windows.zip" && zip -qr "$OLDPWD/dist/PrismaArcade-Portable-Windows.zip" "Prisma Arcade")
cp "$stage/linux/Prisma Arcade/prisma-arcade" dist/prisma-arcade-linux-x86_64
cp build-win/prisma-arcade.exe dist/prisma-arcade-windows-x86_64.exe
ls -lh dist/
