// Aviso de clases ya cobradas: compara un ingreso que se apunta a mano en Finanzas con los
// cobros de clases que ya llegan solos desde Academia y Proshop (academia/datos → ingresos).
const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const importeDe = (i) => Number(i.importeTotal ?? i.importeBase ?? 0);
const dias = (a, b) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;
const nombreDe = (i) => i.alumnoNombre || String(i.concepto || "").split(" — ").slice(1).join(" — ");
const fechaClase = (i) => i.fechaClase || (String(i.concepto || "").match(/clase del (\d{4}-\d{2}-\d{2})/) || [])[1] || "";

// tx: { type, amount, date, category, activity, description, proveedor, negocio, entidad }
export function clasesYaCobradas(tx, ingresos) {
  if (tx.type !== "income" || tx.entidad === "club") return [];
  const texto = ` ${norm([tx.category, tx.subcategory, tx.activity, tx.description, tx.proveedor].join(" "))} `;
  const fecha = String(tx.date || "").slice(0, 10), importe = Number(tx.amount) || 0;
  const pareceClase = tx.negocio === "academia" || /\b(clases?|cursos?|academia|bono|alumn[oa]s?)\b/.test(texto);
  return (ingresos || []).filter((i) => {
    if (!(i.cobroId || i.categoria === "Cursos y grupos") || !(importeDe(i) > 0) || !/^\d{4}-\d{2}-\d{2}/.test(i.fecha || "") || !fecha) return false;
    const nombre = norm(nombreDe(i)), mismoNombre = nombre.length > 2 && texto.includes(` ${nombre} `);
    const mismoDia = fecha === i.fecha.slice(0, 10) || fecha === fechaClase(i);
    const mismoImporte = Math.abs(importeDe(i) - importe) < 0.01;
    // Alumno y fecha, alumno e importe en fechas cercanas, o importe y fecha si parece una clase.
    return (mismoNombre && (mismoDia || (mismoImporte && dias(fecha, i.fecha) <= 31))) || (pareceClase && mismoDia && mismoImporte);
  });
}

export function textoClaseCobrada(i) {
  const d = (f) => f.slice(0, 10).split("-").reverse().join("/");
  return `· ${String(i.concepto || "Clase").replace(/(\d{4})-(\d{2})-(\d{2})/, "$3/$2/$1")}: ${importeDe(i).toFixed(2).replace(".", ",")} €, cobrada el ${d(i.fecha)} en ${i.origen === "proshop" ? "Proshop" : "Academia"}`;
}

// ───────── Facturas de clases ya cobradas ─────────
const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;

// Cobros de clases que una factura puede cubrir: los que no están ya en otra factura.
// `sugerido`: el alumno sale en la factura; si no sale ninguno, coincide el importe en fechas cercanas.
export function cobrosParaFactura(factura, totalConIVA, ingresos, facturas) {
  const usados = new Set((facturas || []).filter((f) => f.id !== factura.id && f.estado === "emitida").flatMap((f) => (f.clasesCobradas || []).map((c) => c.id)));
  const texto = ` ${norm([factura.cliente?.nombre, factura.observaciones, ...(factura.lineas || []).flatMap((l) => [l.concepto, l.detalle])].join(" "))} `;
  const fecha = factura.fechaExpedicion || "";
  const lista = (ingresos || [])
    .filter((i) => i.id && (i.cobroId || i.categoria === "Cursos y grupos") && importeDe(i) > 0 && /^\d{4}-\d{2}-\d{2}/.test(i.fecha || "") && !usados.has(i.id))
    .map((i) => {
      const nombre = norm(nombreDe(i)), d = dias(fecha, i.fecha);
      return { id: i.id, concepto: i.concepto || "Clase", fecha: i.fecha.slice(0, 10), importe: r2(importeDe(i)),
        porNombre: nombre.length > 2 && texto.includes(` ${nombre} `) && d <= 92, porImporte: Math.abs(importeDe(i) - totalConIVA) < 0.01 && d <= 31 };
    });
  const hayNombre = lista.some((c) => c.porNombre);
  return lista
    .map(({ porNombre, porImporte, ...c }) => ({ ...c, sugerido: hayNombre ? porNombre : porImporte }))
    .sort((a, b) => b.sugerido - a.sugerido || b.fecha.localeCompare(a.fecha));
}

// Base que falta por apuntar como ingreso después de descontar lo ya cobrado (importes con IVA).
export function basePorIngresar(base, totalConIVA, clases) {
  const cobrado = r2((clases || []).reduce((s, c) => s + Number(c.importe || 0), 0));
  if (!(totalConIVA > 0) || cobrado <= 0) return base;
  const falta = r2(totalConIVA - cobrado);
  return falta <= 0.02 ? 0 : r2((base * falta) / totalConIVA);
}
