const $ = id => document.getElementById(id);
let token = "", url, dirty = false, previous = "";
const template = "\\documentclass{article}\n\\usepackage[T1]{fontenc}\n\\begin{document}\nHola, mundo.\n\\end{document}\n";
async function api(path, data) {
  const r = await fetch("/api/" + path, {method:data?"POST":"GET",headers:{"X-Studio-Key":token,"Content-Type":"application/json"},body:data?JSON.stringify(data):undefined});
  if(!r.ok) throw Error(await r.text());
  return r;
}
async function list(){
  const names=await (await api("projects")).json();
  $("list").replaceChildren(new Option("Nuevo proyecto",""),...names.map(n=>new Option(n,n)));
}
function clearPdf(){if(url)URL.revokeObjectURL(url);url=null;$("pdf").hidden=true;$("preview").removeAttribute("src");$("preview").hidden=true;$("preview-empty").hidden=false;}
async function action(fn){
  const controls=[...document.querySelectorAll("button,input,select,textarea")];controls.forEach(c=>c.disabled=true);
  try{await fn();}catch(e){$("status").textContent=e.message;}finally{controls.forEach(c=>c.disabled=false);}
}
$("login").onsubmit=e=>{e.preventDefault();action(async()=>{token=$("key").value;await list();$("key").value="";$("login").hidden=true;$("editor").hidden=false;$("source").value=template;$("status").textContent="";$("name").focus();});};
$("editor").oninput=e=>{if(e.target!==$("list")){dirty=true;clearPdf();}};
$("list").onchange=()=>action(async()=>{const n=$("list").value;if(dirty&&!confirm("¿Descartar los cambios sin guardar?")){$("list").value=previous;return;}
 const src=n?await (await api("open",{name:n})).text():template;$("name").value=n;$("source").value=src;previous=n;dirty=false;clearPdf();$("status").textContent="";});
const doc=()=>({name:$("name").value.trim(),source:$("source").value});
$("save").onclick=()=>action(async()=>{const d=doc();if(previous!==d.name&&[...$("list").options].some(o=>o.value===d.name)&&!confirm("¿Reemplazar el proyecto existente?"))return;
 await api("save",d);await list();$("list").value=previous=d.name;dirty=false;$("status").textContent="Proyecto guardado.";});
$("compile").onclick=()=>action(async()=>{clearPdf();$("status").textContent="Compilando…";const r=await api("compile",doc());url=URL.createObjectURL(await r.blob());$("pdf").href=url;$("pdf").download=$("name").value+".pdf";$("pdf").hidden=false;$("preview").src=url;$("preview").hidden=false;$("preview-empty").hidden=true;$("status").textContent="PDF listo.";});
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
