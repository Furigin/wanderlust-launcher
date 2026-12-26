"""Поддельная раздача для проверок. Настоящую не трогает и ничего никуда не отправляет.

    python dev/shop.py <папка с jar модов> [порт]

Собирает из папки пак packwiz в памяти и отдаёт его вместе с manifest.json. Лаунчер запускать так:
    WANDERLUST_HOME      папка для данных, чтобы не трогать рабочую
    WANDERLUST_MANIFEST  http://127.0.0.1:8796/manifest.json
Управление на ходу (открыть адрес в браузере):
    /do?cut=N        рвать каждый ответ после N байт (0: не рвать)    /do?down=1   не отвечать совсем
    /do?slow=N       отдавать не быстрее N КБ в секунду               /do?drop=имя убрать мод из пака
    /do?exe=путь&v=1.2.3   предложить новую версию лаунчера (&sha=00: с неверной суммой)
    /log             что запрашивали
"""
import hashlib, http.server, json, pathlib, sys, time, urllib.parse
# Без папки берём набор сезона
FROM = sys.argv[1] if len(sys.argv) > 1 else pathlib.Path.home() / "Desktop/моды/релиз-сезон/игрокам/mods"
MODS = {p.name: p for p in sorted(pathlib.Path(FROM).glob("*.jar"))}
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 8796
BASE = f"http://127.0.0.1:{PORT}"
JAVA = {25: ("https://github.com/adoptium/temurin25-binaries/releases/download/jdk-25.0.3%2B9/OpenJDK25U-jre_x64_windows_hotspot_25.0.3_9.zip", "a183e7280220ad5f6fe94ecbf025a5f10fc5797a0b18c600ed8f813c8158c530")}
OPT, LOG, EXE = {"cut": 0, "down": 0, "slow": 0}, [], {}
sha = lambda b: hashlib.sha256(b).hexdigest()
SUMS = {n: sha(p.read_bytes()) for n, p in MODS.items()}

def pack():
    files, index = {}, 'hash-format = "sha256"\n'
    for n in MODS:
        slug = n.rsplit("-", 1)[0].lower().replace("+", "_")
        t = f'name = "{slug}"\nfilename = "{n}"\nside = "both"\n[download]\nurl = "{BASE}/files/{urllib.parse.quote(n)}"\nhash-format = "sha256"\nhash = "{SUMS[n]}"\n'.encode()
        files[f"/pack/mods/{slug}.pw.toml"] = t
        index += f'[[files]]\nfile = "mods/{slug}.pw.toml"\nhash = "{sha(t)}"\nmetafile = true\n'
    files["/pack/index.toml"] = index.encode()
    files["/pack/pack.toml"] = f'name = "test"\n[index]\nfile = "index.toml"\nhash-format = "sha256"\nhash = "{sha(index.encode())}"\n'.encode()
    files["/manifest.json"] = json.dumps({"schema": 2, "launcher": EXE or {"version": "0.0.1"}, "links": {}, "versions": [{"id": "stray-souls", "title": "Wanderlust Stray Souls", "status": "ready",
        "minecraft": {"version": "26.2"}, "neoforge": {"version": "26.2.0.75"}, "java": {"major": 25, "windows-x64": dict(zip(("url", "sha256"), JAVA[25]))}, "pack": {"packwiz_url": BASE + "/pack/pack.toml"}}]}).encode()
    return files

class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_HEAD(self): self.do_GET()
    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        if u.path == "/do":
            q = dict(urllib.parse.parse_qsl(u.query))
            for k in OPT: OPT[k] = int(q.get(k, OPT[k]))
            if "drop" in q: MODS.pop(q["drop"], None)
            if "exe" in q: EXE.update(version=q["v"], url=BASE + "/launcher.exe", sha256=q.get("sha") or sha(pathlib.Path(q["exe"]).read_bytes()), path=q["exe"])
            return self.reply(json.dumps(OPT).encode())
        if u.path == "/log": return self.reply("\n".join(LOG).encode())
        if OPT["down"]: self.connection.close(); return
        path = urllib.parse.unquote(u.path); LOG.append(f"{self.command} {path} {self.headers.get('range', '')}")
        body = pathlib.Path(EXE["path"]).read_bytes() if path == "/launcher.exe" and EXE else MODS[path[7:]].read_bytes() if path[7:] in MODS and path.startswith("/files/") else pack().get(path)
        if body is None: return self.send_error(404)
        self.reply(body, True)
    def reply(self, body, limits=False):
        start = int(self.headers["range"][6:].split("-")[0]) if self.headers.get("range") else 0
        rest = body[start:]
        self.send_response(206 if start else 200); self.send_header("content-length", str(len(rest))); self.end_headers()
        if self.command == "HEAD": return
        cut = OPT["cut"] if limits and OPT["cut"] and len(rest) > OPT["cut"] else len(rest)
        try:
            for i in range(0, cut, 65536):
                if OPT["down"] and limits: break
                self.wfile.write(rest[i:min(cut, i + 65536)])
                if OPT["slow"] and limits: time.sleep(64 / OPT["slow"])
            if cut < len(rest) or OPT["down"]: self.close_connection = True; self.connection.close()
        except OSError: pass
print(f"{len(MODS)} модов, {BASE}/manifest.json", flush=True)
http.server.ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
