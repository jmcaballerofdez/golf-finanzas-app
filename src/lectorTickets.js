// Preparación y comprobación de lo que lee la IA de un ticket o factura.
const sinTildes = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// "1.234,56 €", "1234.56", 1234.56 → 1234.56 · null si no es un importe.
export function aNumero(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  let s = String(v ?? "").replace(/[€\s]|EUR/gi, "");
  if (!/\d/.test(s)) return null;
  const coma = s.lastIndexOf(","), punto = s.lastIndexOf(".");
  if (coma > punto) s = s.replace(/\./g, "").replace(",", ".");
  else if (coma >= 0) s = s.replace(/,/g, "");
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, "");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/* ---------- Fotos: se reducen antes de enviarlas (más rápido y sin el límite de tamaño) ---------- */
export function medidasPara(ancho, alto) {
  // Los tickets muy largos necesitan más altura para que la letra se siga leyendo.
  const tope = Math.max(ancho, alto) / Math.min(ancho, alto) > 2.2 ? 3000 : 2000;
  const k = Math.min(1, tope / Math.max(ancho, alto));
  return [Math.max(1, Math.round(ancho * k)), Math.max(1, Math.round(alto * k))];
}

const aBase64 = (file) => new Promise((ok, mal) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(",")[1]);
  r.onerror = () => mal(new Error("no se ha podido abrir el archivo"));
  r.readAsDataURL(file);
});

const jpegDe = (lienzo) => ({ imageBase64: lienzo.toDataURL("image/jpeg", 0.85).split(",")[1], mediaType: "image/jpeg" });

export async function prepararFoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode(); // respeta el giro con el que se hizo la foto
    const [w, h] = medidasPara(img.naturalWidth, img.naturalHeight);
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const x = c.getContext("2d");
    x.fillStyle = "#fff"; x.fillRect(0, 0, w, h);
    x.drawImage(img, 0, 0, w, h);
    return jpegDe(c);
  } catch (e) {
    // Formatos que el navegador no sabe abrir (HEIC en ordenador): se envía tal cual.
    return { imageBase64: await aBase64(file), mediaType: file.type || (/\.hei[cf]$/i.test(file.name || "") ? "image/heic" : "image/jpeg") };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/* ---------- PDF ---------- */
// Reconstruye los renglones: pdf.js da trozos sueltos con su posición.
export function renglones(items) {
  const filas = [];
  (items || []).filter((i) => String(i.str || "").trim()).forEach((i) => {
    const x = i.transform[4], y = i.transform[5];
    const f = filas.find((r) => Math.abs(r.y - y) <= 3);
    if (f) f.t.push({ x, s: i.str }); else filas.push({ y, t: [{ x, s: i.str }] });
  });
  return filas.sort((a, b) => b.y - a.y).map((f) => f.t.sort((a, b) => a.x - b.x).map((t) => t.s.trim()).join("  ")).join("\n");
}

// El lector admite 6000 caracteres: en facturas largas se conservan el principio (proveedor) y el final (total).
export const recortarTexto = (t) => (t.length <= 5900 ? t : `${t.slice(0, 3000)}\n[…]\n${t.slice(-2800)}`);

export async function abrirPdf(pdf) {
  const n = Math.min(pdf.numPages, 10);
  const trozos = [];
  for (let i = 1; i <= n; i++) trozos.push(renglones((await (await pdf.getPage(i)).getTextContent()).items));
  return trozos.join("\n").trim();
}

// PDF escaneado: se convierte en imagen la primera página y, si hay más, también la última.
export async function fotoDePdf(pdf) {
  const pags = [...new Set([1, pdf.numPages])];
  const lienzos = [];
  for (const n of pags) {
    const pag = await pdf.getPage(n);
    const v = pag.getViewport({ scale: 1 });
    const viewport = pag.getViewport({ scale: 1800 / Math.max(v.width, v.height) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
    await pag.render({ canvas, viewport }).promise;
    lienzos.push(canvas);
  }
  const c = document.createElement("canvas");
  c.width = Math.max(...lienzos.map((l) => l.width)); c.height = lienzos.reduce((s, l) => s + l.height, 0);
  const x = c.getContext("2d");
  x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
  let y = 0;
  lienzos.forEach((l) => { x.drawImage(l, 0, y); y += l.height; });
  return jpegDe(c);
}

/* ---------- Lectura sin IA (solo si la IA no responde y el PDF tiene texto) ---------- */
export function leerTextoSinIA(texto) {
  const RE = /-?(?:\d{1,3}(?:\.\d{3})+|\d+)[.,]\d{2}(?!\d)/g;
  const lineas = texto.split("\n").map((l) => l.trim()).filter(Boolean);
  const importes = (l) => [...l.matchAll(RE)].map((m) => aNumero(m[0]));
  const con = (re, no) => lineas.map((l, i) => [sinTildes(l), i]).filter(([l]) => re.test(l) && !(no && no.test(l)));
  let importe = null;
  for (const re of [/total\s+(a\s+pagar|factura|eur|ticket|importe)|importe\s+total|a\s+pagar/, /\btotal\b/]) {
    for (const [, i] of con(re, /sub\s*total|base|sin iva|total iva|cuota/).reverse()) {
      const v = importes(lineas[i]).length ? importes(lineas[i]) : importes(lineas[i + 1] || "");
      if (v.length) { importe = v[v.length - 1]; break; }
    }
    if (importe != null) break;
  }
  let fecha = null;
  const conFecha = [...con(/fecha/, /vencimiento/).map(([, i]) => lineas[i]), texto].map((l) => l.match(/\b(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{4}|\d{2})\b/)).find(Boolean);
  if (conFecha) {
    const [, d, m, a] = conFecha;
    if (+m >= 1 && +m <= 12 && +d >= 1 && +d <= 31) fecha = `${a.length === 2 ? "20" + a : a}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  }
  return { importeTotal: importe, fecha, proveedor: null, descripcion: null };
}

/* ---------- Resultado para el formulario ---------- */
// Mismo proveedor aunque cambien tildes, comas o la forma de escribir S.L.
const nombreEmpresa = (s) => sinTildes(s).replace(/[^a-z0-9]+/g, " ").trim().replace(/ (s ?l( ?u)?|s ?a( ?u)?)$/, "");

// Categoría que se usó la última vez con ese proveedor (mejor que la que propone la IA).
export function categoriaHabitual(proveedor, tipo, transacciones) {
  const p = nombreEmpresa(proveedor);
  if (p.length < 3) return "";
  const t = (transacciones || [])
    .filter((x) => x.type === tipo && x.category && nombreEmpresa(x.proveedor) === p)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  return t[0]?.category || "";
}

export function aFormulario(data, transacciones, hoy) {
  const total = aNumero(data?.importeTotal), base = aNumero(data?.importeBase);
  let iva = aNumero(data?.ivaPct);
  if (iva != null && iva > 0 && iva < 1) iva = Math.round(iva * 100);
  const fechaOk = /^\d{4}-\d{2}-\d{2}$/.test(data?.fecha || "") && !isNaN(new Date(data.fecha));
  const avisos = [];
  if (total == null) avisos.push("No se ve claro el importe total: escríbelo.");
  if (!fechaOk) avisos.push("No se ve la fecha: he puesto la de hoy, cámbiala si no es esa.");
  else if (data.fecha > hoy) avisos.push("La fecha leída es posterior a hoy: revísala.");
  else if (new Date(hoy) - new Date(data.fecha) > 400 * 86400000) avisos.push("La fecha leída es de hace más de un año: revísala.");
  if (total != null && base != null && iva != null && Math.abs(base * (1 + iva / 100) - total) > Math.max(0.05, Math.abs(total) * 0.002)) avisos.push("La base y el IVA no cuadran con el total (puede llevar varios tipos de IVA o retención): revísalos.");
  const tipo = data?.tipo === "ingreso" ? "income" : "expense";
  return {
    amount: total != null ? total.toFixed(2) : "",
    date: fechaOk ? data.fecha : hoy,
    description: String(data?.descripcion || data?.proveedor || "").slice(0, 60),
    proveedor: String(data?.proveedor || "").slice(0, 80),
    tipo,
    categoriaSugerida: categoriaHabitual(data?.proveedor, tipo, transacciones) || data?.categoriaSugerida || "",
    ivaPct: iva != null ? String(iva) : "",
    base: base != null ? base.toFixed(2) : "",
    ...(avisos.length ? { aviso: avisos.join(" ") } : {}),
  };
}

// Un segundo intento si el servicio falla deprisa (saturación o corte de red).
export async function leerConReintento(leer, datos) {
  const t0 = Date.now();
  try {
    return (await leer(datos)).data;
  } catch (e) {
    if (/invalid-argument|unauthenticated|permission/.test(e?.code || "") || Date.now() - t0 > 25000) throw e;
    await new Promise((r) => setTimeout(r, 1500));
    return (await leer(datos)).data;
  }
}
