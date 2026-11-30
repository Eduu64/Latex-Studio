import json
import os
import re
import socket
import sqlite3
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

db = sqlite3.connect("/projects/projects.db")
db.execute("CREATE TABLE IF NOT EXISTS project(name TEXT PRIMARY KEY, source TEXT NOT NULL)")
MAX_SOURCE = 256 * 1024
cacheable_assets = {"/style.css", "/app.js", "/pdf.min.mjs", "/pdf.worker.min.mjs"}
assets = {"/": ("index.html", "text/html"), "/app.js": ("app.js", "text/javascript"),
          "/style.css": ("style.css", "text/css"),
          "/pdf.min.mjs": ("pdf.min.mjs", "text/javascript"),
          "/pdf.worker.min.mjs": ("pdf.worker.min.mjs", "text/javascript")}


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def reply(self, status, body, mime="text/plain"):
        if isinstance(body, str):
            body = body.encode()
        self.send_response(status)
        self.send_header("Content-Type", mime + ("; charset=utf-8" if mime.startswith("text/") else ""))
        self.send_header("Content-Length", str(len(body)))
        cache_control = "private, max-age=300" if status == 200 and self.path in cacheable_assets else "no-store"
        self.send_header("Cache-Control", cache_control)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
        self.end_headers()
        self.wfile.write(body)

    def authorized(self):
        if self.headers.get("X-Studio-Request") == "1" and self.headers.get("Sec-Fetch-Site") not in ("cross-site", "same-site"):
            return True
        self.reply(403, "Petición externa rechazada.")
        return False

    def do_GET(self):
        if self.path in assets:
            file, mime = assets[self.path]
            return self.reply(200, Path(file).read_bytes(), mime)
        if self.path != "/api/projects":
            return self.reply(404, "Ruta desconocida")
        if self.authorized():
            names = [row[0] for row in db.execute("SELECT name FROM project ORDER BY name")]
            self.reply(200, json.dumps(names), "application/json")

    def do_POST(self):
        if not self.authorized():
            return
        if self.headers.get_content_type() != 'application/json':
            return self.reply(415, 'Se requiere JSON')
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 2 * MAX_SOURCE:
                return self.reply(413, "Documento demasiado grande")
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                return self.reply(400, "Proyecto inválido")
            name = data.get("name")
            if not isinstance(name, str) or not re.fullmatch(r"[\w -]{1,80}", name):
                return self.reply(400, "Usa un nombre de 1 a 80 letras, números, espacios o guiones.")
            if self.path == "/api/open":
                row = db.execute("SELECT source FROM project WHERE name=?", (name,)).fetchone()
                return self.reply(200, row[0]) if row else self.reply(404, "Proyecto desconocido")
            source = data.get("source")
            if not isinstance(source, str) or not 0 < len(source.encode()) <= MAX_SOURCE:
                return self.reply(400, "El documento debe tener entre 1 byte y 256 KiB.")
            if self.path == "/api/save":
                if db.execute("SELECT count(*) FROM project").fetchone()[0] >= 100 and not db.execute(
                        "SELECT 1 FROM project WHERE name=?", (name,)).fetchone():
                    return self.reply(409, "Límite de 100 proyectos")
                with db:
                    db.execute("INSERT OR REPLACE INTO project VALUES(?,?)", (name, source))
                return self.reply(200, "Guardado")
            if self.path != "/api/compile":
                return self.reply(404, "Ruta desconocida")
            with socket.socket(socket.AF_UNIX) as client:
                client.settimeout(30)
                client.connect("/ipc/compiler.sock")
                raw = source.encode()
                client.sendall(len(raw).to_bytes(4, "big") + raw)
                with client.makefile("rb") as stream:
                    kind, payload = stream.read(1), stream.read((12 << 20) + 1)
            if kind == b"P" and payload.startswith(b"%PDF-") and len(payload) <= 12 << 20:
                return self.reply(200, payload, "application/pdf")
            self.reply(422, payload[:3000] or "No se pudo compilar")
        except (ValueError, TypeError, UnicodeError):
            self.reply(400, "Documento inválido")
        except OSError:
            self.reply(503, "Compilador no disponible")


HTTPServer(("0.0.0.0", 8840), Handler).serve_forever()
