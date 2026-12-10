#!/usr/bin/env bash
# Versiones portátiles: una carpeta "Prisma Arcade" con el programa y portable.txt. Con ese fichero al lado,
# la carpeta del programa es la biblioteca y no se escribe nada fuera de ella (ver src/runtime.cpp).
#   dist/PrismaArcade-Portable-Linux.tar.gz   (necesita GTK 3 y WebKitGTK 4.1 instalados en el sistema)
#   dist/PrismaArcade-Portable-Windows.zip    (necesita el runtime de WebView2, que ya traen Windows 10/11)
set -euo pipefail
cd "$(dirname "$0")/.."

cmake -S . -B build -DCMAKE_BUILD_TYPE=Release >/dev/null
cmake --build build --target prisma-arcade -j"$(nproc)"
./tools/package-windows.sh >/dev/null

stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

make_dir() {   # $1 = binario
    local d="$stage/$2/Prisma Arcade"
    mkdir -p "$d"
    cp "$1" "$d/"
    cat > "$d/portable.txt" <<'EOF'
Prisma Arcade portátil.

Mientras este fichero esté junto al programa, esta carpeta es la biblioteca: los juegos y emuladores que
añadas se copian aquí, y aquí se guardan los datos de la app (.prisma), la configuración y las partidas de
los emuladores (Emuladores/) y el prefijo de Wine (Wine/). Fuera de la carpeta no se escribe nada.

Para llevártela a otra máquina, copia la carpeta entera. Borra este fichero para usar la instalación normal
(~/Games/Prisma Arcade).
EOF
}

make_dir build/prisma-arcade linux
strip "$stage/linux/Prisma Arcade/prisma-arcade"
make_dir build-win/prisma-arcade.exe windows

mkdir -p dist
tar -C "$stage/linux" -czf dist/PrismaArcade-Portable-Linux.tar.gz "Prisma Arcade"
(cd "$stage/windows" && rm -f "$OLDPWD/dist/PrismaArcade-Portable-Windows.zip" && zip -qr "$OLDPWD/dist/PrismaArcade-Portable-Windows.zip" "Prisma Arcade")
ls -lh dist/PrismaArcade-Portable-*
