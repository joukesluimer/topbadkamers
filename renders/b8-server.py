"""Renderserver voor de fotorealistische inspiratierenders van ronde 6 (renders/b4-*-badkamer.html met b8-common.js).

Gebruik (vanuit de projectmap):
    python3 renders/b8-server.py [poort]          (standaard 8851)
    sh renders/b8-render.sh b4-luxe-badkamer 1    (headless Chrome op de GPU, wacht op de export)
Testmap: B8_OUT=<map> (beelden), B8_LOG=<bestand> (voortgang). Standaard fotos/renders/ en renders/b8.log.
De pagina rendert de scène met path tracing; `window.exportAll()` stuurt de webp-bestanden per POST naar /save.
Tussenbeelden (?preview) komen naast het log.
"""
import base64
import http.server
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOEL = os.environ.get("B8_OUT") or os.path.join(ROOT, "fotos", "renders")  # B8_OUT: testmap
LOG = os.environ.get("B8_LOG") or os.path.join(ROOT, "renders", "b8.log")


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, *a):
        pass

    def do_POST(self):
        if self.path == "/log":
            lengte = int(self.headers.get("Content-Length", 0))
            regel = self.rfile.read(lengte).decode("utf-8", "replace")
            with open(LOG, "a") as f:
                f.write(regel + "\n")
            self.send_response(204)
            self.end_headers()
            return
        if self.path != "/save":
            self.send_error(404)
            return
        lengte = int(self.headers.get("Content-Length", 0))
        body = json.loads(self.rfile.read(lengte))
        naam = os.path.basename(body["name"])
        if not naam.endswith((".webp", ".glb", ".json")):
            self.send_error(400, "alleen .webp, .glb of .json")
            return
        data = body["data"].split(",", 1)[-1]
        os.makedirs(DOEL, exist_ok=True)
        doel = os.path.dirname(LOG) if "preview" in naam else DOEL  # tussenbeelden naast het log
        pad = os.path.join(doel, naam)
        with open(pad, "wb") as f:
            f.write(base64.b64decode(data))
        antwoord = json.dumps({"ok": True, "path": pad, "bytes": os.path.getsize(pad)}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(antwoord)))
        self.end_headers()
        self.wfile.write(antwoord)


if __name__ == "__main__":
    poort = int(sys.argv[1]) if len(sys.argv) > 1 else 8851
    http.server.ThreadingHTTPServer(("127.0.0.1", poort), Handler).serve_forever()
