"""Server voor de path-tracer-pijplijn (zie renders/pt/README.md).

    PT_OUT=<map> PT_THREE=<map met three/build en three/examples> python3 renders/pt-server.py [poort]

- Serveert de projectmap. In renders/*.html wordt de importmap omgezet naar een
  lokale kopie van three.js (PT_THREE), zodat er niets van internet komt.
- POST /ptsave?name=x  schrijft de ruwe body naar PT_OUT/x (scène-export).
- GET  /ptout/x        leest PT_OUT/x (bijvoorbeeld de ontwikkelde .bmp).
- POST /save           schrijft een webp naar fotos/renders/ (zoals bd-server.py).
"""
import base64
import http.server
import json
import os
import re
import sys
import urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOEL = os.path.join(ROOT, "fotos", "renders")
OUT = os.environ.get("PT_OUT") or os.path.join(ROOT, "renders", "pt", "out")
THREE_DIR = os.environ.get("PT_THREE", "")


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def _send(self, data, ctype):
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        pad = urllib.parse.unquote(url.path)
        if pad.startswith("/__three/"):
            if not THREE_DIR:
                self.send_error(500, "PT_THREE niet gezet")
                return
            f = os.path.normpath(os.path.join(THREE_DIR, pad[len("/__three/"):]))
            if not f.startswith(os.path.normpath(THREE_DIR)) or not os.path.isfile(f):
                self.send_error(404)
                return
            self._send(open(f, "rb").read(), "text/javascript")
            return
        if pad.startswith("/ptout/"):
            f = os.path.join(OUT, os.path.basename(pad))
            if not os.path.isfile(f):
                self.send_error(404)
                return
            ctype = "image/bmp" if f.endswith(".bmp") else "application/octet-stream"
            self._send(open(f, "rb").read(), ctype)
            return
        if pad.startswith("/renders/") and pad.endswith(".html"):
            f = os.path.join(ROOT, pad.lstrip("/"))
            if os.path.isfile(f):
                html = open(f, encoding="utf-8").read()
                html = re.sub(
                    r'<script type="importmap">.*?</script>',
                    '<script type="importmap">{"imports":{"three":"/__three/build/three.module.js",'
                    '"three/addons/":"/__three/examples/jsm/"}}</script>',
                    html, count=1, flags=re.S)
                self._send(html.encode("utf-8"), "text/html; charset=utf-8")
                return
        super().do_GET()

    def do_POST(self):
        url = urllib.parse.urlparse(self.path)
        lengte = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(lengte)
        if url.path == "/ptsave":
            naam = os.path.basename(urllib.parse.parse_qs(url.query)["name"][0])
            os.makedirs(OUT, exist_ok=True)
            with open(os.path.join(OUT, naam), "wb") as f:
                f.write(body)
            self._send(b'{"ok":true}', "application/json")
            return
        if url.path == "/save":
            data = json.loads(body)
            naam = os.path.basename(data["name"])
            if not naam.endswith(".webp"):
                self.send_error(400, "alleen .webp")
                return
            doel = os.environ.get("PT_SAVE") or DOEL
            os.makedirs(doel, exist_ok=True)
            pad = os.path.join(doel, naam)
            with open(pad, "wb") as f:
                f.write(base64.b64decode(data["data"].split(",", 1)[-1]))
            self._send(json.dumps({"ok": True, "path": pad, "bytes": os.path.getsize(pad)}).encode(), "application/json")
            return
        self.send_error(404)


if __name__ == "__main__":
    poort = int(sys.argv[1]) if len(sys.argv) > 1 else 8790
    http.server.ThreadingHTTPServer(("127.0.0.1", poort), Handler).serve_forever()
