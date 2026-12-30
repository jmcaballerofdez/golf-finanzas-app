// Facturas de ingresos que emite el club (torneos, patrocinios, alquileres…): sacar los datos del texto de la factura y guardarla como ingreso.
// Solo reglas, sin pantalla ni Firebase. Los recibos están en recibos.js y la pantalla, en RecibosIngresos.jsx.
import { reciboNumero, reciboTipo, reciboCuenta, reciboCuentaComoIngreso } from "./recibos.js";

const CIF_CLUB = "G13573613";
const sinTildes = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const limpio = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const RE_ID = /\b(?:[A-HJNP-SUVW][-\s.]?\d{7}[-\s]?[0-9A-J]|\d{8}[-\s]?[A-Z]|[XYZ][-\s]?\d{7}[-\s]?[A-Z])\b/gi; // CIF, NIF o NIE
const idsDe = (t) => [...String(t).matchAll(RE_ID)].map((m) => m[0].replace(/[-\s.]/g, "").toUpperCase());
const esClub = (t) => idsDe(t).includes(CIF_CLUB) || /golf ciudad real/.test(sinTildes(t));
const esFecha = (t) => /^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(t);
const NUM = "([A-Z]{0,8}[-/ ]?\\d[\\w/.-]*)";
const vale = (t) => (t && !esFecha(t) && !idsDe(t).length ? t.replace(/[.,-]+$/, "") : "");

function numeroDe(lineas, nombre) {
  const res = [
    new RegExp(`(?:\\bn\\s*[º°.o]+|\\bn[uú]m(?:ero)?\\.?)\\s*(?:de\\s+)?(?:la\\s+)?(?:factura|fra)\\.?\\s*[:.]?\\s*${NUM}`, "i"),
    new RegExp(`\\b(?:factura|fra)\\.?\\s*(?:rectificativa\\s*)?(?:n\\s*[º°.o]+|n[uú]m(?:ero)?\\.?|:)\\s*[:.]?\\s*${NUM}`, "i"),
    new RegExp(`\\b(?:factura)\\s+([A-Z]{0,8}[-/]?\\d+[-/]\\d+)`, "i"),
  ];
  for (const re of res) for (const l of lineas) { const v = vale(l.join(" ").match(re)?.[1]); if (v) return v; }
  // Tabla: "Nº factura | Fecha" y los valores debajo
  for (let i = 0; i < lineas.length - 1; i++) {
    const c = lineas[i].findIndex((x) => /^(n\s*[º°.o]*|num(ero)?\.?)\s*(de\s+)?(factura|fra)?\.?:?$/.test(sinTildes(x)));
    const v = c >= 0 ? vale(limpio(lineas[i + 1][c])) : "";
    if (/\d/.test(v)) return v;
  }
  for (const l of lineas) { const v = vale(l.join(" ").match(/\bn\s*[º°]\s*[:.]?\s*([A-Z]{0,8}-?\d+\s*\/\s*\d{2,4})\b/i)?.[1]); if (v) return v.replace(/\s/g, ""); }
  return vale(String(nombre || "").replace(/_/g, " ").match(/(?:factura|fra)\s*(?:n\s*[º°.o ]*)?\s*([A-Z]{0,8}-?\d[\w-]*)/i)?.[1]);
}

const quitaEtiqueta = (t) => limpio(t)
  .replace(/^(datos del cliente|cliente|facturar a|facturado a|destinatario|raz[oó]n social|nombre(?: o raz[oó]n social)?|sr\.?\/?es\.?|a la atenci[oó]n de)\s*[:.]?\s*/i, "")
  .replace(/[,\s]*\b(?:con\s+)?(?:C\.?I\.?F\.?|N\.?I\.?F\.?|D\.?N\.?I\.?)\b.*$/i, "").replace(RE_ID, "").replace(/[,;:\s-]+$/, "").trim();
const pareceNombre = (t) => /[a-záéíóúñ]{3}/i.test(t) && !esClub(t) && !esFecha(t)
  && !/^(c\/|c\.\s|calle|avda|avenida|ctra|carretera|plaza|paseo|pol[ií]gono|tel|email|fecha|factura|total|base|iva|n[º°]|direcci|domicilio|poblaci|ciudad|c\.?p\.?|\d{5})/i.test(t);

function clienteDe(lineas) {
  for (let i = 0; i < lineas.length; i++) {
    const c = lineas[i].findIndex((x) => /^(datos del cliente|cliente|facturar a|facturado a|destinatario)\b/.test(sinTildes(x)));
    if (c < 0) continue;
    const misma = [quitaEtiqueta(lineas[i][c]), quitaEtiqueta(lineas[i][c + 1])].find((t) => t && pareceNombre(t));
    if (misma) return misma;
    for (const l of lineas.slice(i + 1, i + 4)) {
      const t = [l[c], ...l].map(quitaEtiqueta).find((x) => x && pareceNombre(x));
      if (t) return t;
    }
  }
  // Sin etiqueta: el nombre que acompaña al CIF/NIF que no es el del club
  for (let i = 0; i < lineas.length; i++) {
    const c = lineas[i].findIndex((x) => idsDe(x).some((id) => id !== CIF_CLUB));
    if (c < 0) continue;
    for (let j = i; j >= Math.max(0, i - 4); j--) {
      const t = [lineas[j][c], ...lineas[j]].map(quitaEtiqueta).find((x) => x && pareceNombre(x));
      if (t && /\b(s\.?\s?l|s\.?\s?a|s\.?\s?c|c\.?\s?b|asociaci|ayuntamiento|diputaci|fundaci|club|federaci)/i.test(t)) return t;
      if (t && j === i) return t;
    }
  }
  return "";
}

function conceptoDe(lineas) {
  for (let i = 0; i < lineas.length; i++) {
    const c = lineas[i].findIndex((x) => /^(concepto|descripcion|detalle)\b/.test(sinTildes(x)));
    if (c < 0) continue;
    const misma = limpio(lineas[i][c].replace(/^(concepto|descripci[oó]n|detalle)\s*:?/i, ""));
    if (misma.length > 3) return misma;
    for (const l of lineas.slice(i + 1, i + 4)) {
      const t = [l[c], ...l].map(limpio).find((x) => /[a-záéíóúñ]{3}/i.test(x) && !/^(total|base|iva|importe)/i.test(x));
      if (t) return t;
    }
  }
  return "";
}

// texto: renglones separados por \n y columnas separadas por dos espacios (así los da el lector de PDF).
export const lineasDeTexto = (texto) => String(texto || "").split("\n").map((l) => l.split(/\s{2,}|\t/).map(limpio).filter(Boolean)).filter((l) => l.length);

// leido: importe, fecha, base e IVA que ha sacado el lector. Devuelve los datos de la factura para revisarlos.
export function facturaDatos({ texto, nombre, leido }) {
  const lineas = lineasDeTexto(texto);
  const ids = idsDe(texto || "");
  const concepto = conceptoDe(lineas) || limpio(leido?.descripcion);
  const proveedorIA = limpio(leido?.proveedor);
  // Si el lector no da la fecha: "2026-02-20" o "20/02/2026" escritos en la factura
  const iso = String(texto || "").match(/\b(20\d{2})-(\d{2})-(\d{2})\b/)?.[0] || "";
  const inv = String(texto || "").match(/(\d+)\s+invitad\w*\s*\(\s*([\d.,]+)/i);
  return {
    clase: "factura",
    numero: numeroDe(lineas, nombre),
    fecha: /^\d{4}-\d{2}-\d{2}$/.test(leido?.fecha || "") ? leido.fecha : iso,
    pagador: clienteDe(lineas) || (proveedorIA && !esClub(proveedorIA) && !texto ? proveedorIA : ""),
    concepto: concepto.slice(0, 160),
    importe: leido?.importe ?? null,
    base: leido?.base ?? null,
    ivaPct: leido?.ivaPct ?? null,
    tipo: reciboTipo(`${concepto} ${nombre || ""}`),
    formaCobro: "", noCuadra: null,
    invitados: inv ? { n: Number(inv[1]), importe: reciboNumero(inv[2]) } : null,
    // El primer CIF/NIF suele ser el de quien emite. Si no es el del club, puede ser un gasto o una factura propia de José.
    otroEmisor: ids.length > 0 && ids[0] !== CIF_CLUB,
    puedeEstarEnVentas: /green ?fee|buggy|buggies|carro|cuota|bolas|escuela infantil/.test(sinTildes(texto)),
  };
}

export const facturaId = (r) => `factura-ingreso-${String(r.fecha).slice(0, 4)}-${sinTildes(r.numero).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;

export function facturaATransaccion(r) {
  const ya = r2(r.yaEnVentas), base = r.base == null ? null : r2(r.base), total = r2(r.importe);
  return {
    type: "income", category: r.tipo, subcategory: "", proveedor: limpio(r.pagador),
    description: `Factura ${limpio(r.numero)}${limpio(r.concepto) ? ` · ${limpio(r.concepto)}` : ""}${ya > 0 ? ` · total ${total} €, de los que ${ya} € ya están en las ventas` : ""}`,
    amount: reciboCuentaComoIngreso(r).toFixed(2), date: `${r.fecha}T12:00:00.000Z`,
    activity: "", iva_type: r.ivaPct == null ? "" : String(r.ivaPct),
    // Con una parte ya en ventas, la base se reparte en proporción para que cuadre con el importe guardado.
    base_amount: base == null || !total ? null : r2((base * reciboCuentaComoIngreso(r)) / total).toFixed(2),
    iva_amount: base == null || !total ? null : r2(((total - base) * reciboCuentaComoIngreso(r)) / total).toFixed(2),
    irpf_deductible: "no", metodo_pago: "",
    entidad: "club", negocio: null, origen: "facturas_ingreso", cuenta: reciboCuenta(r.tipo),
    num_factura: limpio(r.numero), importe_factura: total.toFixed(2), ya_en_ventas: ya.toFixed(2), forma_cobro: "",
  };
}
