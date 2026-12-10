#!/usr/bin/env bash
# Installs Prisma Arcade for the current user (no root): binary, icon and launcher.
#
#   ./deploy/install.sh               install or update
#   ./deploy/install.sh --uninstall   remove it (the library, ~/Games/Prisma Arcade, is kept)
#
# First: cmake -S . -B build && cmake --build build --target prisma-arcade
set -euo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd)
BIN_DIR=$HOME/.local/bin
APPS=$HOME/.local/share/applications
ICON=$HOME/.local/share/icons/hicolor/256x256/apps/prisma-arcade.png

if [ "${1:-}" = "--uninstall" ]; then
  rm -f "$BIN_DIR/prisma-arcade" "$APPS/prisma-arcade.desktop" "$ICON"
  update-desktop-database -q "$APPS" 2>/dev/null || true
  echo "Uninstalled. Your library was kept."
  exit 0
fi

[ -x "$HERE/build/prisma-arcade" ] || { echo "build/prisma-arcade is missing: build it first (cmake --build build --target prisma-arcade)" >&2; exit 1; }
# `install` removes the target before copying: it works even while Prisma Arcade is open.
install -Dm 0755 "$HERE/build/prisma-arcade" "$BIN_DIR/prisma-arcade"
install -Dm 0644 "$HERE/app/icon.png" "$ICON"
install -Dm 0644 "$HERE/deploy/prisma-arcade.desktop" "$APPS/prisma-arcade.desktop"
# Absolute path in Exec: the launcher works even if ~/.local/bin is not in the desktop session's PATH.
sed -i "s|^Exec=prisma-arcade$|Exec=$BIN_DIR/prisma-arcade|" "$APPS/prisma-arcade.desktop"
gtk-update-icon-cache -qf "$HOME/.local/share/icons/hicolor" 2>/dev/null || true
update-desktop-database -q "$APPS" 2>/dev/null || true
echo "Done. Open it from the applications menu (Games → Prisma Arcade) or with: $BIN_DIR/prisma-arcade"
