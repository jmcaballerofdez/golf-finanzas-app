// Recibos de ingresos del club (torneos, patrocinios, alquileres…): cómo se lee el Excel del recibo y cómo se guarda como ingreso.
// Solo reglas, sin pantalla ni Firebase. La pantalla está en RecibosIngresos.jsx.

const sinTildes = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const limpio = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Tipo de ingreso → cuenta del PyG. Los patrocinios y colaboraciones van a la 740, como en la contabilidad del club.
export const RECIBO_TIPOS = [
  ["Torneos", "74000000"],
  ["Patrocinios", "74000000"],
  ["Alquileres", "70500004"],
  ["Subvenciones", "74000000"],
  ["Otros ingresos", "74000000"],
];
export const reciboCuenta = (tipo) => (RECIBO_TIPOS.find(([t]) => t === tipo) || RECIBO_TIPOS[4])[1];

export function reciboTipo(concepto) {
  const t = sinTildes(concepto);
  if (/alquiler|arrendamiento|cesion de/.test(t)) return "Alquileres";
  if (/subvencion/.test(t)) return "Subvenciones";
  if (/publicidad|patrocin|panel|valla|cartel/.test(t)) return "Patrocinios";
  if (/torneo|memorial|open|enterprise|liga|trofeo|trophy|circuito|pro ?am/.test(t)) return "Torneos";
  if (/colabora/.test(t)) return "Patrocinios";
  return "Otros ingresos";
}

// "1.000,00" · "3.060" · "2,000,00" (errata habitual) · "1800" → número. Los dos últimos dígitos tras el último separador son céntimos.
export function reciboNumero(txt) {
  const s = String(txt ?? "").replace(/[^\d.,]/g, "").replace(/^[.,]+|[.,]+$/g, "");
  if (!/\d/.test(s)) return null;
  const m = s.match(/^(.*)[.,](\d{1,2})$/);
  const n = m ? Number(`${m[1].replace(/[.,]/g, "") || 0}.${m[2]}`) : Number(s.replace(/[.,]/g, ""));
  return isFinite(n) ? n : null;
}

const PALABRAS = {
  un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15,
  dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19, veinte: 20, veintiun: 21, veintiuno: 21, veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25,
  veintiseis: 26, veintisiete: 27, veintiocho: 28, veintinueve: 29, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90,
  cien: 100, ciento: 100, doscientos: 200, trescientos: 300, cuatrocientos: 400, quinientos: 500, seiscientos: 600, setecientos: 700, ochocientos: 800, novecientos: 900,
};
// "MIL SEISCIENTOS VEINTE EUROS" → 1620. Devuelve null si no se entiende entero (entonces no se compara).
export function reciboLetras(txt) {
  const [enteros] = sinTildes(txt).replace(/[^a-z\s]/g, " ").split(/\beuros?\b/);
  const ps = enteros.split(/\s+/).filter((p) => p && p !== "y" && p !== "de");
  if (!ps.length) return null;
  let total = 0, parte = 0;
  for (const p of ps) {
    if (p === "mil") { total += (parte || 1) * 1000; parte = 0; }
    else if (PALABRAS[p]) parte += PALABRAS[p];
    else return null;
  }
  return total + parte;
}

const fechaIso = (d, m, a) => {
  const [dd, mm, aa] = [d, m, a].map((x) => Number(String(x ?? "").trim()));
  const f = new Date(Date.UTC(aa, mm - 1, dd));
  return aa > 2000 && f.getUTCMonth() === mm - 1 && f.getUTCDate() === dd ? f.toISOString().slice(0, 10) : "";
};

// Fecha de la plantilla del club: los valores que hay justo debajo de DIA, MES y AÑO.
export function reciboFecha(filas) {
  const debajo = (re) => {
    for (let f = 0; f < (filas || []).length; f++) {
      const c = (filas[f] || []).findIndex((v) => re.test(sinTildes(limpio(v))));
      if (c >= 0) return limpio((filas[f + 1] || [])[c]);
    }
    return "";
  };
  return fechaIso(debajo(/^dia$/), debajo(/^mes$/), debajo(/^ano$/));
}

// filas: matriz de la hoja (header:1). Devuelve los datos del recibo, o null si la hoja no parece un recibo.
export function reciboParsear(filas) {
  const celdas = [];
  (filas || []).forEach((fila, f) => (fila || []).forEach((v, c) => { if (limpio(v)) celdas.push({ f, c, t: limpio(v) }); }));
  const busca = (re) => celdas.map((x) => x.t.match(re)).find(Boolean);
  const cantidad = busca(/recib\w+ la cantidad de\s*([\d.,]+)\s*(?:€|euros?)?\s*(?:\((.*)\))?/i);
  const pagador = busca(/(?:he|hemos) recibido de\s+(.+)/i);
  if (!cantidad && !pagador) return null;

  const num = busca(/n\s*[°ºo.]*\s*(\d+)\s*\/\s*(\d{4})/i);
  const fecha = reciboFecha(filas);
  const esFactura = celdas.some((x) => /^factura\b/i.test(x.t)); // misma plantilla, pero titulada FACTURA
  const quien = pagador ? limpio(pagador[1].replace(/[,\s]*\b(?:con\s+)?(?:C\.?\s?I\.?\s?F\.?|N\.?\s?I\.?\s?F\.?|D\.?N\.?I\.?)\s*:?\s*[A-Z]?-?\d{6,}.*$/i, "")).replace(/[,\s]+$/, "") : "";
  const con = busca(/en concepto de\s+(.+)/i);
  const concepto = con
    ? limpio(con[1].replace(/^colaboraci[oó]n con golf ciudad real,?\s*(?:c\.?\s?d\.?)?[\s/.,-]*/i, "")).replace(/^[/\s]+/, "") || limpio(con[1])
    : "";
  const importe = cantidad ? reciboNumero(cantidad[1]) : null;
  const letras = cantidad?.[2] ? reciboLetras(cantidad[2]) : null;
  const inv = concepto.match(/(\d+)\s+invitad\w*\s*\(\s*([\d.,]+)/i);
  const efectivo = celdas.some((x) => /^efectivo\s*:?\s*\S/i.test(x.t) && !/^efectivo\s*:?\s*$/i.test(x.t));
  const banco = celdas.some((x) => /^c\/banco\s*:?\s*[A-Z]{2}\d/i.test(x.t));

  return {
    clase: esFactura ? "factura" : "recibo",
    numero: num ? (esFactura ? `${num[1]}/${num[2]}` : Number(num[1])) : null,
    anio: num ? Number(num[2]) : fecha ? Number(fecha.slice(0, 4)) : null,
    fecha, pagador: quien, concepto, importe,
    noCuadra: letras != null && importe != null && Math.abs(letras - importe) >= 1 ? letras : null, // importe en letra distinto del importe en cifra
    tipo: reciboTipo(con ? con[1] : ""),
    formaCobro: efectivo ? "Efectivo" : banco ? "Transferencia" : "",
    invitados: inv ? { n: Number(inv[1]), importe: reciboNumero(inv[2]) } : null,
  };
}

export const reciboId = (r) => `recibo-${r.anio}-${r.numero}`;
export const reciboCuentaComoIngreso = (r) => r2(Number(r.importe || 0) - Number(r.yaEnVentas || 0));

// ¿Los green fees de invitados del recibo ya están en las ventas del TPV? (el club los cobra al patrocinador, pero a veces se registran jugador a jugador)
// lineas: ventas del mes. Devuelve el importe ya registrado que coincide con el del recibo, o 0.
export function reciboInvitadosEnVentas(r, lineas) {
  if (!r.invitados?.importe || !r.fecha) return 0;
  const dia = (s) => Date.parse(`${s}T00:00:00Z`) / 86400000;
  const grupos = {};
  let total = 0;
  (lineas || []).forEach((l) => {
    const p = sinTildes(l.p);
    if (!/torneo/.test(p) || !/invitad/.test(p)) return;
    if (!l.m && Math.abs(dia(l.d) - dia(r.fecha)) > 7) return; // las líneas mensuales (m) no tienen día
    const torneo = limpio(p.split(/invitad[oa]s?/)[1]);
    grupos[torneo] = (grupos[torneo] || 0) + Number(l.t || 0);
    total += Number(l.t || 0);
  });
  return [...Object.values(grupos), total].some((v) => Math.abs(v - r.invitados.importe) < 0.01) ? r.invitados.importe : 0;
}

// Origen de los ingresos subidos con archivo: llevan cuenta contable y cuentan en el PyG de 2026.
export const ORIGENES_INGRESO = ["recibos", "facturas_ingreso"];
const palabras = (s) => sinTildes(s).replace(/[^a-z0-9]+/g, " ").split(" ").filter((p) => p.length > 2);
export const mismoPagador = (a, b) => { const y = new Set(palabras(b)); return palabras(a).slice(0, 2).some((p) => y.has(p)); };

// Ingresos del club que podrían ser el mismo cobro: mismo importe y menos de 60 días de diferencia.
// Entre recibos y facturas subidos se exige además el mismo pagador (muchos patrocinios tienen importes iguales).
export function reciboParecidas(r, transacciones, aFecha) {
  if (!r.importe || !r.fecha) return [];
  const f = Date.parse(`${r.fecha}T12:00:00Z`);
  const propio = r.clase === "factura" ? "facturas_ingreso" : "recibos";
  return (transacciones || []).filter((t) => t.type === "income" && t.origen !== propio && !String(t.id).startsWith("academia-")
    && (!ORIGENES_INGRESO.includes(t.origen) || mismoPagador(r.pagador, t.proveedor))
    && [r.importe, reciboCuentaComoIngreso(r)].some((v) => [t.amount, t.importe_recibo, t.importe_factura].some((x) => x != null && Math.abs(Number(x) - v) < 0.01))
    && Math.abs(aFecha(t.date).getTime() - f) < 60 * 86400000);
}

export function reciboATransaccion(r) {
  const ya = r2(r.yaEnVentas);
  return {
    type: "income", category: r.tipo, subcategory: "", proveedor: limpio(r.pagador),
    description: `Recibo ${r.numero}/${r.anio}${limpio(r.concepto) ? ` · ${limpio(r.concepto)}` : ""}${ya > 0 ? ` · total ${ya + reciboCuentaComoIngreso(r)} €, de los que ${ya} € ya están en las ventas` : ""}`,
    amount: reciboCuentaComoIngreso(r).toFixed(2), date: `${r.fecha}T12:00:00.000Z`,
    activity: "", iva_type: "", base_amount: null, iva_amount: null, irpf_deductible: "no", metodo_pago: "",
    entidad: "club", negocio: null, origen: "recibos", cuenta: reciboCuenta(r.tipo),
    num_recibo: `${r.numero}/${r.anio}`, importe_recibo: r2(r.importe).toFixed(2), ya_en_ventas: ya.toFixed(2), forma_cobro: r.formaCobro || "",
  };
}
