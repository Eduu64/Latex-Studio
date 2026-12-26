import json
import re
import socket
import sqlite3
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

db = sqlite3.connect("/projects/projects.db", check_same_thread=False)
db.execute("CREATE TABLE IF NOT EXISTS project(name TEXT PRIMARY KEY, source TEXT NOT NULL)")
db_lock = threading.Lock()
MAX_SOURCE = 256 * 1024
MAX_PDF = 12 << 20
MAX_PROJECTS = 100
NAME = re.compile(r"[\w -]{1,80}")
cacheable_assets = {"/style.css", "/app.js", "/tema.js", "/pdf.min.mjs", "/pdf.worker.min.mjs"}
assets = {"/": ("index.html", "text/html"), "/app.js": ("app.js", "text/javascript"),
          "/tema.js": ("tema.js", "text/javascript"),
          "/style.css": ("style.css", "text/css"),
          "/pdf.min.mjs": ("pdf.min.mjs", "text/javascript"),
          "/pdf.worker.min.mjs": ("pdf.worker.min.mjs", "text/javascript")}
# El compilador atiende de uno en uno: no tiene sentido mantener abiertas más peticiones
# de compilación (y su PDF en memoria) que las que puede servir.
compile_slots = threading.BoundedSemaphore(2)


def query(sql, args=()):
    with db_lock, db:
        return db.execute(sql, args).fetchall()


class Handler(BaseHTTPRequestHandler):
    server_version = "LatexStudio"
    sys_version = ""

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
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
        self.send_header("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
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
            names = [row[0] for row in query("SELECT name FROM project ORDER BY name COLLATE NOCASE")]
            self.reply(200, json.dumps(names), "application/json")

    def do_POST(self):
        if not self.authorized():
            return
        if self.headers.get_content_type() != "application/json":
            return self.reply(415, "Se requiere JSON")
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 2 * MAX_SOURCE:
                return self.reply(413, "Documento demasiado grande")
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                return self.reply(400, "Proyecto inválido")
            if self.path == "/api/compile":
                return self.compile(data.get("source"))
            name = data.get("name")
            if not isinstance(name, str) or not NAME.fullmatch(name):
                return self.reply(400, "Usa un nombre de 1 a 80 letras, números, espacios o guiones.")
            if self.path == "/api/open":
                rows = query("SELECT source FROM project WHERE name=?", (name,))
                return self.reply(200, rows[0][0]) if rows else self.reply(404, "Proyecto desconocido")
            if self.path == "/api/delete":
                query("DELETE FROM project WHERE name=?", (name,))
                return self.reply(200, "Eliminado")
            if self.path != "/api/save":
                return self.reply(404, "Ruta desconocida")
            source = data.get("source")
            if not valid_source(source):
                return self.reply(400, "El documento debe tener entre 1 byte y 256 KiB.")
            with db_lock, db:
                exists = db.execute("SELECT 1 FROM project WHERE name=?", (name,)).fetchone()
                if not exists and db.execute("SELECT count(*) FROM project").fetchone()[0] >= MAX_PROJECTS:
                    return self.reply(409, f"Límite de {MAX_PROJECTS} proyectos")
                db.execute("INSERT OR REPLACE INTO project VALUES(?,?)", (name, source))
            return self.reply(200, "Guardado")
        except (ValueError, TypeError, UnicodeError, RecursionError):
            self.reply(400, "Documento inválido")
        except OSError:
            self.reply(503, "Compilador no disponible")

    def compile(self, source):
        if not valid_source(source):
            return self.reply(400, "El documento debe tener entre 1 byte y 256 KiB.")
        if not compile_slots.acquire(timeout=20):
            return self.reply(503, "Compilador ocupado, inténtalo de nuevo.")
        try:
            with socket.socket(socket.AF_UNIX) as client:
                client.settimeout(30)
                client.connect("/ipc/compiler.sock")
                raw = source.encode()
                client.sendall(len(raw).to_bytes(4, "big") + raw)
                with client.makefile("rb") as stream:
                    kind, payload = stream.read(1), stream.read(MAX_PDF + 1)
        finally:
            compile_slots.release()
        if kind == b"P" and payload.startswith(b"%PDF-") and len(payload) <= MAX_PDF:
            return self.reply(200, payload, "application/pdf")
        self.reply(422, payload[:3000] or "No se pudo compilar")


def valid_source(source):
    return isinstance(source, str) and 0 < len(source.encode()) <= MAX_SOURCE


class Server(ThreadingHTTPServer):
    """Un hilo por conexión, con tope: una compilación lenta ya no bloquea guardar ni abrir,
    y el número de hilos queda por debajo de pids_limit del contenedor."""
    daemon_threads = True
    request_queue_size = 16
    workers = threading.BoundedSemaphore(12)

    def process_request(self, request, client_address):
        if not self.workers.acquire(timeout=5):
            return self.shutdown_request(request)
        try:
            super().process_request(request, client_address)
        except Exception:
            self.workers.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.workers.release()


if __name__ == "__main__":
    Server(("0.0.0.0", 8840), Handler).serve_forever()
