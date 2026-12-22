// Avisa cuando se ha publicado una versión nueva y esta pestaña sigue con la anterior: los archivos viejos
// ya no existen y fallan cosas como descargar un PDF. No recarga sola, para no perder lo que se esté escribiendo.
const CADA = 10 * 60 * 1000;
const principal = (html) => (html.match(/assets\/index-[\w-]+\.js/) || [])[0];

function avisar() {
  if (document.getElementById("version-nueva")) return;
  const d = document.createElement("div");
  d.id = "version-nueva";
  d.setAttribute("role", "status");
  d.style.cssText = "position:fixed;left:50%;bottom:20px;transform:translateX(-50%);z-index:9999;background:#1F4F37;color:#fff;padding:12px 16px;border-radius:12px;box-shadow:0 6px 24px rgba(0,0,0,.25);display:flex;gap:14px;align-items:center;font:14px Inter,sans-serif;max-width:92vw";
  const t = document.createElement("span");
  t.textContent = "Hay una versión nueva de Finanzas. Guarda lo que tengas a medias y actualiza.";
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = "Actualizar";
  b.style.cssText = "background:#fff;color:#1F4F37;border:0;border-radius:8px;padding:8px 14px;font-weight:700;cursor:pointer";
  b.onclick = () => window.location.reload();
  d.append(t, b);
  document.body.append(d);
}

export function vigilarVersion() {
  const actual = principal([...document.scripts].map((s) => s.src).join(" "));
  if (!actual) return; // en desarrollo no hay versiones
  window.addEventListener("vite:preloadError", avisar);
  let ultima = Date.now();
  const mirar = async () => {
    if (document.hidden || Date.now() - ultima < CADA) return;
    ultima = Date.now();
    try {
      const r = await fetch(`${window.location.pathname}?v=${ultima}`, { cache: "no-store" });
      const nueva = r.ok && principal(await r.text());
      if (nueva && nueva !== actual) avisar();
    } catch { /* sin conexión: ya se mirará */ }
  };
  document.addEventListener("visibilitychange", mirar);
  setInterval(mirar, 60000);
}
