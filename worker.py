import os
import resource
import signal
import socketserver
import subprocess
import tempfile
from pathlib import Path

SOCKET = "/ipc/compiler.sock"
MAX_SOURCE = 256 * 1024
MAX_PDF = 12 << 20
RUN_TIMEOUT = 12
# Señales en el registro que indican que hace falta otra pasada (índices, referencias, beamer…).
RERUN_HINTS = (b"Rerun to get", b"Label(s) may have changed", b"There were undefined references",
               b"Rerun LaTeX")


def limits():
    resource.setrlimit(resource.RLIMIT_CPU, (8, 9))
    resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_PDF, MAX_PDF))
    resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))


def run_latex(tmp, env):
    """Ejecuta pdflatex en su propio grupo de procesos para poder matar también a sus hijos
    (mktextfm, mf…) si se agota el tiempo."""
    proc = subprocess.Popen(["pdflatex", "-no-shell-escape", "-halt-on-error", "-file-line-error",
                             "-interaction=nonstopmode", "main.tex"], cwd=tmp, env=env,
                            preexec_fn=limits, start_new_session=True,
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL)
    try:
        code = proc.wait(timeout=RUN_TIMEOUT)
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid, signal.SIGKILL)
        proc.wait()
        raise
    if code:
        raise subprocess.CalledProcessError(code, "pdflatex")


def needs_rerun(root):
    try:
        log = (root / "main.log").read_bytes()
    except OSError:
        return False
    return any(hint in log for hint in RERUN_HINTS) or (root / "main.toc").exists()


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
            # openin/openout "p" (paranoico): sin rutas absolutas, sin "..", sin ficheros ocultos.
            env = dict(PATH="/usr/bin:/bin", HOME=tmp, openin_any="p", openout_any="p",
                       shell_escape="f", TEXMFVAR=tmp, TEXMFOUTPUT=tmp, LANG="C.UTF-8")
            try:
                # Una pasada basta para la mayoría de documentos; solo se repite si LaTeX lo pide.
                run_latex(tmp, env)
                if needs_rerun(root):
                    run_latex(tmp, env)
                result = (root / "main.pdf").read_bytes()
                self.wfile.write(b"P" + result)
            except (OSError, subprocess.SubprocessError) as error:
                prefix = b"Tiempo agotado: revisa bucles o paquetes pesados.\n" if isinstance(
                    error, subprocess.TimeoutExpired) else b""
                log = root / "main.log"
                try:
                    with log.open("rb") as stream:
                        size = stream.seek(0, os.SEEK_END)
                        stream.seek(max(0, size - 3000))
                        detail = stream.read(3000)
                except OSError:
                    detail = b"Tiempo o recursos agotados."
                self.wfile.write(b"E" + prefix + (detail or b"Tiempo o recursos agotados."))


if __name__ == "__main__":
    Path(SOCKET).unlink(missing_ok=True)
    with socketserver.UnixStreamServer(SOCKET, Compile) as server:
        os.chmod(SOCKET, 0o600)
        server.serve_forever()
