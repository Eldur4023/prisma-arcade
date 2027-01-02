#!/usr/bin/env bash
# Cross-compiles for Windows from Linux (MinGW-w64) and builds dist/PrismaArcade-Setup.exe (NSIS).
# Needs x86_64-w64-mingw32-g++-posix (apt install mingw-w64), zlib for it (apt install libz-mingw-w64-dev) and makensis (apt install nsis).
# VERSION (e.g. 0.2.0) goes into the installer; the release workflow sets it.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
# respack runs on THIS machine: the Linux build comes first.
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release >/dev/null
cmake --build build --target respack -j"$(nproc)"
cmake -S . -B build-win -DCMAKE_BUILD_TYPE=Release -DCMAKE_SYSTEM_NAME=Windows \
  -DCMAKE_C_COMPILER=x86_64-w64-mingw32-gcc-posix -DCMAKE_CXX_COMPILER=x86_64-w64-mingw32-g++-posix \
  -DCMAKE_RC_COMPILER=x86_64-w64-mingw32-windres -DLUX_HOST_RESPACK="$ROOT/build/respack" >/dev/null
cmake --build build-win --target prisma-arcade -j"$(nproc)"
mkdir -p dist
makensis -V2 -DVERSION="${VERSION:-0.1.0}" -DSRC="$ROOT/build-win" -DOUT="$ROOT/dist/PrismaArcade-Setup.exe" "$ROOT/deploy/windows/installer.nsi"
echo "$ROOT/dist/PrismaArcade-Setup.exe ($(du -h dist/PrismaArcade-Setup.exe | cut -f1))"
