#!/usr/bin/env bash
# Compila para Windows desde Linux (MinGW-w64) y genera dist/PrismaArcade-Setup.exe (NSIS).
# Necesita: x86_64-w64-mingw32-g++-posix (apt install mingw-w64) y makensis (apt install nsis).
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
# respack corre en ESTA máquina: primero la compilación de Linux.
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release >/dev/null
cmake --build build --target respack -j"$(nproc)"
cmake -S . -B build-win -DCMAKE_BUILD_TYPE=Release -DCMAKE_SYSTEM_NAME=Windows \
  -DCMAKE_C_COMPILER=x86_64-w64-mingw32-gcc-posix -DCMAKE_CXX_COMPILER=x86_64-w64-mingw32-g++-posix \
  -DCMAKE_RC_COMPILER=x86_64-w64-mingw32-windres -DLUX_HOST_RESPACK="$ROOT/build/respack" >/dev/null
cmake --build build-win --target prisma-arcade -j"$(nproc)"
mkdir -p dist
makensis -V2 -DSRC="$ROOT/build-win" -DOUT="$ROOT/dist/PrismaArcade-Setup.exe" "$ROOT/deploy/windows/installer.nsi"
echo "$ROOT/dist/PrismaArcade-Setup.exe ($(du -h dist/PrismaArcade-Setup.exe | cut -f1))"
