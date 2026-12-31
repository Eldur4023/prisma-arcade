# Prisma Arcade

A desktop game library with a game-store look and a glass window (transparent, with KDE / Windows 11 blur),
built with [Lux](vendor/lux): a GTK/WebKit (Linux) or WebView2 (Windows) window, a LuxScript backend, one binary.

The interface is in English by default; Spanish, Italian, French and German are available in Settings → Appearance → Language.

## Download

Get the latest build from [Releases](../../releases/latest):

| File | What |
|---|---|
| `PrismaArcade-Setup.exe` | Windows installer (per user, no admin rights) |
| `PrismaArcade-Portable-Windows.zip` | Windows portable folder (needs the WebView2 runtime, already in Windows 10/11) |
| `PrismaArcade-Portable-Linux.tar.gz` | Linux portable folder (needs GTK 3 and WebKitGTK 4.1) |

Prisma Arcade updates itself: on start it checks the latest GitHub release and, if there is a newer one, offers to
download it and put it in place of the program. No compiler or git is needed.

## One library for everything

- **Lutris** (optional import): installed Wine and Linux games are read from `~/.local/share/lutris/pga.db` and
  their YAML (read only) and become regular Prisma Arcade games: their `.exe` and Wine prefix, or their binary.
  Prisma Arcade launches and tracks them itself; Lutris is not needed to play them.
- **Linux**: a binary, script or AppImage.
- **Windows**: an `.exe`, with `umu-run` if installed, otherwise `wine` (default prefix inside the library).
- **Consoles**: ROM + emulator. An emulator is a binary, an AppImage or a Flatpak, recognised by its name
  (Eden, yuzu, Citron, Ryujinx, Cemu, Dolphin, Azahar, melonDS, mGBA, RPCS3, PCSX2, DuckStation, PPSSPP, xemu, Flycast,
  RetroArch with a core per platform…). Emulators can be installed from Flathub in the Emulators tab, and a ROM folder
  can be scanned. Emulator games open in fullscreen (can be turned off in Settings).

Prisma Arcade tracks playtime for the games it launches (each runs in its own session; STOP kills the whole group), with
the Play button updating live (starting, running, stopped). Games can be sorted into your own categories.

**Images**: cover, header and logo are found in the background: Steam (Lutris games by their `steamid`, the rest by
name), the Nintendo eShop (Switch, 3DS, Wii U), Wikimedia Commons (logos), libretro-thumbnails (classic ROMs, by No-Intro
file name) and SteamGridDB if a key is set in Settings. A game's ⚙ menu → "Find images online" retries; Properties picks your own.

**Copy to the library**: when a game or emulator is added (not Lutris ones), it is copied into the library folder:
a ROM or AppImage alone, or the whole folder of an `.exe`/binary/`.cue` (never folders like `~` or Downloads). When it's
done, it launches from the copy and the app offers to send the original to the trash (only if the copy is complete).

**Games on disc** (DVD, Blu-ray, USB…): a game's ⚙ menu → "Prepare for disc" writes a `.prisma-arcade/` folder
(`game.json` with the game's id, its SteamGridDB id, name, platform and executable path, plus its images, looked up
first if missing) into the game's folder; burn that folder's contents.
Or do it all from "Add a game" → "Or put it on a disc": pick a mounted drive (the game is copied to `<name>/` on it,
`.prisma-arcade/` is written to its root once the copy is complete, and the drive is renamed after the game through
udisks, or `label` on Windows) or a DVD burner (burned with `xorriso` on Linux, which must be installed, or IMAPI2 in
UDF on Windows: `app/burn.ps1`). Such a game lives on its disc: the library keeps its id and its path inside the disc,
never where it's mounted, so Play looks for the mounted disc with that id (any drive letter, any label) and asks you
to insert it when it isn't there. Adding a game from a disc without copying it to the library works the same way.

Every game gets a universal id, `<source>-<that source's own id>`, the same on every machine:
`steam-<appid>` for PC games on Steam (from a `steam_appid.txt` next to the executable, else the store); `nds-`, `3ds-`, `gba-` + the 4-letter game code and `wii-`, `gc-` + the 6-character
disc id, read from the ROM's header (`.nds`, `.3ds`/`.cci`/unencrypted `.cia`, `.gba`, `.iso`/`.gcm`/`.wbfs`/`.rvz`/`.ciso`);
`ps1-`, `ps2-`, `psp-` + the disc's serial (`SYSTEM.CNF` / `UMD_DATA.BIN` in `.iso`, raw `.bin` or `.cue`; `PARAM.SFO` in a `.pbp`);
`switch-<title id>` from the file name, from inside an `.xci`/`.nsp` (its ticket, or an NCA header decrypted with the
`header_key` of the `prod.keys` your Switch emulator already has; Linux, with `openssl`) or, after the first launch,
from the emulator's log, with updates mapped to their base game and name, icon and banner from api.nlib.cc; `gog-<id>` from a GOG
install's `goggame-<id>.info`; `sgdb-<id>` for what only SteamGridDB knows (old PC games, Valorant…, with a key);
`unknown-<uuid>` otherwise. A catalog built from the No-Intro and Redump lists in libretro-database (downloaded per
system the first time it's needed) names a ROM from its code when it's added (Steam, GOG and SteamGridDB ids are named by their stores), and gives libretro-thumbnails its exact
name. Covers for DS, 3DS, Wii and GameCube come from GameTDB by that code. A disc is recognized by its id, or by its
SteamGridDB id when it was burned in another library.
When a Prisma Arcade disc is mounted (only a drive mounted in the last 15 s: preparing a game onto a USB stick that is
already plugged in does not launch it), a game of your library with that id is launched (its library
copy: nothing on the disc runs unless you added it); an unknown one opens "Add a game", filled in and with the disc's
images. With Prisma Arcade closed, a systemd user unit (`prisma-arcade-disc.path`, set up by `deploy/install.sh`) opens it
when such a disc is mounted. On Windows, drives D: to Z: are checked while the app is open.

## Nintendo 3DS saves

Prisma Arcade keeps the saves of a real console and those of the emulator (Azahar) in step, through the SaveSync app on a 3DS
with custom firmware. Right-click a 3DS game → **Manage save files** shows a QR code: on the console, on the same Wi-Fi, open
SaveSync, pick the game and point the camera at it. Whichever save is newer replaces the other:

- If only one side changed since the last sync, that one is the newer. If both did (or they never synced), the one played last.
- When that can't be told (saves on cartridges have no date), you choose.
- The save that is replaced is never lost: the console keeps it in `sdmc:/3ds/savesync/backups/`, this computer as a version.

Settings → "Sync saves with the console" turns it on or off, and shows the address and key to type by hand instead. While Prisma Arcade is open it listens on TCP port 8790 of your home network (allow it in the firewall, for
example `sudo ufw allow from 192.168.1.0/24 to any port 8790 proto tcp`); it is plain HTTP with a key, so don't open that
port to the internet. The library's own API stays on this computer only.

- Without the code, the console uploads and downloads when you ask it to. Prisma Arcade brings the console's save before launching a 3DS game and
  stores yours when it ends. If both sides changed, nothing is touched and the game's page asks which one to keep.
- Every version is kept in `.prisma/data/console-saves/`; none is ever deleted.
- Games are matched by the title ID in the ROM (`.3ds`, `.cci`, `.cxi`, `.cia`, not encrypted). Open a game once in the emulator
  before bringing its save from the console.
- Other saves the console uploads (homebrew, ports) are stored too, but not converted: a port's save is not the PC game's.

`python3 tests/console_test.py` tests all of it with `build/prisma-arcade`.

## Portable

Everything lives in the library folder (`~/Games/Prisma Arcade` by default, changeable in Settings): copied games and
emulators, the emulators' settings and saves (`Emuladores/<name>/`, via `XDG_*_HOME` or Flatpak `--env`), the Wine
prefix (`Wine/`) and the app's data (`.prisma/`: database, images). Copy the folder to another disk or machine, choose it
in Settings, and paths are fixed on the next start.

A `portable.txt` next to the executable makes the executable's folder the library, and nothing is written outside it.
The portable downloads come with it.

## Build

Linux:

    cmake -S . -B build && cmake --build build --target prisma-arcade -j$(nproc)
    ./deploy/install.sh          # ~/.local/bin/prisma-arcade + menu launcher (Games), no root

Windows, cross-compiled from Linux (needs `mingw-w64` and `nsis`):

    ./tools/package-windows.sh   # build-win/prisma-arcade.exe and dist/PrismaArcade-Setup.exe

All release files at once: `./tools/package-portable.sh`. Pushing a `v*` tag builds and publishes them through
GitHub Actions (`.github/workflows/release.yml`), which also stamps the tag's version into `app/update.lux`.

On Windows there is no Lutris or Flatpak: `.exe` files launch directly, emulators are their `.exe`, and a Linux game
runs through WSL. Native copy, Recycle Bin (PowerShell) and images with the `curl` that ships with Windows 10/11.
