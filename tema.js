// Tema claro/oscuro. Se carga en <head> sin defer para aplicar la elección antes del primer pintado.
// 'auto' sigue al sistema; 'light' y 'dark' fuerzan el tema. La elección se comparte con el login.
(() => {
  const CLAVE = 'homelab-tema', ORDEN = ['auto', 'light', 'dark'];
  const NOMBRE = {auto: 'Sistema', light: 'Claro', dark: 'Oscuro'};
  const html = document.documentElement;
  const leer = () => { try { const v = localStorage.getItem(CLAVE); return ORDEN.includes(v) ? v : 'auto'; } catch { return 'auto'; } };
  const aplicar = v => { if (v === 'auto') delete html.dataset.theme; else html.dataset.theme = v; };
  aplicar(leer());
  const pintar = b => {
    const v = leer(), sig = ORDEN[(ORDEN.indexOf(v) + 1) % ORDEN.length];
    b.dataset.tema = v;
    b.querySelector('.tema-txt').textContent = NOMBRE[v];
    b.setAttribute('aria-label', `Tema: ${NOMBRE[v]}. Cambiar a ${NOMBRE[sig]}`);
    b.title = `Tema: ${NOMBRE[v]} (pulsa para ${NOMBRE[sig].toLowerCase()})`;
  };
  document.addEventListener('DOMContentLoaded', () => {
    for (const b of document.querySelectorAll('[data-tema-btn]')) {
      pintar(b);
      b.addEventListener('click', () => {
        const v = ORDEN[(ORDEN.indexOf(leer()) + 1) % ORDEN.length];
        try { localStorage.setItem(CLAVE, v); } catch {}
        aplicar(v); pintar(b);
        dispatchEvent(new Event('homelab-tema'));
      });
    }
  });
  // Otra pestaña cambió el tema
  addEventListener('storage', e => { if (e.key === CLAVE) { aplicar(leer()); document.querySelectorAll('[data-tema-btn]').forEach(pintar); } });
})();
