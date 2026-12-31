#!/usr/bin/env python3
"""python3 tests/console_test.py [build/prisma-arcade]: the 3DS saves, end to end, in a scratch home without a window.

The console is this script speaking its HTTP; the emulator is a script called azahar that writes a save.
With STARDEW_TEST="<port folder>|<its roundtrip_test binary>|<PC save folder>", a copy of that farm makes whole trips, with
the game's own code (tests/roundtrip_test.cpp there) as the console.
"""
import gzip, http.client, io, json, os, re, shutil, signal, socket, struct, subprocess, sys, tarfile, tempfile, time, urllib.parse, urllib.request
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
        def listening():
            with socket.socket() as probe:
                return probe.connect_ex(("127.0.0.1", lan)) == 0
        assert not listening()                                       # nothing listens until a code is shown

        api("/api/emulators", {"exec": str(emu)})
        game = api("/api/games", {"name": "Tést game", "platform": "Nintendo 3DS", "exe": str(home / "game.cxi")})["id"]
        link = lambda: api(f"/api/games/{game}/link", {})
        state = lambda: link()["state"]
        info = wait("the console's server", lambda: (r := link())["state"] != "starting" and r)
        key = info["code"].split("/")[3]
        assert len(key) == 8 and info["code"].endswith(f":{lan}/{key}/{ID}"), info
        assert console("GET")[0] == 200
        folder = lib / "Emuladores/azahar/data/azahar-emu/sdmc/Nintendo 3DS" / ("0" * 32) / ("0" * 32) / "title/00040000/00123400/data/00000001"
        versions = lambda: [l.split("\t")[0] for l in console("GET", f"/{ID}")[1].decode().splitlines()]

        def play(save):
            (home / "next").write_bytes(save)
            api(f"/api/games/{game}/play", {})
            assert next(g for g in api("/api/games") if g["id"] == game)["running"]
            wait("the game to end", lambda: not next(g for g in api("/api/games") if g["id"] == game)["running"])

        assert state() == "none"
        play(b"pc 1")
        assert state() == "same"
        one = versions()
        assert len(one) == 1
        got = tarfile.open(fileobj=io.BytesIO(console("GET", f"/{ID}/{one[0]}")[1]))
        assert got.extractfile("a.bin").read() == b"pc 1" and got.getmember("sub").isdir()
        (folder / "new.bin").write_bytes(b"x")
        assert state() == "same"

        # The code: while it is shown, the newer save replaces the other without asking.
        shown = link()
        assert shown["state"] == "same" and shown["linked_at"] == 0 and shown["error"] == ""
        assert shown["code"] == info["code"], shown
        ages = lambda: [int(l.split("\t")[4]) for l in console("GET", f"/{ID}?age=1")[1].decode().splitlines()]
        def played(data, ago):
            (folder / "a.bin").write_bytes(data)
            for f in folder.rglob("*"):
                os.utime(f, (time.time() - ago,) * 2)
        def upload(data, ago):
            assert console("PUT", f"/{ID}?base={versions()[0]}&age={ago}", tar({"a.bin": data}))[0] == 200
        upload(b"3ds new", 30)                                       # only the console's changed
        assert link()["state"] == "same" and (folder / "a.bin").read_bytes() == b"3ds new" and not (folder / "new.bin").exists()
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
        assert state() == "same"

        # A damaged version is never written over the emulator's save.
        upload(b"3ds 7", 0)
        stored = lib / f".prisma/data/console-saves/saves/{ID}/{versions()[0]}.tar"
        stored.write_bytes(stored.read_bytes()[:600])
        assert link()["error"] and (folder / "a.bin").read_bytes() == b"pc end"

        if os.environ.get("STARDEW_TEST"):
            port, binary, original = os.environ["STARDEW_TEST"].split("|")
            farm = Path(original).name
            saves = home / "config/StardewValley/Saves"
            shutil.copytree(original, saves / farm)
            shutil.copytree(original, saves / "Other_1")
            (saves / "Other_1" / farm).rename(saves / "Other_1/Other_1")
            save = saves / farm / farm
            untouched = save.read_bytes()
            (home / "sv").write_text("#!/bin/sh\n")
            (home / "sv").chmod(0o755)
            sd = "sd-stardew3ds"
            valley = api("/api/games", {"name": "Stardew Valley", "platform": "Linux", "exe": str(home / "sv")})["id"]
            shown = lambda: api(f"/api/games/{valley}/link", {})
            assert shown()["state"] == "setup" and shown()["code"] == ""
            api("/api/stardew/port", {"dir": port})
            now = lambda: {f["farm"]: f["state"] for f in shown()["farms"]}
            assert now() == {farm: "new", "Other_1": "new"} and shown()["code"].endswith("/" + sd)
            card, ages = {}, {}

            def scan():
                """What SaveSync does (native/jobs.cpp there)."""
                global card
                if card:
                    out = io.BytesIO()
                    with tarfile.open(fileobj=out, mode="w", format=tarfile.USTAR_FORMAT) as t:
                        for name, data in sorted(card.items()):
                            m = tarfile.TarInfo(name)
                            m.size, m.mtime = len(data), ages.get(name, 0)
                            t.addfile(m, io.BytesIO(data))
                    assert console("PUT", f"/{sd}?force=1", out.getvalue())[0] == 200
                assert console("POST", f"/{sd}/ask")[0] == 200
                assert console("GET", f"/{sd}/answer")[0] == 404
                r = shown()
                word, version = console("GET", f"/{sd}/answer")[1].decode().rstrip("\n").split("\t")
                assert r["linked"] == "farm_" + word and r["linked_at"] > 0
                if version:
                    with tarfile.open(fileobj=io.BytesIO(console("GET", f"/{sd}/{version}")[1])) as t:
                        card = {m.name: t.extractfile(m).read() for m in t}
                return word

            def game_on_console(days):
                """Starts the game, which takes import.txt in, and plays."""
                w = Path(tempfile.mkdtemp(dir=tmp))
                (w / "data").symlink_to(port + "/out/cia/3ds/stardew3ds/data")
                for name in ("import.txt", "import.pcsave.gz"):
                    (w / name).write_bytes(card.pop(name))
                r = subprocess.run([binary, port + "/out/cia/3ds/stardew3ds/", str(w) + "/", str(days)], capture_output=True, text=True)
                assert r.returncode == 0, r.stdout + r.stderr
                card.update({p.name: p.read_bytes() for p in w.glob("save.sav*")})

            assert scan() == "same" and not card                     # nothing travels without being asked for
            api("/api/stardew/farm", {"farm": farm, "on": "1"})
            assert scan() == "down" and sorted(card) == ["import.pcsave.gz", "import.txt"]
            assert now() == {farm: "waiting", "Other_1": "new"} and gzip.decompress(card["import.pcsave.gz"]) == untouched == save.read_bytes()
            sent = dict(card)
            assert scan() == "same" and card == sent
            game_on_console(0)
            assert scan() == "same" and now()[farm] == "same" and save.read_bytes() == untouched
            card = dict(sent)
            game_on_console(3)
            assert scan() == "up" and now()[farm] == "same"
            back = save.read_bytes()
            assert back != untouched and back.startswith(b"\xef\xbb\xbf<?xml")
            kept = list((lib / ".prisma/data/console-saves/backups").glob(farm + "-*/" + farm))
            assert len(kept) == 1 and kept[0].read_bytes() == untouched

            money = re.search(rb"<money>(\d+)</money>", back)
            save.write_bytes(back.replace(money[0], b"<money>%d</money>" % (int(money[1]) + 5), 1))
            assert now()[farm] == "changed" and scan() == "down"
            assert sorted(card) == ["import.pcsave.gz", "import.txt"]          # the old farm gave up its place
            game_on_console(3)
            save.write_bytes(save.read_bytes() + b"\n")              # both played: this computer's last
            os.utime(save, (time.time() - 1000,) * 2)
            ages["save.sav"] = 5000
            base = dict(card)
            assert scan() == "down" and gzip.decompress(card["import.pcsave.gz"]) == save.read_bytes()
            card, ages["save.sav"] = base, 10                         # both played: the console's last
            here = save.read_bytes()
            assert scan() == "up" and save.read_bytes() != here
            (home / "sv").write_text("#!/bin/sh\nsleep 3\n")        # not while it is open here
            api(f"/api/games/{valley}/play", {})
            assert scan() == "open"
            wait("the game to end", lambda: not next(g for g in api("/api/games") if g["id"] == valley)["running"])
            card = {"save.sav": b"junk", "save.sav.info": b"x"}       # started on the 3DS: stays there
            assert scan() == "same" and card["save.sav"] == b"junk"
            assert not list((lib / ".prisma").rglob("tmp-stardew-*"))
            print("stardew: ok")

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
