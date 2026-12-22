// Ventas de JMCF registradas en las apps Proshop y Academia, con el mismo formato que las líneas del
// TPV ({ d, f, s, p, c, b, i, t }) para verlas juntas en Ventas → JMCF. Solo se leen: no se guardan.
// Se suma lo mismo que en el Resumen: el total de cada ticket (las devoluciones ya vienen en negativo)
// y los cobros de clases y cursos.
const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const num = (x) => Number(x) || 0;
const diaMadrid = (f) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).format(f);
const fechaDe = (v) => {
  const f = typeof v?.toDate === "function" ? v.toDate() : typeof v?.seconds === "number" ? new Date(v.seconds * 1000) : new Date(v || NaN);
  return isNaN(f) ? null : f;
};
const linea = (d, f, s, p, c, b, t, app) => ({ d, f, s, p, c, b: r2(b), i: r2(r2(t) - r2(b)), t: r2(t), app });

// Una venta fiada que se anuló sin cobrarse no cuenta, ni ella ni su anulación (igual que en los informes de Proshop).
const cuenta = (v) => !v.anuladaPendiente && !((v.tipoDoc === "devolucion" || num(v.total) < 0) && v.metodoPago === "Pendiente de pago");

export function lineasDeProshop(ventas, productos) {
  const cat = new Map((productos || []).map((p) => [p.id, String(p.categoria || "").trim()]));
  return (ventas || []).filter(cuenta).flatMap((v) => {
    const f = fechaDe(v.creadoEn), total = r2(num(v.total));
    if (!f) return [];
    const d = diaMadrid(f), items = v.items || [];
    const ls = items.map((it) => {
      const b = num(it.baseImponible), t = it.subtotal != null ? num(it.subtotal) : b + num(it.cuotaIVA);
      return linea(d, "PRO SHOP", (cat.get(it.productoId) || (it.productoId === "envio" ? "Envíos" : "Sin categoría")).toUpperCase(), String(it.nombre || "Venta").trim(), num(it.cantidad), b, t, "proshop");
    });
    // Céntimos de redondeo (o tickets sin detalle): el total del día es siempre el de los tickets.
    const falta = r2(total - ls.reduce((s, l) => s + l.t, 0));
    if (falta && Math.abs(falta) <= 0.05 && ls.length) {
      const l = ls.reduce((a, x) => (Math.abs(x.t) > Math.abs(a.t) ? x : a));
      l.t = r2(l.t + falta); l.i = r2(l.t - l.b);
    } else if (falta) {
      const base = v.baseImponibleTotal != null ? num(v.baseImponibleTotal) - ls.reduce((s, l) => s + l.b, 0) : falta / 1.21;
      ls.push(linea(d, "PRO SHOP", "SIN DETALLE", items.length ? "Ajuste del ticket" : "Venta sin detalle", items.length ? 0 : 1, base, falta, "proshop"));
    }
    return ls;
  });
}

export function lineasDeClases(ingresos) {
  return (ingresos || [])
    .filter((i) => (i.cobroId || i.categoria === "Cursos y grupos") && num(i.importeTotal ?? i.importeBase) > 0 && /^\d{4}-\d{2}-\d{2}/.test(i.fecha || ""))
    .map((i) => {
      const t = num(i.importeTotal ?? i.importeBase);
      const nombre = i.tipoClase || String(i.concepto || "Clase").split(" — ")[0].split(" · clase del ")[0];
      return linea(i.fecha.slice(0, 10), "ACADEMIA", "CLASES PRO", nombre.trim() || "Clase", num(i.numClases) || 1, i.importeBase != null ? num(i.importeBase) : t / 1.21, t, "academia");
    });
}
