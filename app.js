const $ = id => document.getElementById(id);
const MAX_SOURCE = 256 * 1024;
const DRAFT_KEY = "latex-studio:borrador";
const MAX_CANVAS_PIXELS = 8e6; // ~32 MB de lienzo como mucho, también en pantallas HiDPI.

const preamble = "\\usepackage[spanish,es-tabla]{babel}\n\\usepackage[T1]{fontenc}\n\\usepackage{lmodern}\n\\usepackage{amsmath,amssymb}\n";
const templates = {
  article: "\\documentclass[11pt,a4paper]{article}\n" + preamble +
    "\\usepackage[margin=2.5cm]{geometry}\n\n\\title{Título del documento}\n\\author{}\n\\date{\\today}\n\n" +
    "\\begin{document}\n\\maketitle\n\n\\section{Introducción}\nHola, mundo. La identidad de Euler: $e^{i\\pi} + 1 = 0$.\n\n\\end{document}\n",
  exercises: "\\documentclass[11pt,a4paper]{article}\n" + preamble +
    "\\usepackage{amsthm}\n\\usepackage[margin=2cm]{geometry}\n\n\\theoremstyle{definition}\n\\newtheorem{ejercicio}{Ejercicio}\n\n" +
    "\\begin{document}\n\\section*{Hoja de ejercicios}\n\n\\begin{ejercicio}\nCalcula $\\displaystyle\\int_0^1 x\\,e^{x}\\,dx$.\n\\end{ejercicio}\n" +
    "\\begin{proof}[Solución]\nPor partes: $\\int_0^1 x e^x\\,dx = \\left[x e^x\\right]_0^1 - \\int_0^1 e^x\\,dx = e - (e - 1) = 1$.\n\\end{proof}\n\n\\end{document}\n",
  beamer: "\\documentclass{beamer}\n\\usepackage[spanish]{babel}\n\\usepackage[T1]{fontenc}\n\\usepackage{lmodern}\n\\usetheme{Madrid}\n\n" +
    "\\title{Presentación}\n\\author{}\n\\date{\\today}\n\n\\begin{document}\n\\frame{\\titlepage}\n\n" +
    "\\begin{frame}{Primera diapositiva}\n  \\begin{itemize}\n    \\item Idea principal\n    \\item<2-> Aparece después\n  \\end{itemize}\n\\end{frame}\n\n\\end{document}\n",
  empty: "\\documentclass{article}\n\\usepackage[T1]{fontenc}\n\\begin{document}\n\n\\end{document}\n",
};
const snippets = {
  math: ["$", "$"],
  equation: ["\\begin{equation}\n  ", "\n\\end{equation}\n"],
  align: ["\\begin{align*}\n  ", " &= \\\\\n\\end{align*}\n"],
  itemize: ["\\begin{itemize}\n  \\item ", "\n\\end{itemize}\n"],
  enumerate: ["\\begin{enumerate}\n  \\item ", "\n\\end{enumerate}\n"],
  table: ["\\begin{table}[h]\n  \\centering\n  \\begin{tabular}{|c|c|}\n    \\hline\n    ", " & \\\\\n    \\hline\n  \\end{tabular}\n  \\caption{}\n\\end{table}\n"],
  section: ["\\section{", "}\n"],
  frac: ["\\frac{", "}{}"],
};
const hints = [
  [/Undefined control sequence/, "Comando desconocido: revisa la ortografía o si falta un \\usepackage."],
  [/File `([^']+)' not found/, "El compilador no tiene ese archivo o paquete instalado."],
  [/Missing \$ inserted/, "Hay notación matemática fuera de $…$ (por ejemplo _ o ^)."],
  [/Extra alignment tab/, "Sobran & en una fila de la tabla."],
  [/Missing \\begin\{document\}/, "Falta \\begin{document} o hay texto antes de él."],
  [/\\begin\{(\w+)\}.*ended by \\end\{(\w+)\}/, "Un entorno se cierra con un nombre distinto al que se abrió."],
  [/Runaway argument|File ended while scanning/, "Falta una llave } de cierre."],
  [/Tiempo agotado/, "La compilación superó el tiempo máximo."],
];

let dirty = false, previous = "", projects = [];
let pdfTask = null, pdf = null, pageNumber = 1, zoom = 1, renderTask = null, url = null;

// Guardar y borrar exigen un código TOTP detrás de Homelab: si el servidor
// responde 401 se pide, vale unos minutos y se reintenta.
async function api(path, data) {
  const request = () => fetch("./api/" + path, {
    method: data ? "POST" : "GET",
    headers: {"X-Studio-Request": "1", "Content-Type": "application/json",
      "X-Homelab-Code": sessionStorage.getItem("studio-code") || ""},
    body: data ? JSON.stringify(data) : undefined,
  });
  let r = await request();
  for (let n = 0; data && r.status === 401 && n < 2; n++) {
    const code = prompt(n ? "Código incorrecto o ya usado. Espera al siguiente:" : "Código del autenticador (6 dígitos):");
    if (!code) break;
    sessionStorage.setItem("studio-code", code.trim());
    r = await request();
  }
  // Sesión de Homelab caducada: Nginx redirige a /_login y llega su página en HTML.
  if (r.redirected && new URL(r.url).pathname === "/_login") throw Error("La sesión de Homelab ha caducado. Recarga la página para volver a entrar.");
  if (r.status === 401) throw Object.assign(Error("Hace falta un código del autenticador válido."), {status: 401});
  if (!r.ok) throw Object.assign(Error(await r.text()), {status: r.status});
  return r;
}

// Folio reacciona en el mensaje de estado: "ok" celebra, "error" busca con la lupa.
function setFolio(state) {
  if (state) $("status-box").dataset.folio = state; else delete $("status-box").dataset.folio;
}

function setStatus(text, folio = "") {
  $("status").textContent = text;
  setFolio(folio);
  if (text) { $("errors").hidden = $("log-box").hidden = true; }
}

function setDirty(value) {
  dirty = value;
  $("guardado").textContent = value ? "Sin guardar" : previous ? "Guardado" : "";
  $("guardado").classList.toggle("pendiente", value);
  document.title = (value ? "• " : "") + "LaTeX Studio";
}

// ---------- Proyectos ----------
async function list() {
  projects = await (await api("projects")).json();
  renderLinks();
  $("project-count").textContent = projects.length ? projects.length + " de 100 proyectos" : "Aún no has guardado ningún proyecto.";
}

function renderLinks() {
  const term = $("filter").value.trim().toLowerCase();
  $("project-links").replaceChildren(...projects.filter(n => n.toLowerCase().includes(term)).map(n => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "project-link";
    b.textContent = n;
    if (n === previous) b.setAttribute("aria-current", "true");
    b.onclick = () => openProject(n);
    return b;
  }));
}

function loadDocument(name, source) {
  $("name").value = name;
  $("source").value = source;
  previous = name;
  $("source").scrollTop = 0;
  $("source").setSelectionRange(0, 0);
  setDirty(false);
  clearDraft();
  clearPdf();
  setStatus("");
  updateStats();
  renderLinks();
}

const doc = () => ({name: $("name").value.trim(), source: $("source").value});
const confirmDiscard = () => !dirty || confirm("¿Descartar los cambios sin guardar?");

// ---------- Borrador local (evita perder trabajo si se cierra la pestaña) ----------
let draftTimer = null;
function writeDraft() {
  clearTimeout(draftTimer);
  draftTimer = null;
  try { localStorage.setItem(DRAFT_KEY, JSON.stringify({...doc(), previous})); } catch { /* sin espacio o bloqueado */ }
}
function scheduleDraft() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(writeDraft, 800);
}
// Al cerrar o recargar, guarda al momento el borrador pendiente.
window.addEventListener("pagehide", () => { if (draftTimer !== null) writeDraft(); });
function clearDraft() {
  clearTimeout(draftTimer);
  draftTimer = null;
  try { localStorage.removeItem(DRAFT_KEY); } catch { /* ignorado */ }
}
function restoreDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY) || "null");
    if (!d || typeof d.source !== "string") return false;
    $("name").value = typeof d.name === "string" ? d.name : "";
    $("source").value = d.source;
    previous = typeof d.previous === "string" ? d.previous : "";
    setDirty(true);
    setStatus("Se ha recuperado un borrador sin guardar de este navegador.");
    return true;
  } catch { return false; }
}

// ---------- Vista previa ----------
function clearPdf() {
  renderTask?.cancel();
  renderTask = null;
  if (url) URL.revokeObjectURL(url);
  url = null;
  void pdfTask?.destroy().catch(() => {});
  pdfTask = pdf = null;
  const canvas = $("preview");
  canvas.width = canvas.height = 0; // libera la memoria del lienzo
  canvas.hidden = $("preview-nav").hidden = $("pdf").hidden = $("stale").hidden = true;
  $("preview-empty").hidden = false;
}

async function renderPreview() {
  if (!pdf) return;
  renderTask?.cancel();
  const page = await pdf.getPage(pageNumber);
  const base = page.getViewport({scale: 1});
  const fit = Math.max(200, $("paper").clientWidth - 24) / base.width;
  const cssScale = fit * zoom;
  const dpr = window.devicePixelRatio || 1;
  const pixelScale = Math.min(cssScale * dpr, Math.sqrt(MAX_CANVAS_PIXELS / (base.width * base.height)));
  const viewport = page.getViewport({scale: pixelScale});
  const canvas = $("preview");
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  canvas.style.width = Math.floor(base.width * cssScale) + "px";
  renderTask = page.render({canvasContext: canvas.getContext("2d", {alpha: false}), viewport});
  try { await renderTask.promise; } catch (e) { if (e?.name === "RenderingCancelledException") return; throw e; }
  finally { page.cleanup(); }
  canvas.hidden = $("preview-nav").hidden = false;
  $("preview-empty").hidden = true;
  $("page-count").textContent = "Página " + pageNumber + " de " + pdf.numPages;
  $("prev-page").disabled = pageNumber <= 1;
  $("next-page").disabled = pageNumber >= pdf.numPages;
}

// ---------- Errores de compilación ----------
function showErrors(log) {
  const found = [];
  const seen = new Set();
  for (const m of log.matchAll(/^(?:\.\/)?main\.tex:(\d+): (.+)$/gm)) {
    if (!seen.has(m[1] + m[2])) { seen.add(m[1] + m[2]); found.push({line: +m[1], text: m[2]}); }
  }
  if (!found.length) {
    const bang = log.match(/^! (.+)$/m), line = log.match(/^l\.(\d+)/m);
    if (bang || line) found.push({line: line ? +line[1] : 0, text: bang ? bang[1] : "Error de LaTeX"});
  }
  if (!found.length && /Tiempo agotado/.test(log)) found.push({line: 0, text: "Tiempo agotado"});
  $("status").textContent = found.length ? found.length === 1 ? "Hay un error:" : "Hay " + found.length + " errores:" : "No se pudo compilar. Revisa el registro.";
  setFolio("error");
  $("errors").replaceChildren(...found.slice(0, 5).map(({line, text}) => {
    const li = document.createElement("li");
    const hint = hints.find(([re]) => re.test(text))?.[1];
    if (line) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = "Línea " + line;
      b.onclick = () => goToLine(line);
      li.append(b, " ");
    }
    const msg = document.createElement("span");
    msg.textContent = hint || text;
    if (hint) msg.title = text;
    li.append(msg);
    return li;
  }));
  markErrors(found.map(e => e.line));
  $("errors").hidden = !found.length;
  $("log").textContent = log;
  $("log-box").hidden = false;
}

function goToLine(n) {
  const t = $("source");
  const lines = t.value.split("\n");
  const start = lines.slice(0, n - 1).reduce((s, l) => s + l.length + 1, 0);
  const end = start + (lines[n - 1]?.length ?? 0);
  show("codigo");
  t.focus();
  t.setSelectionRange(start, end);
  t.scrollTop = Math.max(0, ($("lineas").children[n - 1]?.offsetTop ?? 0) - t.clientHeight / 3);
  updateStats();
}

// ---------- Coloreado y números de línea ----------
// El textarea es el editor real; debajo hay una capa con el mismo texto coloreado.
// Solo se rehacen las líneas que cambian, para que escribir vaya fluido en documentos largos.
const TOKEN = /(\\%)|(%.*$)|(\$\$?(?:\\.|[^$\\])+\$\$?)|(\\(?:begin|end)\s*\{[^}]*\})|(\\(?:part|chapter|(?:sub){0,2}section|paragraph|title|caption)\*?)|(\\(?:[a-zA-Z@]+\*?|.))|([{}[\]&])/g;
const KINDS = ["cmd", "com", "mat", "ent", "sec", "cmd", "sig"];
let painted = [];
function paintLine(text) {
  const div = document.createElement("div");
  let last = 0;
  for (const m of text.matchAll(TOKEN)) {
    if (m.index > last) div.append(text.slice(last, m.index));
    const span = document.createElement("span");
    span.className = KINDS[m.slice(1).findIndex(Boolean)];
    span.textContent = m[0];
    div.append(span);
    last = m.index + m[0].length;
  }
  div.append(last < text.length ? text.slice(last) : last ? "" : "\u200b");
  return div;
}
function paintSource() {
  const lines = $("source").value.split("\n"), box = $("lineas");
  let a = 0, b = 0;
  const common = Math.min(lines.length, painted.length);
  while (a < common && lines[a] === painted[a]) a++;
  while (b < common - a && lines[lines.length - 1 - b] === painted[painted.length - 1 - b]) b++;
  if (a < Math.max(lines.length, painted.length) || lines.length !== painted.length) {
    const tail = box.children[painted.length - b] ?? null;
    for (let i = painted.length - b - a; i > 0; i--) box.children[a].remove();
    const fresh = document.createDocumentFragment();
    for (const l of lines.slice(a, lines.length - b)) fresh.append(paintLine(l));
    box.insertBefore(fresh, tail);
    painted = lines;
    $("editor").style.setProperty("--cifras", Math.max(2, String(lines.length).length));
  }
  syncScroll();
}
function syncScroll() {
  $("lineas").style.transform = "translateY(" + -$("source").scrollTop + "px)";
}
function markErrors(numbers) {
  for (const d of document.querySelectorAll("#lineas .mal")) d.classList.remove("mal");
  for (const n of numbers) $("lineas").children[n - 1]?.classList.add("mal");
}
$("source").addEventListener("scroll", syncScroll, {passive: true});
// La barra de desplazamiento resta ancho al texto: la capa debe partir las líneas igual.
new ResizeObserver(() => {
  const t = $("source");
  $("editor").style.setProperty("--barra", t.offsetWidth - t.clientWidth + "px");
  syncScroll();
}).observe($("source"));

// ---------- Editor ----------
function updateStats() {
  const t = $("source"), s = t.value;
  const before = s.slice(0, t.selectionStart);
  const line = before.split("\n").length, col = before.length - before.lastIndexOf("\n");
  const bytes = new TextEncoder().encode(s).length;
  $("stats").textContent = bytes > MAX_SOURCE * .8 ? (bytes / 1024).toFixed(0) + " de 256 KiB" : "Línea " + line + ", columna " + col;
  paintSource();
  $("stats").classList.toggle("over", bytes > MAX_SOURCE);
}

function edit(t, start, end, text, selStart, selEnd) {
  t.setRangeText(text, start, end);
  t.setSelectionRange(selStart ?? start + text.length, selEnd ?? selStart ?? start + text.length);
  t.dispatchEvent(new Event("input", {bubbles: true}));
}

function lineBlock(t) {
  const v = t.value;
  const start = v.lastIndexOf("\n", t.selectionStart - 1) + 1;
  let end = v.indexOf("\n", t.selectionEnd - (t.selectionEnd > t.selectionStart && v[t.selectionEnd - 1] === "\n" ? 1 : 0));
  if (end < 0) end = v.length;
  return {start, end, lines: v.slice(start, end).split("\n")};
}

function transformLines(t, fn) {
  const {start, end, lines} = lineBlock(t);
  const out = lines.map(fn).join("\n");
  edit(t, start, end, out, start, start + out.length);
}

$("source").addEventListener("keydown", e => {
  const t = e.target;
  if (e.key === "Tab") {
    e.preventDefault();
    if (e.shiftKey) transformLines(t, l => l.replace(/^ {1,2}/, ""));
    else if (t.selectionStart !== t.selectionEnd && t.value.slice(t.selectionStart, t.selectionEnd).includes("\n")) transformLines(t, l => "  " + l);
    else edit(t, t.selectionStart, t.selectionEnd, "  ");
  } else if ((e.ctrlKey || e.metaKey) && e.key === "/") {
    e.preventDefault();
    const {lines} = lineBlock(t);
    const commented = lines.filter(l => l.trim()).every(l => /^\s*%/.test(l));
    transformLines(t, l => commented ? l.replace(/^(\s*)% ?/, "$1") : (l.trim() ? "% " + l : l));
  } else if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    // Mantiene la sangría de la línea anterior.
    const indent = t.value.slice(t.value.lastIndexOf("\n", t.selectionStart - 1) + 1, t.selectionStart).match(/^[ \t]*/)[0];
    if (indent) { e.preventDefault(); edit(t, t.selectionStart, t.selectionEnd, "\n" + indent); }
  } else if (e.key === "Escape") {
    $("name").focus();
  }
});
for (const ev of ["keyup", "click", "select"]) $("source").addEventListener(ev, updateStats);

$("source").addEventListener("input", () => {
  updateStats();
  setDirty(true);
  scheduleDraft();
  markErrors([]);
  if (pdf) $("stale").hidden = false; // la vista previa se conserva, pero se marca como antigua
});
$("name").addEventListener("input", () => { setDirty(true); scheduleDraft(); });

document.querySelector(".chips").addEventListener("click", e => {
  const key = e.target.closest("[data-snippet]")?.dataset.snippet;
  if (!key) return;
  const [before, after] = snippets[key];
  const t = $("source");
  const selected = t.value.slice(t.selectionStart, t.selectionEnd);
  const start = t.selectionStart;
  edit(t, start, t.selectionEnd, before + selected + after, start + before.length, start + before.length + selected.length);
  t.focus();
});

// ---------- Acciones ----------
async function action(fn) {
  // El textarea sigue activo: no pierde el foco ni el cursor mientras se compila o guarda.
  const controls = [...document.querySelectorAll("button,input,select")].filter(c => c.id !== "filter" && !c.disabled);
  controls.forEach(c => c.disabled = true);
  document.body.setAttribute("aria-busy", "true");
  try { await fn(); }
  catch (e) { setStatus(e.message || "Error inesperado"); }
  finally {
    controls.forEach(c => c.disabled = false);
    document.body.removeAttribute("aria-busy");
    if (pdf) { $("prev-page").disabled = pageNumber <= 1; $("next-page").disabled = pageNumber >= pdf.numPages; }
  }
}

const canUse = d => typeof d.showModal === "function";
$("new-project").onclick = () => { closeProjects(); if (canUse($("plantillas"))) $("plantillas").showModal(); else newDocument("article"); };
function newDocument(kind) {
  if (!confirmDiscard()) return;
  loadDocument("", templates[kind] || templates.article);
  show("codigo");
  $("name").focus();
}
for (const card of document.querySelectorAll("[data-template]")) {
  card.onclick = () => { $("plantillas").close(); newDocument(card.dataset.template); };
}
function openProject(n) {
  closeProjects();
  return action(async () => {
    if (n === previous && !dirty) return;
    if (!confirmDiscard()) return;
    loadDocument(n, await (await api("open", {name: n})).text());
    show("codigo");
  });
}

$("filter").addEventListener("input", renderLinks);

$("save").onclick = () => action(async () => {
  const d = doc();
  if (!d.name) { $("name").focus(); throw Error("Escribe un nombre para el proyecto."); }
  if (previous !== d.name && projects.includes(d.name) && !confirm("¿Reemplazar el proyecto existente?")) return;
  await api("save", d);
  previous = d.name;
  setDirty(false);
  clearDraft();
  await list();
  setStatus("Proyecto guardado.", "");
});

$("delete").onclick = () => action(async () => {
  $("delete").closest("details").open = false;
  const n = previous;
  if (!n || !projects.includes(n)) throw Error("Este proyecto aún no está guardado.");
  if (!confirm("¿Eliminar «" + n + "» del servidor? No se puede deshacer.")) return;
  await api("delete", {name: n});
  loadDocument("", templates.article);
  await list();
  setStatus("Proyecto «" + n + "» eliminado.");
});

function download(blob, name) {
  const a = document.createElement("a");
  const href = URL.createObjectURL(blob);
  a.href = href;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
const fileName = ext => ($("name").value.trim() || "documento") + ext;

$("download-tex").onclick = () => {
  $("download-tex").closest("details").open = false;
  download(new Blob([$("source").value], {type: "text/x-tex"}), fileName(".tex"));
};

$("upload").onchange = () => action(async () => {
  const file = $("upload").files[0];
  $("upload").value = "";
  $("upload").closest("details").open = false;
  if (!file) return;
  if (file.size > MAX_SOURCE) throw Error("El archivo supera 256 KiB.");
  if (!confirmDiscard()) return;
  const text = await file.text();
  loadDocument(file.name.replace(/\.[^.]+$/, "").replace(/[^\p{L}\p{N}_ -]/gu, "-").slice(0, 80), text);
  previous = "";
  setDirty(true);
  scheduleDraft();
  setStatus("Archivo abierto. Guárdalo para tenerlo en el servidor.");
});

$("compile").onclick = () => action(async () => {
  const d = doc();
  if (new TextEncoder().encode(d.source).length > MAX_SOURCE) throw Error("El documento supera 256 KiB.");
  setStatus("Compilando…");
  let r;
  try { r = await api("compile", {source: d.source}); }
  catch (e) {
    if (e.status === 422) { showErrors(e.message); if (pdf) $("stale").hidden = false; return; }
    throw e;
  }
  const blob = await r.blob();
  const keepPage = pageNumber;
  clearPdf();
  url = URL.createObjectURL(blob);
  $("pdf").href = url;
  $("pdf").download = fileName(".pdf");
  $("pdf").hidden = false;
  setStatus("PDF listo.", "ok");
  show("pdf");
  try {
    const {getDocument, GlobalWorkerOptions} = await import("./pdf.min.mjs");
    GlobalWorkerOptions.workerSrc = "./pdf.worker.min.mjs";
    pdfTask = getDocument({data: await blob.arrayBuffer(), isEvalSupported: false, useWasm: false, useSystemFonts: true, enableXfa: false});
    pdf = await pdfTask.promise;
    pageNumber = Math.min(keepPage, pdf.numPages); // conserva la página que estabas mirando
    await renderPreview();
  } catch {
    void pdfTask?.destroy().catch(() => {});
    pdfTask = pdf = null;
    $("preview").width = 0;
    setStatus("PDF listo para descargar. Vista previa no disponible.");
  }
});

for (const [id, direction] of [["prev-page", -1], ["next-page", 1]]) {
  $(id).onclick = () => action(async () => {
    if (!pdf) return;
    pageNumber = Math.max(1, Math.min(pdf.numPages, pageNumber + direction));
    await renderPreview();
  });
}
for (const [id, factor] of [["zoom-in", 1.25], ["zoom-out", 0.8]]) {
  $(id).onclick = () => action(async () => {
    zoom = Math.max(0.5, Math.min(3, zoom * factor));
    await renderPreview();
  });
}
let resizeTimer;
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => void renderPreview().catch(() => {}), 200); });

window.addEventListener("beforeunload", e => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });

document.addEventListener("keydown", e => {
  if (!(e.ctrlKey || e.metaKey) || document.querySelector("dialog[open]")) return;
  if (e.key === "Enter" && !$("compile").disabled) { e.preventDefault(); $("compile").click(); }
  if (e.key.toLowerCase() === "s" && !$("save").disabled) { e.preventDefault(); $("save").click(); }
});

// ---------- Paneles ----------
const narrow = matchMedia("(max-width: 899px)");
const store = {
  get(k) { try { return localStorage.getItem("latex-studio:" + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem("latex-studio:" + k, v); } catch { /* bloqueado */ } },
};
// En pantallas estrechas se ve un panel cada vez; en anchas, los dos.
function show(view) {
  $("app").dataset.vista = view;
  for (const b of document.querySelectorAll("[data-ver]")) b.setAttribute("aria-pressed", String(b.dataset.ver === view));
  if (narrow.matches && view === "pdf") void renderPreview().catch(() => {});
}
for (const b of document.querySelectorAll("[data-ver]")) b.onclick = () => show(b.dataset.ver);

function setProjects(open) {
  $("app").classList.toggle("con-lateral", open);
  $("ver-proyectos").setAttribute("aria-expanded", String(open));
}
function closeProjects() { if (narrow.matches) setProjects(false); }
$("ver-proyectos").onclick = () => {
  const open = !$("app").classList.contains("con-lateral");
  setProjects(open);
  if (!narrow.matches) { store.set("lateral", open ? "1" : "0"); void renderPreview().catch(() => {}); }
  else if (open) $("new-project").focus();
};
$("velo").onclick = () => setProjects(false);
$("lateral").addEventListener("keydown", e => { if (e.key === "Escape" && narrow.matches) { setProjects(false); $("ver-proyectos").focus(); } });
const placeProjects = () => setProjects(!narrow.matches && store.get("lateral") !== "0");
narrow.addEventListener("change", placeProjects);
placeProjects();

let split = 50;
function setSplit(value) {
  split = Math.max(25, Math.min(75, value));
  $("mesa").style.setProperty("--parte", split + "%");
  $("divisor").setAttribute("aria-valuenow", Math.round(split));
}
function endSplit() { store.set("parte", split.toFixed(1)); void renderPreview().catch(() => {}); }
setSplit(parseFloat(store.get("parte")) || 50);
$("divisor").addEventListener("pointerdown", e => {
  e.preventDefault();
  $("divisor").setPointerCapture(e.pointerId);
  const box = $("mesa").getBoundingClientRect();
  const move = m => setSplit((m.clientX - box.left) / box.width * 100);
  $("divisor").addEventListener("pointermove", move);
  $("divisor").addEventListener("lostpointercapture", () => { $("divisor").removeEventListener("pointermove", move); endSplit(); }, {once: true});
});
$("divisor").addEventListener("keydown", e => {
  const step = {ArrowLeft: -3, ArrowRight: 3}[e.key];
  if (step) { e.preventDefault(); setSplit(split + step); endSplit(); }
});
$("divisor").addEventListener("dblclick", () => { setSplit(50); endSplit(); });

// ---------- Diálogos y menú ----------
$("ver-atajos").onclick = () => { closeMenu(); $("atajos").showModal?.(); };
for (const d of document.querySelectorAll("dialog")) {
  d.addEventListener("click", e => { if (e.target === d || e.target.closest("[data-cerrar]")) d.close(); });
}
const menu = document.querySelector(".more");
function closeMenu() { menu.open = false; }
document.addEventListener("click", e => { if (menu.open && !menu.contains(e.target)) closeMenu(); });
menu.addEventListener("keydown", e => { if (e.key === "Escape") { closeMenu(); menu.querySelector("summary").focus(); } });
$("homelab").href = "https://" + location.hostname + "/";

// ---------- Arranque ----------
if (!restoreDraft()) $("source").value = templates.article;
updateStats();
action(list);
