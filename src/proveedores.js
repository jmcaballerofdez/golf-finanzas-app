// Facturas del Excel "Control de proveedores": cómo se leen y cómo se comparan con los gastos ya guardados.
// OJO: este archivo está repetido en golf-finanzas-app/src/proveedores.js y golf-functions/functions/proveedores-reglas.mjs.
// Tienen que ser idénticos: si no, la misma factura tendría dos identificadores y se duplicaría.
const normTx = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

const PROV_FAMILIAS = {
  "INSTALACIONES": "Instalaciones", "SUMINISTROS": "Suministros", "COMPETICIONES": "Competiciones", "MAQUINARIA": "Maquinaria",
  "ADMINISTRACION": "Administración", "MARKETING Y PUBLICIDAD": "Marketing y publicidad", "MANTENIMIENTO": "Mantenimiento",
  "RRHH": "Recursos humanos", "LIMPIEZA E HIGIENE": "Limpieza e higiene", "GASTOS REPRESENTACION": "Gastos de representación",
};
export const provLimpio = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
export const provNorm = (s) => normTx(provLimpio(s)).replace(/[º°.]/g, "").replace(/\s+/g, " ").trim();
const provTitulo = (s) => { const t = provLimpio(s).toLowerCase(); return t ? t.charAt(0).toUpperCase() + t.slice(1) : ""; };

function provHash(texto) {
  let h1 = 0x811c9dc5, h2 = 0x9747b28c;
  for (let i = 0; i < texto.length; i++) {
    const c = texto.charCodeAt(i);
    h1 ^= c; h1 = Math.imul(h1, 16777619) >>> 0;
    h2 ^= c; h2 = Math.imul(h2, 2246822519) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

function provImporte(v) {
  if (typeof v === "number") return isFinite(v) ? v : null;
  let s = String(v ?? "").replace(/[€\s]/g, "");
  if (!s) return null;
  if (s.includes(",") && s.includes(".")) s = s.replace(/\./g, "").replace(",", ".");
  else if (s.includes(",")) s = s.replace(",", ".");
  const n = parseFloat(s);
  return isFinite(n) && /^-?\d+(\.\d+)?$/.test(s) ? n : null;
}

// Devuelve "AAAA-MM-DD" a partir de una fecha de Excel (Date) o de un texto dd-mm-aaaa / dd/mm/aaaa.
function provFecha(v) {
  if (v instanceof Date && !isNaN(v)) {
    const comoUtc = v.getTime() - v.getTimezoneOffset() * 60000; // lo que se ve en la celda
    const dia = new Date(Math.floor((comoUtc + 43200000) / 86400000) * 86400000);
    return `${dia.getUTCFullYear()}-${String(dia.getUTCMonth() + 1).padStart(2, "0")}-${String(dia.getUTCDate()).padStart(2, "0")}`;
  }
  const m = String(v ?? "").trim().match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (!m) return null;
  const d = Number(m[1]), mes = Number(m[2]);
  if (mes < 1 || mes > 12 || d < 1 || d > 31) return null;
  return `${m[3]}-${String(mes).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const provSugerirCuenta = (concepto, proveedor) => {
  const t = normTx(`${concepto} ${proveedor}`);
  if (/gasoleo|gasoil|combustible|diesel/.test(t)) return "62800002";
  if (/extintor|prevencion|seguridad/.test(t)) return "62900005";
  if (/vinilo|rotul|senal|publicidad|cartel/.test(t)) return "62700000";
  if (/fito|herbicid|fungicid|semilla|abono|devolucion fac/.test(t)) return "62900010";
  return "62900011";
};

// filas: matriz (hoja leída con header:1). Devuelve { filas:[...], hoja:{anio}, error? }
export function provParsear(filas, hoyIso = new Date().toISOString().slice(0, 10)) {
  const idxCab = filas.findIndex((r) => r.some((c) => provNorm(c) === "fecha") && r.some((c) => provNorm(c) === "proveedor"));
  if (idxCab < 0) return { error: "No encuentro la cabecera (FECHA, PROVEEDOR, IMPORTE…). ¿Es el Excel de control de proveedores?" };
  const cab = filas[idxCab].map(provNorm);
  const col = (...nombres) => cab.findIndex((h) => nombres.some((n) => h === n || h.startsWith(n)));
  const c = {
    fecha: col("fecha"), prov: col("proveedor"), conc: col("concepto"), imp: col("importe"),
    sub: col("subfamilia"), fam: col("familia"), cta: col("n cuenta", "numero cuenta", "cuenta"), fac: col("n factura", "numero factura", "factura"),
  };
  if (c.fecha < 0 || c.prov < 0 || c.imp < 0) return { error: "Faltan columnas obligatorias (FECHA, PROVEEDOR, IMPORTE)." };
  const items = [], omitidas = [];
  filas.slice(idxCab + 1).forEach((r, i) => {
    const fecha = provFecha(r[c.fecha]);
    const importe = provImporte(r[c.imp]);
    const proveedor = provLimpio(r[c.prov]);
    if (!fecha || importe === null || !proveedor) {
      if (proveedor && (fecha || importe) && !/^total/i.test(proveedor)) omitidas.push({ fila: idxCab + 2 + i, proveedor, falta: fecha ? "importe" : "fecha" });
      return;
    }
    const ctaCruda = c.cta >= 0 ? provLimpio(r[c.cta]) : "";
    const cuenta = /^\d{8}$/.test(ctaCruda) ? ctaCruda : "";
    items.push({
      fila: idxCab + 2 + i, fecha, anio: Number(fecha.slice(0, 4)), proveedor,
      concepto: c.conc >= 0 ? provLimpio(r[c.conc]) : "", importe: Math.round(importe * 100) / 100,
      familia: c.fam >= 0 ? provLimpio(r[c.fam]) : "", subfamilia: c.sub >= 0 ? provLimpio(r[c.sub]) : "",
      cuenta, factura: c.fac >= 0 ? provLimpio(r[c.fac]) : "",
    });
  });
  if (!items.length) return { error: "No he encontrado facturas con fecha e importe válidos." };
  // Año de la hoja = el año más frecuente
  const cont = {};
  items.forEach((x) => { cont[x.anio] = (cont[x.anio] || 0) + 1; });
  const anioHoja = Number(Object.entries(cont).sort((a, b) => b[1] - a[1])[0][0]);
  // Cuenta -> familia/subfamilia más habitual (para clasificar las filas sin cuenta cuando se les asigne una)
  const mapaCuenta = {};
  items.forEach((x) => {
    if (!x.cuenta || !x.familia || x.familia === "#N/A") return;
    const k = x.cuenta; const m = (mapaCuenta[k] = mapaCuenta[k] || {});
    const fk = `${provNorm(x.familia)}|${provLimpio(x.subfamilia)}`; m[fk] = (m[fk] || 0) + 1;
  });
  const famDeCuenta = (cta) => {
    const m = mapaCuenta[cta]; if (!m) return null;
    const [fk] = Object.entries(m).sort((a, b) => b[1] - a[1])[0];
    const [f, s] = fk.split("|"); return { familia: f.toUpperCase(), subfamilia: s };
  };
  // Duplicados y su identificador estable
  const vistos = {}, vistosCompleto = {};
  items.forEach((x) => {
    const clave = `${x.fecha}|${provNorm(x.proveedor)}|${provNorm(x.factura)}|${x.importe.toFixed(2)}`;
    vistos[clave] = (vistos[clave] || 0) + 1;
    x.duplicadoDe = vistos[clave] > 1 ? vistos[clave] : 0; // 0 = primera aparición
    const completa = `${clave}|${provNorm(x.concepto)}`;
    vistosCompleto[completa] = (vistosCompleto[completa] || 0) + 1;
    x.id = "prov-" + provHash(`${completa}|${vistosCompleto[completa]}`);
    x.fueraAnio = x.anio !== anioHoja;
    // Fecha posterior a hoy: casi siempre es día y mes cambiados (01-12-2026 en vez de 12-01-2026). Se propone la corregida.
    if (x.fecha > hoyIso) {
      x.fechaOriginal = x.fecha;
      const [yy, mm, dd] = x.fecha.split("-");
      const cambiada = `${yy}-${dd}-${mm}`;
      if (Number(dd) <= 12 && cambiada <= hoyIso) { x.fecha = cambiada; x.fechaSugerida = true; }
      x.fechaFutura = true;
    }
    x.sinCuentaOriginal = !x.cuenta;
    x.sello = `${x.cuenta}|${provNorm(x.familia)}|${provNorm(x.subfamilia)}`; // clasificación tal como está en el Excel
    if (!x.cuenta) { x.cuenta = provSugerirCuenta(x.concepto, x.proveedor); x.cuentaSugerida = true; }
    const fd = famDeCuenta(x.cuenta);
    if (!x.familia || x.familia === "#N/A") { if (fd) { x.familia = fd.familia; x.subfamilia = fd.subfamilia; } else x.familia = ""; }
    x.incluir = !x.duplicadoDe && !x.fueraAnio;
  });
  return { filas: items, omitidas, anioHoja, mapaCuenta: Object.fromEntries(Object.keys(mapaCuenta).map((k) => [k, famDeCuenta(k)])) };
}

export function provATransaccion(x, mapaCuenta) {
  // si el usuario cambió la cuenta de una fila sin cuenta, se reclasifica según esa cuenta
  let familia = x.familia, sub = x.subfamilia;
  if (x.sinCuentaOriginal && mapaCuenta[x.cuenta]) { familia = mapaCuenta[x.cuenta].familia; sub = mapaCuenta[x.cuenta].subfamilia; }
  const famKey = provLimpio(familia).toUpperCase();
  return {
    type: "expense",
    category: PROV_FAMILIAS[famKey] || provTitulo(familia) || "Sin clasificar",
    subcategory: provTitulo(sub),
    description: x.concepto,
    proveedor: x.proveedor,
    amount: x.importe.toFixed(2),
    date: new Date(x.fecha).toISOString(),
    activity: "",
    iva_type: "",
    base_amount: null,
    iva_amount: null,
    irpf_deductible: "no",
    origen: "proveedores",
    cuenta: x.cuenta,
    num_factura: x.factura || "",
    excel: x.sello,
  };
}

// Hojas que se leen: la del año en curso y, hasta marzo, también la del anterior. Si no hay ninguna, la más reciente.
export function provLeerHojas(hojas, hoyIso) {
  const leidas = hojas.map(({ nombre, filas }) => ({ nombre, ...provParsear(filas, hoyIso) }));
  const buenas = leidas.filter((h, i) => !h.error && leidas.findIndex((o) => !o.error && o.anioHoja === h.anioHoja) === i);
  if (!buenas.length) return { error: leidas.find((h) => h.error)?.error || "El Excel está vacío." };
  const anio = Number(hoyIso.slice(0, 4)), mes = Number(hoyIso.slice(5, 7));
  let elegidas = buenas.filter((h) => h.anioHoja === anio || (mes <= 3 && h.anioHoja === anio - 1));
  if (!elegidas.length) elegidas = [buenas.reduce((a, b) => (b.anioHoja > a.anioHoja ? b : a))];
  const ids = new Set();
  return {
    filas: elegidas.flatMap((h) => h.filas).filter((x) => !ids.has(x.id) && ids.add(x.id)),
    omitidas: elegidas.flatMap((h) => h.omitidas.map((o) => ({ ...o, hoja: h.nombre }))),
    anios: elegidas.map((h) => h.anioHoja), hojas: elegidas.map((h) => h.nombre),
    mapaCuenta: Object.assign({}, ...elegidas.map((h) => h.mapaCuenta)),
  };
}

// Fila del Excel a la que corresponde un gasto: su propio id o, si la fila se corrigió después, el nuevo.
export const provClave = (t) => t.excel_id || t.id;
const diaDe = (t) => { const d = t.date?.toDate ? t.date.toDate() : new Date(t.date); return isNaN(d) ? "" : d.toISOString().slice(0, 10); };
const centimos = (n) => Math.round(Number(n || 0) * 100);

// Compara las filas del Excel con los gastos guardados que vienen de él (origen "proveedores").
//  - iguales:      ya están.
//  - corregidas:   es una factura ya guardada con algún dato cambiado en el Excel → se actualiza, no se añade otra.
//  - posibles:     podría ser una corrección, pero no es seguro → hay que preguntar.
//  - nuevas:       no estaban.
//  - desaparecidas: gastos guardados cuya fila ya no está en el Excel.
export function provConciliar(filas, gastos, anios) {
  const porClave = new Map(gastos.map((t) => [provClave(t), t]));
  const enExcel = new Set(filas.map((x) => x.id));
  const iguales = [], corregidas = [], posibles = [], nuevas = [];
  let sueltas = [];
  filas.forEach((x) => (porClave.has(x.id) ? iguales.push({ fila: x, gasto: porClave.get(x.id) }) : sueltas.push(x)));
  let libres = gastos.filter((t) => !enExcel.has(provClave(t)) && anios.includes(Number(diaDe(t).slice(0, 4))));

  const unir = (claveFila, claveGasto) => {
    const agrupar = (lista, f) => lista.reduce((m, x) => { const k = f(x); return k ? m.set(k, [...(m.get(k) || []), x]) : m; }, new Map());
    const g = agrupar(libres, claveGasto);
    agrupar(sueltas, claveFila).forEach((fs, k) => {
      const gs = g.get(k);
      if (fs.length !== 1 || !gs || gs.length !== 1) return; // solo si no hay ninguna duda de cuál es
      const [fila] = fs, [gasto] = gs;
      // Si el importe se cambió a mano en Finanzas (p. ej. al repartirla), no se pisa sin preguntar.
      if (gasto.editado_en && centimos(gasto.amount) !== centimos(fila.importe)) return;
      corregidas.push({ fila, gasto });
      sueltas = sueltas.filter((x) => x !== fila);
      libres = libres.filter((t) => t !== gasto);
    });
  };
  const nFac = (s) => { const n = provNorm(s); return /\d/.test(n) ? n : ""; };
  const kFac = (prov, fac) => nFac(fac) && `${provNorm(prov)}|${nFac(fac)}`;
  unir((x) => x.id, (t) => t.id); // se ha vuelto a dejar como estaba
  unir((x) => kFac(x.proveedor, x.factura) && `${kFac(x.proveedor, x.factura)}|${centimos(x.importe)}`, (t) => kFac(t.proveedor, t.num_factura) && `${kFac(t.proveedor, t.num_factura)}|${centimos(t.amount)}`);
  unir((x) => `${provNorm(x.proveedor)}|${x.fecha}|${centimos(x.importe)}`, (t) => {
    return `${provNorm(t.proveedor)}|${diaDe(t)}|${centimos(t.amount)}`;
  });
  unir((x) => kFac(x.proveedor, x.factura), (t) => kFac(t.proveedor, t.num_factura));

  sueltas.forEach((x) => {
    const parecidas = libres.filter((t) => {
      const mismoProv = provNorm(t.proveedor) === provNorm(x.proveedor), mismoImp = centimos(t.amount) === centimos(x.importe);
      const mismaFac = nFac(x.factura) && nFac(x.factura) === nFac(t.num_factura);
      return (mismoProv && (mismoImp || mismaFac || diaDe(t) === x.fecha)) || (mismoImp && (mismaFac || diaDe(t) === x.fecha));
    });
    if (parecidas.length) posibles.push({ fila: x, gastos: parecidas.slice(0, 5) });
    else nuevas.push(x);
  });
  return { iguales, corregidas, posibles, nuevas, desaparecidas: libres };
}

// Lo que se cambia en un gasto cuando su fila del Excel se corrige. Lo demás (destino, archivo, pago…) se conserva.
export function provCorreccion(fila, gasto, mapaCuenta) {
  const t = provATransaccion(fila, mapaCuenta);
  const r = { proveedor: t.proveedor, description: t.description, amount: t.amount, date: t.date, num_factura: t.num_factura, excel: t.excel, excel_id: fila.id };
  if (centimos(gasto.amount) !== centimos(t.amount)) { r.base_amount = null; r.iva_amount = null; }
  if (gasto.excel !== undefined && gasto.excel !== t.excel && !fila.sinCuentaOriginal) Object.assign(r, { cuenta: t.cuenta, category: t.category, subcategory: t.subcategory });
  return r;
}
