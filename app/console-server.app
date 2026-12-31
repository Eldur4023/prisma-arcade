# The server the 3DS talks to: keeps every version of the saves that the SaveSync app uploads.
# Not a .lux file on purpose: Prisma Arcade's own app compiles every .lux of this folder, and this one is another
# program, on the home network, that a second process runs (`prisma-arcade --saves`, see console.lux and src/runtime.cpp).
# The other end is SaveSync on the console (native/jobs.cpp there).
#
# $SAVESYNC_DATA/key.txt                          the key to type in the console
# $SAVESYNC_DATA/saves/<id>/title.txt             the game's name
# $SAVESYNC_DATA/saves/<id>/000012-1a2b3c4d.tar   one version: a counter, and the checksum of its files
#
# Nothing is ever deleted: remove old .tar files yourself if they bother you.
#
# HTTP, with the key in the header X-Key. Lists are lines of tab-separated fields.
#   GET /v1/saves                                   id, latest version, bytes, date, name
#   GET /v1/saves/<id>                              version, bytes, checksum, date; the newest first
#       ?age=1 adds how many seconds ago it was played (or uploaded, if the app didn't say).
#   POST /v1/saves/<id>/linked?result=<same|up|down|choose>   what the console did after reading the code: saves/<id>/linked.txt
#   POST /v1/saves/<id>/ask, then GET /v1/saves/<id>/answer until it isn't a 404   for a port's save, which the PC converts:
#       <same|up|down|both, or an error> TAB <the version the console should have>
#   GET /v1/saves/<id>/<version>                    the .tar
#   PUT /v1/saves/<id>?name=<name>&base=<version>   body: a .tar. Answers version, checksum.
#       409 if the latest version isn't <base> (somebody else uploaded meanwhile), unless &force=1.
#       &age=<seconds>: how long ago it was played; the .tar gets that date.
#       The same files as the latest version don't make a new one.
# It is plain HTTP for the home network: don't open the port to the internet.
import hash
import os
import regex
import savetar
import time

app:
    name "Prisma Arcade console saves"
    version "0.1.0"
    port env("SAVESYNC_PORT", "8790")
    max_body "16MB"             # shortcut: Lux takes no bigger raw body; use multipart if a save ever needs it

on start:
    os.make_dir(data() + "/saves")
    string file = data() + "/key.txt"
    if not os.path_exists(file):
        savetar.store(file, new_key() + "\n")
        os.chmod(file, "600")
    string key = (await os.read_file(file)).trim()
    if key == "":
        log.error(file + " is empty: delete it and start again to get a new key")
    state.set("key", key)

fn string data():
    return os.getenv("SAVESYNC_DATA", "./data")

fn string new_key():
    string digits = ""
    while len(digits) < 8:
        digits = digits + regex.replace("[^0-9]", hash.random_hex(16), "")
    return digits.slice(0, 8)

# Eight digits are enough only because guesses are few: 20 wrong ones a minute from each address.
fn void check_key():
    string wrong = "wrong:" + request.ip
    if state.get(wrong, 0) >= 20:
        abort(429, "too many wrong keys: wait a minute")
    string key = state.get("key", "")
    if key == "" or not hash.equal(header("X-Key", ""), key):
        state.incr(wrong, 1, 60000)
        abort(401, "wrong key")

fn string folder(string id):
    if not regex.test("^[0-9A-Za-z_-]+$", id) or len(id) > 64:
        abort(404)
    return data() + "/saves/" + id

# Names without .tar, the newest first.
fn List<string> versions(string dir):
    List<string> out = []
    if os.is_dir(dir):
        for string f in os.list_dir(dir):
            if regex.test("^[0-9]+-[0-9a-f]+[.]tar$", f):
                out.add(f.slice(0, -4))
    return out.sort().reverse()

fn string when(string file):
    return time.format(os.mtime_ms(file), "%Y-%m-%d %H:%M", os.getenv("SAVESYNC_ZONE", "UTC"))

group("/v1/saves"):
    get endpoint(""):
        check_key()
        string out = ""
        for string id in os.list_dir(data() + "/saves"):
            string dir = data() + "/saves/" + id
            List<string> all = versions(dir)
            if len(all) > 0:
                string file = dir + "/" + all[0] + ".tar"
                string name = os.is_file(dir + "/title.txt") ? (await os.read_file(dir + "/title.txt")).trim() : id
                out = out + [id, all[0], str(os.file_size(file)), when(file), name].join("\t") + "\n"
        return text(out)

    get endpoint("/:id", string id, string age = ""):
        check_key()
        string dir = folder(id)
        string out = ""
        for string v in versions(dir):
            string file = dir + "/" + v + ".tar"
            List<string> line = [v, str(os.file_size(file)), v.split("-")[1], when(file)]
            if age == "1":
                line.add(str(max0(time.now_seconds() - int(os.mtime_ms(file) / 1000))))
            out = out + line.join("\t") + "\n"
        return text(out)

    get endpoint("/:id/:version", string id, string version):
        check_key()
        string dir = folder(id)
        require versions(dir).contains(version) else status(404)
        return send_file(dir + "/" + version + ".tar").header("Content-Type", "application/x-tar")

    # A port's save has to be converted on the PC: the console uploads it, asks, and waits for the answer (stardew.lux).
    post endpoint("/:id/ask", string id):
        check_key()
        string dir = folder(id)
        os.make_dir(dir)
        if os.is_file(dir + "/answer.txt"):
            os.remove_file(dir + "/answer.txt")
        savetar.store(dir + "/ask.txt", hash.random_hex(8))
        return text("ok\n")

    get endpoint("/:id/answer", string id):
        check_key()
        string file = folder(id) + "/answer.txt"
        require os.is_file(file) else status(404)
        return text(await os.read_file(file))

    post endpoint("/:id/linked", string id, string result):
        check_key()
        string dir = folder(id)
        require os.is_dir(dir) and ["same", "up", "down", "choose"].contains(result) else status(404)
        savetar.store(dir + "/linked.txt", result + "\n")
        return text(result + "\n")       # not a 204: the console needs a Content-Length

    put endpoint("/:id", string id, string name = "", string base = "", string force = "", string age = ""):
        check_key()
        string dir = folder(id)
        string crc = ""
        try:
            crc = savetar.checksum(request.body)
        catch e:
            return text(e.message + "\n").status(400)
        # One upload at a time. Nothing between here and the release awaits.
        while state.incr("lock") > 1:
            state.decr("lock")
            await sleep(20)
        string version = ""
        string failure = ""
        bool conflict = false
        try:
            List<string> all = versions(dir)
            string last = len(all) > 0 ? all[0] : ""
            if last.ends_with("-" + crc):
                version = last
            elif last != "" and last != base and force != "1":
                conflict = true
                version = last
            else:
                os.make_dir(dir)
                string title = regex.replace("\\s+", name.slice(0, 300), " ").trim()
                if title != "":
                    savetar.store(dir + "/title.txt", title + "\n")
                int next = last == "" ? 1 : int(last.split("-")[0]) + 1
                version = "000000".slice(0, max0(6 - len(str(next)))) + str(next) + "-" + crc
                savetar.store(dir + "/" + version + ".tar", request.body, regex.test("^[0-9]+$", age) and len(age) < 10 ? int(age) : 0)
        catch e:
            failure = e.message
        state.decr("lock")
        if failure != "":
            log.error(failure)
            return text(failure + "\n").status(500)
        if conflict:
            return text(version + "\n").status(409)
        return text(version + "\t" + crc + "\n")

fn int max0(int n):
    return n > 0 ? n : 0
