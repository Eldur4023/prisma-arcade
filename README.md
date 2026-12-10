# Prisma Arcade

Biblioteca de juegos de escritorio con aspecto de tienda de juegos y ventana de cristal (transparente, con desenfoque de KDE),
hecha con [Lux](vendor/lux) igual que Lux Mail: ventana GTK/WebKit, backend en LuxScript, un solo binario.

Una sola biblioteca, sin separar por origen:

- **Lutris**: los juegos instalados se importan solos de `~/.local/share/lutris/pga.db` (solo lectura) y se lanzan con
  `lutris lutris:rungameid/N`. Lutris sigue instalando y configurando (Wine, DXVK, runners) y guarda su tiempo de juego.
- **Linux**: binario, script o AppImage (se le da permiso de ejecución al añadirlo).
- **Windows**: `.exe` con `umu-run` si está instalado, si no `wine` (prefijo opcional por juego).
- **Consolas**: ROM + emulador. Un emulador es un binario, un AppImage o un Flatpak; se reconoce por el nombre
  (Eden, yuzu, Citron, Ryujinx, Cemu, Dolphin, Azahar, melonDS, mGBA, RPCS3, PCSX2, DuckStation, PPSSPP, xemu, Flycast,
  RetroArch con núcleo por plataforma…). Se pueden instalar desde Flathub en la pestaña Emuladores, y escanear una carpeta de ROMs.

Prisma Arcade mide el tiempo de los juegos que lanza él (cada juego corre en su propia sesión; DETENER mata el grupo entero).
Errores de arranque en `~/.local/share/lux-desktop/prisma-arcade/data/logs/<id>.log`.

**Imágenes**: carátula, cabecera y logo se buscan solas en segundo plano: Steam (los de Lutris por su `steamid` en lutris.net,
el resto por nombre), libretro-thumbnails para ROMs clásicas (por el nombre No-Intro del fichero) y SteamGridDB si se pone una
clave en Ajustes (cubre Switch, Wii U, PS3…). Menú ⚙ de un juego → «Buscar imágenes en Internet» para repetir; Propiedades
para elegir una propia.

**Copia a la biblioteca**: al añadir un juego (no los de Lutris) se copia a la carpeta de juegos (`~/Games/Prisma Arcade`, cambiable en
Ajustes): la ROM o el AppImage solos, o la carpeta entera de un `.exe`/binario/`.cue` (nunca carpetas como `~` o Descargas). Al
terminar, el juego se lanza desde la copia y la app avisa de que el original sobra, con un botón para mandarlo a la papelera
(solo si la copia está completa; se puede recuperar). Quitar un juego ofrece mandar también su copia a la papelera.

## Windows

El mismo binario se compila para Windows con MinGW (ventana WebView2, cristal con el fondo Acrylic de Windows 11). En Windows no hay
Lutris ni Flatpak; los `.exe` se lanzan directamente, los emuladores son sus `.exe` y un juego de Linux se lanza por WSL. Copia nativa,
Papelera de reciclaje (PowerShell) e imágenes con el `curl` que trae Windows 10/11. DETENER termina el proceso lanzado (no su árbol).

    ./tools/package-windows.sh     # build-win/prisma-arcade.exe y dist/PrismaArcade-Setup.exe (necesita mingw-w64 y nsis)

Probado bajo Wine en modo servidor (`prisma-arcade.exe --service 7999`: API, copia, rutas); la ventana WebView2 está sin probar en un Windows real.

## Compilar e instalar

    cmake -S . -B build && cmake --build build --target prisma-arcade -j$(nproc)
    ./deploy/install.sh          # ~/.local/bin/prisma-arcade + lanzador en el menú (Juegos), sin root

Datos: `~/.local/share/lux-desktop/prisma-arcade/` (`data/prisma-arcade.db`, imágenes en `data/art/`).
