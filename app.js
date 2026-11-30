const $ = id => document.getElementById(id);
let url, dirty = false, previous = "";
const template = "\\documentclass{article}\n\\usepackage[T1]{fontenc}\n\\begin{document}\nHola, mundo.\n\\end{document}\n";
async function api(path, data) {
  const r = await fetch("./api/" + path, {method:data?"POST":"GET",headers:{"X-Studio-Request":"1","Content-Type":"application/json"},body:data?JSON.stringify(data):undefined});
  if(!r.ok) throw Error(await r.text());
  return r;
}
async function list(){
  const names=await (await api("projects")).json();
  $("list").replaceChildren(new Option("Nuevo proyecto",""),...names.map(n=>new Option(n,n)));
  $("project-links").replaceChildren(...names.map(n=>{const b=document.createElement("button");b.type="button";b.className="secondary project-link";b.textContent=n;b.onclick=()=>{$("list").value=n;$("list").dispatchEvent(new Event("change"));};return b;}));
}
let pdfTask, pdf, pageNumber = 1;
function clearPdf(){
  if (url) URL.revokeObjectURL(url);
  url=null;
  void pdfTask?.destroy().catch(()=>{});
  pdfTask=pdf=null;
  $("preview").width=0;
  $("preview").hidden=true;
  $("preview-nav").hidden=true;
  $("preview-empty").hidden=false;
  $("pdf").hidden=true;
}
async function renderPreview(){
  const page = await pdf.getPage(pageNumber);
  const base = page.getViewport({scale:1});
  const viewport = page.getViewport({scale:Math.min(2,1000/base.width,1450/base.height)});
  const canvas = $("preview");
  canvas.width=Math.ceil(viewport.width);
  canvas.height=Math.ceil(viewport.height);
  await page.render({canvasContext:canvas.getContext("2d",{alpha:false}),viewport}).promise;
  $("preview").hidden=false;
  $("preview-nav").hidden=false;
  $("preview-empty").hidden=true;
  $("page-count").textContent=pageNumber+" / "+pdf.numPages;
}
async function action(fn){
  const controls=[...document.querySelectorAll("button,input,select,textarea")];controls.forEach(c=>c.disabled=true);
  try{await fn();}catch(e){$("status").textContent=e.message;}finally{controls.forEach(c=>c.disabled=false);}
}
$("source").value=template;
action(async()=>{await list();});
$("new-project").onclick=()=>action(async()=>{
 if(dirty&&!confirm("¿Descartar los cambios sin guardar?"))return;
 $("list").value=previous="";$("name").value="";$("source").value=template;dirty=false;clearPdf();$("name").focus();updateStats();
});
function updateStats(){
 const s=$("source").value;
 $("stats").textContent=s.split("\n").length+" líneas · "+s.length+" caracteres";
}
$("source").addEventListener("input",updateStats);
updateStats();
$("source").addEventListener("keydown",e=>{
 if(e.key==="Tab"&&!e.shiftKey){e.preventDefault();const t=e.target;t.setRangeText("  ",t.selectionStart,t.selectionEnd,"end");t.dispatchEvent(new Event("input",{bubbles:true}));}
 if(e.key==="Escape")$("name").focus();
});
$("editor").oninput=e=>{if(e.target!==$("list")){dirty=true;clearPdf();}};
$("list").onchange=()=>action(async()=>{const n=$("list").value;if(dirty&&!confirm("¿Descartar los cambios sin guardar?")){$("list").value=previous;return;}
 const src=n?await (await api("open",{name:n})).text():template;$("name").value=n;$("source").value=src;previous=n;dirty=false;updateStats();clearPdf();$("status").textContent="";});
const doc=()=>({name:$("name").value.trim(),source:$("source").value});
$("save").onclick=()=>action(async()=>{const d=doc();if(previous!==d.name&&[...$("list").options].some(o=>o.value===d.name)&&!confirm("¿Reemplazar el proyecto existente?"))return;
 await api("save",d);await list();$("list").value=previous=d.name;dirty=false;$("status").textContent="Proyecto guardado.";});
$("compile").onclick=()=>action(async()=>{clearPdf();$("status").textContent="Compilando…";const r=await api("compile",doc());const blob=await r.blob();url=URL.createObjectURL(blob);$("pdf").href=url;$("pdf").download=$("name").value+".pdf";$("pdf").hidden=false;$("status").textContent="PDF listo.";
 try {
  const { getDocument, GlobalWorkerOptions } = await import("./pdf.min.mjs");
  GlobalWorkerOptions.workerSrc = "./pdf.worker.min.mjs";
  pdfTask=getDocument({data:await blob.arrayBuffer(),isEvalSupported:false,useWasm:false,useSystemFonts:true});
  pdf=await pdfTask.promise;
  pageNumber=1;
  await renderPreview();
 } catch {
  void pdfTask?.destroy().catch(()=>{});
  pdfTask=pdf=null;
  $("preview").width=0;
  $("status").textContent="PDF listo para descargar. Vista previa no disponible.";
 }});
window.addEventListener("beforeunload",e=>{if(dirty){e.preventDefault();e.returnValue="";}});

document.addEventListener("keydown", event => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter" &&
      !$("editor").hidden && !$("compile").disabled) {
    event.preventDefault();
    $("compile").click();
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s" &&
      !$("editor").hidden && !$("save").disabled) {
    event.preventDefault();
    $("save").click();
  }
});

for (const [id, direction] of [["prev-page",-1],["next-page",1]]) {
  $(id).onclick=()=>action(async()=>{
    if (!pdf) return;
    pageNumber=Math.max(1,Math.min(pdf.numPages,pageNumber+direction));
    await renderPreview();
  });
}
