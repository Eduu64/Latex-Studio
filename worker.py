import hashlib
import os
import resource
import shutil
import signal
import socket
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
BEGIN = b"\\begin{document}"

# Caché en disco (volumen propio del compilador, nunca en /tmp, que cuenta como RAM):
#  - fmt/: preámbulos precompilados con mylatexformat (unos 7-8 MB cada uno).
#  - aux/: .aux, .toc, .nav… de la última compilación de cada preámbulo, para no repetir pasadas.
#  - texmf-var/: fuentes que haya tenido que generar METAFONT, para generarlas una sola vez.
CACHE = Path(os.environ.get("STUDIO_CACHE", "/cache"))
MAX_FORMATS = 6
MAX_AUX = 32
MAX_AUX_FILE = 1 << 20
# Ficheros de trabajo de LaTeX que no se guardan entre compilaciones.
NOT_AUX = {".tex", ".pdf", ".log", ".fmt"}


def limits():
    resource.setrlimit(resource.RLIMIT_CPU, (8, 9))
    resource.setrlimit(resource.RLIMIT_FSIZE, (MAX_PDF, MAX_PDF))
    resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))


def latex_env(tmp):
    # openin/openout "p" (paranoico): sin rutas absolutas, sin "..", sin ficheros ocultos.
    texmfvar = CACHE / "texmf-var"
    if not os.access(CACHE, os.W_OK):
        texmfvar = tmp
    return dict(PATH="/usr/bin:/bin", HOME=tmp, openin_any="p", openout_any="p",
                shell_escape="f", TEXMFVAR=str(texmfvar), TEXMFOUTPUT=tmp, LANG="C.UTF-8")


def run_latex(tmp, env, *args):
    """Ejecuta pdflatex en su propio grupo de procesos para poder matar también a sus hijos
    (mktextfm, mf…) si se agota el tiempo."""
    proc = subprocess.Popen(["pdflatex", "-no-shell-escape", "-halt-on-error", "-file-line-error",
                             "-interaction=nonstopmode", *(args or ("main.tex",))], cwd=tmp, env=env,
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


def aux_files(root):
    """Ficheros auxiliares (main.aux, main.toc, main.nav…) con su contenido."""
    files = {}
    for path in root.glob("main.*"):
        if path.suffix not in NOT_AUX and path.is_file() and path.stat().st_size <= MAX_AUX_FILE:
            files[path.name] = path.read_bytes()
    return files


def tables(files):
    # Los cambios en main.aux (etiquetas, citas) ya los avisa LaTeX en el registro; los índices
    # (.toc, .lof, .nav, .out…) no, así que se comparan como hace latexmk.
    return {name: data for name, data in files.items() if not name.endswith(".aux")}


def needs_rerun(root, before):
    """Repite si LaTeX lo pide o si los índices han cambiado en esta pasada. Con los auxiliares
    de la compilación anterior, lo normal es que baste una sola pasada."""
    try:
        log = (root / "main.log").read_bytes()
    except OSError:
        return False
    return any(hint in log for hint in RERUN_HINTS) or tables(aux_files(root)) != tables(before)


def texlive_stamp():
    """Cambia al reconstruir la imagen: así no se usan formatos volcados con otro TeX Live."""
    try:
        path = subprocess.run(["kpsewhich", "-engine=pdftex", "pdflatex.fmt"], capture_output=True,
                              timeout=10, env=dict(PATH="/usr/bin:/bin")).stdout.strip()
        info = os.stat(path)
        return f"{info.st_size}:{info.st_mtime_ns}".encode()
    except (OSError, subprocess.SubprocessError):
        return b""


STAMP = texlive_stamp()


def preamble_key(source):
    head, found, _ = source.partition(BEGIN)
    # %& en la primera línea elige formato: en ese caso no se toca nada.
    if not found or source.startswith(b"%&") or b"endofdump" in head:
        return None
    return hashlib.sha256(STAMP + b"\0" + head).hexdigest()[:32]


def cache_dir(name):
    path = CACHE / name
    try:
        path.mkdir(parents=True, exist_ok=True)
    except OSError:
        return None
    return path if os.access(path, os.W_OK) else None


def prune(folder, pattern, keep):
    entries = sorted(folder.glob(pattern), key=lambda p: p.stat().st_mtime, reverse=True)
    for old in entries[keep:]:
        shutil.rmtree(old, ignore_errors=True) if old.is_dir() else old.unlink(missing_ok=True)


def restore_aux(key, root):
    folder = cache_dir("aux")
    saved = folder / key if folder and key else None
    if not saved or not saved.is_dir():
        return False
    for path in saved.iterdir():
        shutil.copyfile(path, root / path.name)
    os.utime(saved)
    return True


def store_aux(key, root):
    folder = cache_dir("aux")
    if not folder or not key:
        return
    staging = Path(tempfile.mkdtemp(dir=folder, prefix=".nuevo-"))
    try:
        for name, data in aux_files(root).items():
            (staging / name).write_bytes(data)
        target = folder / key
        shutil.rmtree(target, ignore_errors=True)
        staging.rename(target)
    except OSError:
        shutil.rmtree(staging, ignore_errors=True)
    prune(folder, "[0-9a-f]*", MAX_AUX)


def cached_format(key):
    folder = cache_dir("fmt")
    path = folder / f"{key}.fmt" if folder and key else None
    if path and path.is_file():
        os.utime(path)
        return path
    return None


def read_log(root):
    try:
        return (root / "main.log").read_bytes()
    except OSError:
        return None


def format_problem(root):
    # Un formato que no carga ni siquiera deja registro.
    log = read_log(root)
    return log is None or b"format file" in log


def cache_problem(root):
    """¿El fallo viene de la caché (auxiliares viejos o formato) y no del documento?"""
    log = read_log(root)
    cached = [f"./{name}:".encode() for name in aux_files(root)]
    return format_problem(root) or any(name in log for name in cached)


def compile_source(source):
    """Devuelve (True, pdf) o (False, mensaje)."""
    key = preamble_key(source)
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "main.tex").write_bytes(source)
        env = latex_env(tmp)
        try:
            args = ()
            warm = restore_aux(key, root)
            fmt = cached_format(key)
            if fmt:
                (root / "pre.fmt").symlink_to(fmt)
                args = ("-fmt=pre", "main.tex")
            before = aux_files(root)
            try:
                run_latex(tmp, env, *args)
            except subprocess.CalledProcessError:
                if not (warm or fmt) or not cache_problem(root):
                    raise
                # Lo guardado ya no encaja con el documento: se repite desde cero, como antes.
                if fmt and format_problem(root):
                    fmt.unlink(missing_ok=True)
                for name in aux_files(root):
                    (root / name).unlink()
                (root / "pre.fmt").unlink(missing_ok=True)
                args, before = (), {}
                run_latex(tmp, env)
            # Una pasada basta para la mayoría de documentos; solo se repite si LaTeX lo pide.
            if needs_rerun(root, before):
                run_latex(tmp, env, *args)
            result = (root / "main.pdf").read_bytes()
            store_aux(key, root)
            return True, result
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
            return False, prefix + (detail or b"Tiempo o recursos agotados.")


def build_format(key, source):
    """Precompila el preámbulo con mylatexformat y lo guarda solo si el documento compila con él."""
    folder = cache_dir("fmt")
    if not folder or not key or (folder / f"{key}.fmt").exists() or (folder / f"{key}.no").exists():
        return
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "main.tex").write_bytes(source)
        env = latex_env(tmp)
        try:
            run_latex(tmp, env, "-ini", "-jobname=pre", "&pdflatex", "mylatexformat.ltx", "main.tex")
            run_latex(tmp, env, "-fmt=pre", "main.tex")
            if not (root / "main.pdf").read_bytes().startswith(b"%PDF-"):
                raise OSError("sin PDF")
            staging = folder / f".{key}.nuevo"
            shutil.copyfile(root / "pre.fmt", staging)
            staging.rename(folder / f"{key}.fmt")
        except (OSError, subprocess.SubprocessError):
            # Este preámbulo no se lleva bien con mylatexformat: no se vuelve a intentar.
            (folder / f"{key}.no").touch()
    prune(folder, "*.fmt", MAX_FORMATS)
    prune(folder, "*.no", 64)


class Compile(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(15)
        size = int.from_bytes(self.rfile.read(4), "big")
        if not 0 < size <= MAX_SOURCE:
            return
        source = self.rfile.read(size)
        if len(source) != size:
            return
        digest = hashlib.sha256(source).digest()
        server = self.server
        if server.last and server.last[0] == digest:
            # Mismo documento que la última vez: el PDF ya está hecho.
            return self.wfile.write(b"P" + server.last[1])
        ok, payload = compile_source(source)
        server.last = (digest, payload) if ok else None
        self.wfile.write((b"P" if ok else b"E") + payload)
        if not ok:
            return
        key = preamble_key(source)
        if len(server.seen) > 256:
            server.seen.clear()
        server.seen[key] = server.seen.get(key, 0) + 1
        if key and server.seen[key] == 2:
            # Se está trabajando con este preámbulo: se precompila cuando el editor ya tiene su PDF.
            self.wfile.flush()
            self.connection.shutdown(socket.SHUT_WR)
            build_format(key, source)


class Server(socketserver.UnixStreamServer):
    last = None
    seen = {}


if __name__ == "__main__":
    Path(SOCKET).unlink(missing_ok=True)
    with Server(SOCKET, Compile) as server:
        os.chmod(SOCKET, 0o600)
        server.serve_forever()
