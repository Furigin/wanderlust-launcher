"""Показывает интерфейс лаунчера в браузере без сборки: python dev/preview.py, потом http://localhost:8795
Вместо Rust работает dev/mock.js, там же список состояний (?new, ?soon, ?crash и другие)."""
import http.server, pathlib
ROOT = pathlib.Path(__file__).resolve().parent
class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".webp": "image/webp", ".woff": "font/woff", ".woff2": "font/woff2"}
    def __init__(self, *a): super().__init__(*a, directory=str(ROOT.parent / "frontend"))
    def log_message(self, *a): pass
    def do_GET(self):
        if self.path.split("?")[0] in ("/", "/index.html"):
            page = (ROOT.parent / "frontend/index.html").read_text("utf8").replace('<script src="config.js">', '<script src="/mock.js"></script><script src="config.js">')
        elif self.path.startswith("/mock.js"): page = (ROOT / "mock.js").read_text("utf8")
        else: return super().do_GET()
        data = page.encode("utf8"); self.send_response(200)
        self.send_header("content-type", ("text/javascript" if "mock" in self.path.split("?")[0] else "text/html") + "; charset=utf-8"); self.send_header("cache-control", "no-store"); self.send_header("content-length", str(len(data))); self.end_headers(); self.wfile.write(data)
if __name__ == "__main__":
    http.server.ThreadingHTTPServer.request_queue_size = 64
    print("http://localhost:8795"); http.server.ThreadingHTTPServer(("127.0.0.1", 8795), H).serve_forever()
