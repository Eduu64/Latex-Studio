import os
import resource
import socketserver
import subprocess
import tempfile
from pathlib import Path

SOCKET = "/ipc/compiler.sock"
MAX_SOURCE = 256 * 1024


def limits():
    resource.setrlimit(resource.RLIMIT_CPU, (8, 9))
    resource.setrlimit(resource.RLIMIT_FSIZE, (12 << 20, 12 << 20))
    resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))


class Compile(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(15)
        size = int.from_bytes(self.rfile.read(4), "big")
        if not 0 < size <= MAX_SOURCE:
            return
        source = self.rfile.read(size)
        if len(source) != size:
            return
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "main.tex").write_bytes(source)
            env = dict(PATH="/usr/bin:/bin", HOME=tmp, openin_any="p", openout_any="p",
                       shell_escape="f", TEXMFVAR=tmp, TEXMFOUTPUT=tmp)
            try:
                for _ in range(2):
                    subprocess.run(["pdflatex", "-no-shell-escape", "-halt-on-error",
                                    "-interaction=nonstopmode", "main.tex"], cwd=tmp, env=env,
                                   preexec_fn=limits, timeout=12, check=True,
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                result = (root / "main.pdf").read_bytes()
                self.wfile.write(b"P" + result)
            except (OSError, subprocess.SubprocessError):
                log = root / "main.log"
                try:
                    with log.open("rb") as stream:
                        size = stream.seek(0, os.SEEK_END)
                        stream.seek(max(0, size - 3000))
                        detail = stream.read(3000)
                except OSError:
                    detail = b"Tiempo o recursos agotados."
                self.wfile.write(b"E" + detail)


if __name__ == "__main__":
    Path(SOCKET).unlink(missing_ok=True)
    with socketserver.UnixStreamServer(SOCKET, Compile) as server:
        os.chmod(SOCKET, 0o600)
        server.serve_forever()
