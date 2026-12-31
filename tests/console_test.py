#!/usr/bin/env python3
"""python3 tests/console_test.py [build/prisma-arcade]: the 3DS saves, end to end, in a scratch home without a window.

The console is this script speaking its HTTP; the emulator is a script called azahar that writes a save.
"""
import http.client, io, json, os, signal, socket, sqlite3, struct, subprocess, sys, tarfile, tempfile, time, urllib.parse, urllib.request
from pathlib import Path

EXE = str(Path(sys.argv[1] if len(sys.argv) > 1 else "build/prisma-arcade").resolve())
ID = "0004000000123400"


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait(what, f, seconds=20):
    end = time.time() + seconds
    while time.time() < end:
        try:
            if r := f():
                return r
        except (OSError, http.client.HTTPException):
            pass
        time.sleep(0.1)
    raise SystemExit(f"timed out: {what}")


def tar(files):
    out = io.BytesIO()
    with tarfile.open(fileobj=out, mode="w", format=tarfile.USTAR_FORMAT) as t:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            t.addfile(info, io.BytesIO(data))
    return out.getvalue()


with tempfile.TemporaryDirectory() as tmp:
    home = Path(tmp)
    lib = home / "Games/Prisma Arcade"
    ui, lan = free_port(), free_port()
    (home / "bin").mkdir()
    emu = home / "bin/azahar"
    emu.write_text('#!/bin/sh\nd="$XDG_DATA_HOME/azahar-emu/sdmc/Nintendo 3DS/%s/%s/title/00040000/00123400/data/00000001"\n'
                   'mkdir -p "$d/sub"; cat "$d/a.bin" > "$HOME/seen" 2>/dev/null\n[ -e "$HOME/next" ] && cp "$HOME/next" "$d/a.bin"\nsleep 2\n' % ("0" * 32, "0" * 32))
    emu.chmod(0o755)
    rom = bytearray(0x200)
    rom[0x100:0x104] = b"NCCH"
    rom[0x118:0x120] = struct.pack("<Q", int(ID, 16))
    (home / "game.cxi").write_bytes(rom)
    env = {**os.environ, "HOME": tmp, "XDG_DATA_HOME": tmp + "/share", "XDG_CACHE_HOME": tmp + "/cache", "XDG_CONFIG_HOME": tmp + "/config",
           "PATH": tmp + "/bin:" + os.environ["PATH"], "PRISMA_CONSOLE_PORT": str(lan)}
    log = open(home / "log", "w")
    app = subprocess.Popen([EXE, "--service", str(ui)], env=env, stdout=log, stderr=log)
    try:
        def api(path, data=None):
            req = urllib.request.Request(f"http://127.0.0.1:{ui}{path}", urllib.parse.urlencode(data).encode() if data is not None else None,
                                         {"X-Prisma-Token": (lib / ".prisma/api-token").read_text().strip()})
            try:
                with urllib.request.urlopen(req, timeout=30) as r:
                    body = r.read()
            except urllib.error.HTTPError as e:
                if e.code == 503:
                    raise OSError("starting")
                raise SystemExit(f"{path}: {e.code} {e.read()}")
            return json.loads(body) if body[:1] in (b"{", b"[") else body

        def console(method, path="", body=None):
            c = http.client.HTTPConnection("127.0.0.1", lan, timeout=10)
            c.request(method, "/v1/saves" + path, body, {"X-Key": key, "Connection": "close"})
            r = c.getresponse()
            return r.status, r.read()

        wait("Prisma Arcade", lambda: api("/api/meta"))
        assert api("/api/console") == {"on": False}
        with socket.socket() as s:                                   # off by default: nothing listens
            assert s.connect_ex(("127.0.0.1", lan)) != 0
        api("/api/console", {"on": "1"})
        info = wait("the console's server", lambda: (r := api("/api/console"))["running"] and r)
        key = info["key"]
        assert len(key) == 8 and info["saves"] == []

        api("/api/emulators", {"exec": str(emu)})
        game = api("/api/games", {"name": "Tést game", "platform": "Nintendo 3DS", "exe": str(home / "game.cxi")})["id"]
        state = lambda: api(f"/api/games/{game}/console")["state"]
        sync = lambda keep="": api(f"/api/games/{game}/console", {"keep": keep})
        folder = lib / "Emuladores/azahar/data/azahar-emu/sdmc/Nintendo 3DS" / ("0" * 32) / ("0" * 32) / "title/00040000/00123400/data/00000001"
        versions = lambda: [l.split("\t")[0] for l in console("GET", f"/{ID}")[1].decode().splitlines()]

        def play(save):
            (home / "next").write_bytes(save)
            api(f"/api/games/{game}/play", {})
            assert next(g for g in api("/api/games") if g["id"] == game)["running"]
            wait("the game to end", lambda: not next(g for g in api("/api/games") if g["id"] == game)["running"])

        assert state() == "none"
        play(b"pc 1")                                                # first save: leaving the game stores it
        wait("the upload", lambda: state() == "same")
        one = versions()
        assert len(one) == 1
        got = tarfile.open(fileobj=io.BytesIO(console("GET", f"/{ID}/{one[0]}")[1]))
        assert got.extractfile("a.bin").read() == b"pc 1" and got.getmember("sub").isdir()

        assert console("PUT", f"/{ID}?base={one[0]}", tar({"a.bin": b"3ds 2", "new.bin": b"x"}))[0] == 200
        assert state() == "newer"
        play(b"pc 3")                                                # playing brings the console's and leaves what was played
        assert (home / "seen").read_bytes() == b"3ds 2" and not list(folder.parent.glob("*.prisma-*"))
        wait("the upload", lambda: state() == "same")
        assert len(versions()) == 3 and (folder / "new.bin").read_bytes() == b"x"

        def both(pc, ctr):
            (folder / "a.bin").write_bytes(pc)
            assert console("PUT", f"/{ID}?base={versions()[0]}", tar({"a.bin": ctr}))[0] == 200
            assert state() == "conflict"

        both(b"pc 4", b"3ds 4")
        sync()                                                       # nothing is decided on its own
        assert state() == "conflict" and (folder / "a.bin").read_bytes() == b"pc 4"
        sync("console")
        assert state() == "same" and (folder / "a.bin").read_bytes() == b"3ds 4" and not (folder / "new.bin").exists()
        stored = [tarfile.open(fileobj=io.BytesIO(console("GET", f"/{ID}/{v}")[1])).extractfile("a.bin").read() for v in versions()]
        assert stored[:3] == [b"3ds 4", b"pc 4", b"3ds 4"], stored   # this computer's is kept as a version
        both(b"pc 5", b"3ds 5")
        sync("here")
        assert state() == "same" and (folder / "a.bin").read_bytes() == b"pc 5"

        # The code: while it is shown, the newer save replaces the other without asking.
        link = lambda: api(f"/api/games/{game}/link", {})
        shown = link()
        assert shown["state"] == "same" and shown["linked_at"] == 0 and shown["error"] == ""
        assert shown["code"] == f"savesync://{info['address']}:{lan}/{key}/{ID}", shown
        ages = lambda: [int(l.split("\t")[4]) for l in console("GET", f"/{ID}?age=1")[1].decode().splitlines()]
        def played(data, ago):
            (folder / "a.bin").write_bytes(data)
            for f in folder.rglob("*"):
                os.utime(f, (time.time() - ago,) * 2)
        def upload(data, ago):
            assert console("PUT", f"/{ID}?base={versions()[0]}&age={ago}", tar({"a.bin": data}))[0] == 200
        upload(b"3ds new", 30)                                       # only the console's changed
        assert link()["state"] == "same" and (folder / "a.bin").read_bytes() == b"3ds new"
        played(b"pc new", 500)                                       # only this one's, and it keeps its date
        assert link()["state"] == "same" and 500 <= ages()[0] < 530
        played(b"pc old", 9000)                                      # both, and the console's is the last one
        upload(b"3ds last", 100)
        assert link()["state"] == "same" and (folder / "a.bin").read_bytes() == b"3ds last" and 100 <= ages()[0] < 130 and 9000 <= ages()[1] < 9030
        upload(b"3ds old", 8000)                                     # both, and this one's is
        played(b"pc last", 50)
        assert link()["state"] == "same" and (folder / "a.bin").read_bytes() == b"pc last" and 50 <= ages()[0] < 80
        assert console("POST", f"/{ID}/linked?result=down")[0] == 200
        shown = link()
        assert shown["linked"] == "down" and shown["linked_at"] > 0
        (home / "next").write_bytes(b"pc end")                       # not while it is being played
        api(f"/api/games/{game}/play", {})
        assert link() == {"state": "running"}
        wait("the game to end", lambda: not next(g for g in api("/api/games") if g["id"] == game)["running"])
        wait("the upload", lambda: state() == "same")

        (folder / "a.bin").write_bytes(b"pc 6")                      # played here only
        assert state() == "changed"
        assert [s["name"] for s in api("/api/console")["saves"]] == ["Tést game"]
        # A damaged version is never written over the emulator's save.
        sync()
        v = console("PUT", f"/{ID}?base={versions()[0]}", tar({"a.bin": b"3ds 7"}))[1].decode().split()[0]
        stored = lib / f".prisma/data/console-saves/saves/{ID}/{v}.tar"
        stored.write_bytes(stored.read_bytes()[:600])
        try:
            sync()
            raise AssertionError("a damaged save was accepted")
        except SystemExit as e:
            assert "502" in str(e)
        assert (folder / "a.bin").read_bytes() == b"pc 6"

        app.send_signal(signal.SIGKILL)                              # however it ends, the server goes with it
        app.wait()
        def closed():
            with socket.socket() as s:
                return s.connect_ex(("127.0.0.1", lan)) != 0
        wait("the console's server to end", closed, 40)
    except BaseException:
        log.flush()
        print((home / "log").read_text()[-3000:])
        for f in (lib / ".prisma/data/logs").glob("*.log"):
            print(f.name, f.read_text()[-1500:])
        raise
    finally:
        app.kill()
        app.wait()
print("console saves: ok")
