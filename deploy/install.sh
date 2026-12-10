#!/usr/bin/env bash
# Instala Prisma Arcade para el usuario actual (sin root): binario, icono y lanzador.
#
#   ./deploy/install.sh               instalar o actualizar
#   ./deploy/install.sh --uninstall   quitarlo (no borra la biblioteca: ~/.local/share/lux-desktop/prisma-arcade)
#
# Antes: cmake -S . -B build && cmake --build build --target prisma-arcade
set -euo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd)
BIN_DIR=$HOME/.local/bin
APPS=$HOME/.local/share/applications
ICON=$HOME/.local/share/icons/hicolor/256x256/apps/prisma-arcade.png

if [ "${1:-}" = "--uninstall" ]; then
  rm -f "$BIN_DIR/prisma-arcade" "$APPS/prisma-arcade.desktop" "$ICON"
  update-desktop-database -q "$APPS" 2>/dev/null || true
  echo "Desinstalado. Tu biblioteca se ha conservado."
  exit 0
fi

[ -x "$HERE/build/prisma-arcade" ] || { echo "falta build/prisma-arcade: compila primero (cmake --build build --target prisma-arcade)" >&2; exit 1; }
# `install` borra el destino antes de copiar: sirve aunque Prisma Arcade esté abierto.
install -Dm 0755 "$HERE/build/prisma-arcade" "$BIN_DIR/prisma-arcade"
install -Dm 0644 "$HERE/app/icon.png" "$ICON"
install -Dm 0644 "$HERE/deploy/prisma-arcade.desktop" "$APPS/prisma-arcade.desktop"
# Ruta absoluta en Exec: el lanzador funciona aunque ~/.local/bin no esté en el PATH de la sesión gráfica.
sed -i "s|^Exec=prisma-arcade$|Exec=$BIN_DIR/prisma-arcade|" "$APPS/prisma-arcade.desktop"
gtk-update-icon-cache -qf "$HOME/.local/share/icons/hicolor" 2>/dev/null || true
update-desktop-database -q "$APPS" 2>/dev/null || true
echo "Listo. Ábrelo desde el menú de aplicaciones (Juegos → Prisma Arcade) o con: $BIN_DIR/prisma-arcade"
