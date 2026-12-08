import React, { useEffect, useMemo, useState } from "react";
import {
  collection,
  doc,
  onSnapshot,
  addDoc,
  updateDoc,
  deleteDoc,
  setDoc,
  runTransaction,
  serverTimestamp,
} from "firebase/firestore";

/* ============================== FACTURAS (solo superadmin) ==============================
   Emisor: José (mismo titular y NIF) con dos series:
   - CGB  · Caballero Golf Business.
   - LCDML · Piso de Burgos («La Casa de mi Lola»): contador clubes/{club}/finanzas_config/contador-LCDML-{año},
     formato LCDML0001-26; IVA 0 % exento (art. 20.Uno.23º), sin retención. Nombre comercial en finanzas_config/series.
   - Datos fiscales compartidos con Proshop (clubes/{club}/proshop_config/fiscal).
   - Numeración propia, serie CGB: clubes/{club}/finanzas_config/contador-CGB-{año} (campo "ultimo").
     Formato CGB0013-26. El número solo se asigna al emitir.
   - Facturas en clubes/{club}/finanzas_facturas.
   - Las líneas llevan precio SIN IVA (base).
   - Una factura emitida no se borra: solo se anula (conserva su número). */

const C = {
  verde: "#0C2A1C",
  ink: "#16241C",
  soft: "#5C6C62",
  border: "#E6ECE8",
  bg: "#F8FAF9",
  danger: "#B3462C",
  dangerBg: "#F5E4DE",
  ok: "#2F7D4F",
  okBg: "#E4F1E8",
  accent: "#C6A253",
};

const FORMAS_PAGO = ["Efectivo", "Bizum", "Transferencia", "Tarjeta"];
const TIPOS_IVA = [21, 10, 4, 0];
const LUGAR_DEFECTO = "Golf Ciudad Real · Ctra. N-401, Km 182 (Finca Valcansado) · 13005 Ciudad Real";
const RETENCION_DEFECTO = 15;
const FISCAL_DEFECTO = {
  nombreComercial: "Caballero Golf Business",
  titular: "José Manuel Caballero Fernández",
  nif: "",
  direccion: "",
  cp: "",
  ciudad: "",
  telefono: "692 18 17 48",
  email: "",
  iban: "",
};
const numeroSerie = (serie, ultimo, anio) => `${serie}${String(ultimo).padStart(4, "0")}-${String(anio).slice(-2)}`;
const SERIES = [
  ["CGB", "Caballero Golf Business (CGB)"],
  ["LCDML", "Piso de Burgos (LCDML)"],
];
const SERIE_IDS = SERIES.map(([k]) => k);
const NOMBRE_LCDML_DEFECTO = "La Casa de mi Lola";
const MENCION_EXENTA = "Operación exenta de IVA (art. 20.Uno.23º Ley 37/1992)";
const serieDe = (f) => (SERIE_IDS.includes(f?.serie) ? f.serie : "CGB");
// Datos del emisor según la serie: LCDML cambia solo el nombre comercial.
const fiscalDeSerie = (fiscal, serie, seriesCfg) =>
  serie === "LCDML" ? { ...fiscal, nombreComercial: String(seriesCfg?.nombreComercialLCDML || "").trim() || NOMBRE_LCDML_DEFECTO } : fiscal;
const pct = (n) => String(n).replace(".", ",");

const r2 = (n) => Math.round((Number(n) || 0) * 100 + Number.EPSILON) / 100;
const eur = (n) => new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(Number(n || 0));
const hoyISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const fFecha = (iso) => {
  if (!iso) return "";
  const [y, m, d] = String(iso).slice(0, 10).split("-");
  return d && m && y ? `${d}/${m}/${y}` : String(iso);
};
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const lineaVacia = () => ({ concepto: "", detalle: "", cantidad: 1, precio: "", iva: 21 });
// Precio base de una línea. Compatibilidad: borradores antiguos guardaban el precio con IVA incluido.
const precioBaseDe = (l) =>
  "precio" in l ? Number(l.precio) || 0 : r2((Number(l.precioConIVA) || 0) / (1 + (Number(l.iva) || 0) / 100));
const clienteVacio = () => ({ nombre: "", nif: "", direccion: "", cp: "", ciudad: "", email: "" });
const anioDe = (f) => String(f.fechaExpedicion || "").slice(0, 4) || (f.creadoEn?.toDate ? String(f.creadoEn.toDate().getFullYear()) : "");

// Cálculos: precio SIN IVA. Base = Σ cantidad×precio; IVA por tipo sobre su base;
// retención = base × %; TOTAL A PAGAR = base + IVA − retención.
export function calcularFactura(lineas = [], retencion = null) {
  const filas = lineas.map((l) => {
    const cant = Number(l.cantidad) || 0;
    const precioBase = precioBaseDe(l);
    const iva = Number(l.iva) || 0;
    return { ...l, cant, iva, precioBase, importeBase: r2(precioBase * cant) };
  });
  const porTipo = {};
  filas.forEach((f) => {
    porTipo[f.iva] = porTipo[f.iva] || { iva: f.iva, base: 0 };
    porTipo[f.iva].base = r2(porTipo[f.iva].base + f.importeBase);
  });
  const desglose = Object.values(porTipo)
    .sort((a, b) => b.iva - a.iva)
    .map((t) => ({ iva: t.iva, base: t.base, cuota: r2((t.base * t.iva) / 100) }));
  const base = r2(desglose.reduce((s, d) => s + d.base, 0));
  const cuota = r2(desglose.reduce((s, d) => s + d.cuota, 0));
  const retPct = retencion?.aplicar ? Number(retencion.porcentaje) || 0 : 0;
  const retImporte = r2((base * retPct) / 100);
  const total = r2(base + cuota - retImporte);
  return { filas, desglose, base, cuota, retPct, retImporte, total };
}

const faltaFiscal = (fiscal) => !String(fiscal?.nif || "").trim() || !String(fiscal?.direccion || "").trim();

/* ------------------------------ Documento (HTML A4) ------------------------------ */
function abrirDocumento(f, fiscal) {
  const w = window.open("", "_blank");
  if (!w) {
    window.alert("El navegador ha bloqueado la ventana. Permite las ventanas emergentes para este sitio.");
    return;
  }
  const { filas, desglose, base, retPct, retImporte, total } = calcularFactura(f.lineas, f.retencion);
  const exenta = serieDe(f) === "LCDML" && desglose.some((d) => d.iva === 0);
  const cli = f.cliente || {};
  const cpCiudad = [fiscal.cp, fiscal.ciudad].filter(Boolean).join(" ");
  const contacto = [fiscal.telefono, fiscal.email].filter(Boolean).join(" · ");
  const lugar = String(f.lugarPrestacion || "").trim();
  const esTransf = f.formaPago === "Transferencia";
  const formaPagoTxt = esTransf ? `Transferencia bancaria${fiscal.iban ? " · IBAN " + fiscal.iban : ""}` : f.formaPago || "";
  const dirCli = [cli.direccion, [cli.cp, cli.ciudad].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const numero = f.numero || "BORRADOR";
  const asunto = `Factura ${numero} · ${fiscal.nombreComercial || "Caballero Golf Business"}`;
  const cuerpo = `Hola${cli.nombre ? " " + cli.nombre : ""}:\n\nTe adjunto la factura ${numero} por importe de ${eur(total)}.\n\nUn saludo,\n${fiscal.titular || ""}\n${fiscal.nombreComercial || ""}${fiscal.telefono ? "\nTel. " + fiscal.telefono : ""}`;
  const mailto = `mailto:${encodeURIComponent(cli.email || "")}?subject=${encodeURIComponent(asunto)}&body=${encodeURIComponent(cuerpo)}`;

  const html = `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>${esc(numero)} · ${esc(cli.nombre || "")}</title>
<style>
  @page { size: A4; margin: 16mm 15mm; }
  * { box-sizing: border-box; }
  body { font-family: Inter, "Helvetica Neue", Arial, sans-serif; color: #16241C; margin: 0; background: #eef1ef; font-size: 12px; }
  .hoja { width: 210mm; min-height: 297mm; margin: 0 auto; background: #fff; padding: 16mm 15mm; display: flex; flex-direction: column; }
  .barra { position: sticky; top: 0; background: #0C2A1C; padding: 10px; text-align: center; z-index: 2; }
  .barra button, .barra a { font: 600 13px Inter, Arial, sans-serif; background: #fff; color: #0C2A1C; border: none; border-radius: 8px; padding: 8px 16px; margin: 0 4px; cursor: pointer; text-decoration: none; display: inline-block; }
  .barra .aviso { color: #d9e3dc; font-size: 11px; margin-top: 6px; }
  .cab { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; }
  .emisor .nom { font-size: 26px; font-weight: 800; color: #0C2A1C; letter-spacing: -0.01em; line-height: 1.1; }
  .emisor .tit { font-weight: 700; margin-top: 6px; font-size: 13px; }
  .emisor div { line-height: 1.5; }
  .fac { text-align: right; }
  .fac .t { font-size: 28px; font-weight: 800; color: #0C2A1C; letter-spacing: 0.08em; }
  .fac table { margin-left: auto; margin-top: 6px; border-collapse: collapse; }
  .fac td { padding: 2px 0 2px 12px; }
  .fac td:first-child { color: #5C6C62; }
  .fac td:last-child { font-weight: 700; }
  .cajas { display: flex; gap: 14px; margin-top: 26px; }
  .caja { flex: 1; border: 1px solid #D5DED8; border-radius: 8px; padding: 10px 12px; line-height: 1.5; }
  .caja .h { font-size: 10px; font-weight: 800; color: #0C2A1C; letter-spacing: 0.12em; margin-bottom: 4px; }
  table.lin { width: 100%; border-collapse: collapse; margin-top: 24px; }
  table.lin th { background: #0C2A1C; color: #fff; font-weight: 700; text-align: left; padding: 8px 10px; font-size: 11px; }
  table.lin td { padding: 8px 10px; border-bottom: 1px solid #E6ECE8; vertical-align: top; }
  table.lin .n { text-align: right; white-space: nowrap; }
  .det { font-size: 10px; color: #5C6C62; margin-top: 2px; }
  .tot { margin-left: auto; margin-top: 16px; width: 320px; border-collapse: collapse; }
  .tot td { padding: 4px 0; }
  .tot .det { display: inline; font-size: 11px; }
  .tot td:last-child { text-align: right; }
  .tot .gran td { border-top: 2px solid #0C2A1C; padding-top: 8px; font-size: 18px; font-weight: 800; color: #0C2A1C; }
  .exenta { margin-top: 10px; text-align: right; font-size: 11px; font-weight: 600; }
  .pago { margin-top: 24px; line-height: 1.6; }
  .sust { margin-top: 10px; font-style: italic; }
  .anulada { margin-top: 14px; color: #B3462C; font-weight: 800; font-size: 16px; border: 2px solid #B3462C; display: inline-block; padding: 4px 12px; border-radius: 6px; }
  .pie { margin-top: auto; padding-top: 18px; border-top: 1px solid #D5DED8; font-size: 10px; color: #5C6C62; text-align: center; }
  @media print { body { background: #fff; } .barra { display: none; } .hoja { width: auto; min-height: 263mm; padding: 0; margin: 0; } }
</style></head><body>
<div class="barra">
  <button onclick="window.print()">Descargar PDF</button>
  <button onclick="window.print()">Imprimir</button>
  <a href="${esc(mailto)}">Enviar por email</a>
  <div class="aviso">Para enviar: primero «Descargar PDF» (elige «Guardar como PDF»), y luego adjúntalo en el email.</div>
</div>
<div class="hoja">
  <div class="cab">
    <div class="emisor">
      <div class="nom">${esc(fiscal.nombreComercial || "Caballero Golf Business")}</div>
      ${fiscal.titular ? `<div class="tit">${esc(fiscal.titular)}</div>` : ""}
      ${fiscal.nif ? `<div>NIF: ${esc(fiscal.nif)}</div>` : ""}
      ${fiscal.direccion ? `<div>${esc(fiscal.direccion)}</div>` : ""}
      ${cpCiudad ? `<div>${esc(cpCiudad)}</div>` : ""}
      ${contacto ? `<div>${esc(contacto)}</div>` : ""}
    </div>
    <div class="fac">
      <div class="t">FACTURA</div>
      <table>
        <tr><td>Nº factura</td><td>${esc(numero)}</td></tr>
        <tr><td>Fecha de expedición</td><td>${esc(fFecha(f.fechaExpedicion))}</td></tr>
        ${f.vencimiento ? `<tr><td>Vencimiento</td><td>${esc(fFecha(f.vencimiento))}</td></tr>` : ""}
        ${f.fechaOperacion ? `<tr><td>Fecha de operación</td><td>${esc(f.fechaOperacion)}</td></tr>` : ""}
      </table>
    </div>
  </div>
  <div class="cajas">
    <div class="caja">
      <div class="h">CLIENTE</div>
      <div><b>${esc(cli.nombre || "")}</b></div>
      ${cli.nif ? `<div>CIF/NIF: ${esc(cli.nif)}</div>` : ""}
      ${dirCli ? `<div>${esc(dirCli)}</div>` : ""}
      ${cli.email ? `<div>${esc(cli.email)}</div>` : ""}
    </div>
    ${
      lugar
        ? `<div class="caja">
      <div class="h">LUGAR DE PRESTACIÓN</div>
      ${lugar.split(/\s*·\s*|\n/).filter(Boolean).map((l, i) => `<div>${i === 0 ? "<b>" + esc(l) + "</b>" : esc(l)}</div>`).join("")}
    </div>`
        : ""
    }
  </div>
  <table class="lin">
    <thead><tr><th>Concepto</th><th class="n">Cant.</th><th class="n">Precio</th><th class="n">IVA</th><th class="n">Importe base</th></tr></thead>
    <tbody>
      ${filas
        .map(
          (l) => `<tr><td>${esc(l.concepto)}${l.detalle ? `<div class="det">${esc(l.detalle)}</div>` : ""}</td>
        <td class="n">${esc(String(l.cant).replace(".", ","))}</td><td class="n">${eur(l.precioBase)}</td><td class="n">${pct(l.iva)} %</td><td class="n">${eur(l.importeBase)}</td></tr>`
        )
        .join("")}
    </tbody>
  </table>
  <table class="tot">
    <tr><td>Base imponible</td><td>${eur(base)}</td></tr>
    ${desglose.map((d) => `<tr><td>IVA ${pct(d.iva)} % <span class="det">(base ${eur(d.base)})</span></td><td>${eur(d.cuota)}</td></tr>`).join("")}
    ${retImporte ? `<tr><td>Retención IRPF ${pct(retPct)} %</td><td>−${eur(retImporte)}</td></tr>` : ""}
    <tr class="gran"><td>TOTAL A PAGAR</td><td>${eur(total)}</td></tr>
  </table>
  ${exenta ? `<div class="exenta">${esc(MENCION_EXENTA)}</div>` : ""}
  <div class="pago">
    ${formaPagoTxt ? `<div><b>Forma de pago:</b> ${esc(formaPagoTxt)}</div>` : ""}
    ${f.fechaPago ? `<div><b>Fecha de pago:</b> ${esc(fFecha(f.fechaPago))}</div>` : ""}
    ${f.sustituyeA ? `<div class="sust">Esta factura sustituye a la factura simplificada nº ${esc(f.sustituyeA)}.</div>` : ""}
    ${f.estado === "anulada" ? `<div class="anulada">FACTURA ANULADA</div>` : ""}
  </div>
  <div class="pie">${esc(fiscal.nombreComercial || "Caballero Golf Business")} · ${esc(fiscal.titular || "")} · NIF ${esc(fiscal.nif || "")} · Factura emitida conforme al RD 1619/2012</div>
</div>
</body></html>`;
  w.document.open();
  w.document.write(html);
  w.document.close();
}

/* ------------------------------ Estilos comunes ------------------------------ */
const inp = { width: "100%", padding: "8px 10px", borderRadius: 8, border: `1px solid ${C.border}`, fontSize: 14, marginTop: 4, background: "#fff" };
const lbl = { fontSize: 12, color: C.soft, fontWeight: 600, display: "block" };
const btn = (prim, color = C.verde) => ({
  padding: "8px 14px",
  borderRadius: 8,
  fontSize: 13,
  fontWeight: 600,
  cursor: "pointer",
  border: `1px solid ${prim ? color : C.border}`,
  background: prim ? color : "#fff",
  color: prim ? "#fff" : C.ink,
});
const tarjeta = { background: "#fff", border: `1px solid ${C.border}`, borderRadius: 16, padding: 20, boxShadow: "0 1px 3px rgba(20,38,28,0.06)" };

function Modal({ titulo, onClose, children, ancho = 860 }) {
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(10,20,15,0.45)", zIndex: 50, display: "flex", alignItems: "flex-start", justifyContent: "center", overflowY: "auto", padding: "40px 16px" }}>
      <div style={{ ...tarjeta, width: "100%", maxWidth: ancho }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
          <div style={{ fontWeight: 700, fontSize: 18, color: C.ink }}>{titulo}</div>
          <button onClick={onClose} style={{ ...btn(false), padding: "4px 10px" }}>✕</button>
        </div>
        {children}
      </div>
    </div>
  );
}

/* ------------------------------ Datos fiscales ------------------------------ */
function DatosFiscalesModal({ fiscal, seriesCfg, ultimos, onClose, onGuardar, onGuardarSeries, onGuardarContador }) {
  const anioActual = new Date().getFullYear();
  const ultimoCGB = ultimos.CGB;
  const ultimoLCDML = ultimos.LCDML;
  const [f, setF] = useState({ ...FISCAL_DEFECTO, ...fiscal });
  const [ultimo, setUltimo] = useState(String(ultimoCGB ?? 0));
  const [nombreLCDML, setNombreLCDML] = useState(String(seriesCfg?.nombreComercialLCDML || NOMBRE_LCDML_DEFECTO));
  const [ultimoL, setUltimoL] = useState(String(ultimoLCDML ?? 0));
  const [guardando, setGuardando] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const campos = [
    ["nombreComercial", "Nombre comercial"],
    ["titular", "Titular"],
    ["nif", "NIF"],
    ["direccion", "Dirección (domicilio fiscal)"],
    ["cp", "Código postal"],
    ["ciudad", "Ciudad"],
    ["telefono", "Teléfono"],
    ["email", "Email"],
    ["iban", "IBAN (para pagos por transferencia)"],
  ];
  return (
    <Modal titulo="Datos fiscales del emisor" onClose={onClose} ancho={560}>
      <div style={{ fontSize: 12, color: C.soft, marginBottom: 12 }}>Son los mismos datos que usa Proshop: si los cambias aquí, cambian también allí.</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        {campos.map(([k, n]) => (
          <label key={k} style={{ ...lbl, gridColumn: k === "direccion" || k === "nombreComercial" || k === "iban" ? "1 / -1" : undefined }}>
            {n}
            <input style={inp} value={f[k] || ""} onChange={set(k)} />
          </label>
        ))}
      </div>
      <div style={{ marginTop: 16, paddingTop: 14, borderTop: `1px solid ${C.border}` }}>
        <label style={{ ...lbl, maxWidth: 260 }}>
          Último nº emitido este año ({anioActual}) · serie CGB
          <input style={inp} type="number" min="0" step="1" value={ultimo} onChange={(e) => setUltimo(e.target.value)} />
        </label>
        <div style={{ fontSize: 12, color: C.soft, marginTop: 6 }}>
          La próxima factura será la <b>{numeroSerie("CGB", (parseInt(ultimo, 10) || 0) + 1, anioActual)}</b>.
        </div>
      </div>
      <div style={{ marginTop: 16, paddingTop: 14, borderTop: `1px solid ${C.border}` }}>
        <div style={{ fontWeight: 700, color: C.ink, marginBottom: 8 }}>Serie LCDML · Piso de Burgos</div>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <label style={lbl}>
            Nombre comercial serie LCDML
            <input style={inp} value={nombreLCDML} onChange={(e) => setNombreLCDML(e.target.value)} />
          </label>
          <label style={lbl}>
            Último nº LCDML emitido este año ({anioActual})
            <input style={inp} type="number" min="0" step="1" value={ultimoL} onChange={(e) => setUltimoL(e.target.value)} />
          </label>
        </div>
        <div style={{ fontSize: 12, color: C.soft, marginTop: 6 }}>
          La próxima factura LCDML será la <b>{numeroSerie("LCDML", (parseInt(ultimoL, 10) || 0) + 1, anioActual)}</b>. Titular, NIF, dirección, teléfono y email son los de arriba.
        </div>
      </div>
      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
        <button style={btn(false)} onClick={onClose}>Cancelar</button>
        <button
          style={btn(true)}
          disabled={guardando}
          onClick={async () => {
            const n = parseInt(ultimo, 10);
            const nL = parseInt(ultimoL, 10);
            if (!(n >= 0) || !(nL >= 0)) return window.alert("El último nº emitido debe ser un número (0 o más).");
            const cambiaContador = n !== (Number(ultimoCGB) || 0);
            const cambiaContadorL = nL !== (Number(ultimoLCDML) || 0);
            if (cambiaContador && n < (Number(ultimoCGB) || 0) && !window.confirm(`Vas a bajar el contador CGB de ${ultimoCGB} a ${n}. Podrían repetirse números ya emitidos. ¿Seguro?`)) return;
            if (cambiaContadorL && nL < (Number(ultimoLCDML) || 0) && !window.confirm(`Vas a bajar el contador LCDML de ${ultimoLCDML} a ${nL}. Podrían repetirse números ya emitidos. ¿Seguro?`)) return;
            setGuardando(true);
            try {
              const datos = Object.fromEntries(campos.map(([k]) => [k, String(f[k] || "").trim()]));
              datos.iban = datos.iban.replace(/\s+/g, " ").toUpperCase();
              await onGuardar(datos);
              const nom = nombreLCDML.trim() || NOMBRE_LCDML_DEFECTO;
              if (nom !== String(seriesCfg?.nombreComercialLCDML || "")) await onGuardarSeries({ nombreComercialLCDML: nom });
              if (cambiaContador) await onGuardarContador("CGB", n, anioActual);
              if (cambiaContadorL) await onGuardarContador("LCDML", nL, anioActual);
              onClose();
            } catch (e) {
              window.alert("No se han podido guardar los datos fiscales: " + (e?.message || e));
              setGuardando(false);
            }
          }}
        >
          {guardando ? "Guardando…" : "Guardar"}
        </button>
      </div>
    </Modal>
  );
}

/* ------------------------------ Formulario de factura ------------------------------ */
function FacturaForm({ inicial, economias, clientesPrevios, fiscal, seriesCfg, onClose, onGuardarBorrador, onEmitir, onAbrirFiscal }) {
  const [f, setF] = useState(() => ({
    serie: "CGB",
    fechaExpedicion: hoyISO(),
    vencimiento: "",
    fechaOperacion: "",
    lugarPrestacion: LUGAR_DEFECTO,
    economia: economias[0]?.[0] || "",
    formaPago: "Transferencia",
    fechaPago: "",
    sustituyeA: "",
    ...inicial,
    serie: serieDe(inicial),
    vencimiento: inicial?.vencimiento || inicial?.fechaExpedicion || hoyISO(),
    retencion: { aplicar: false, porcentaje: RETENCION_DEFECTO, ...(inicial?.retencion || {}) },
    cliente: { ...clienteVacio(), ...(inicial?.cliente || {}) },
    lineas: inicial?.lineas?.length
      ? inicial.lineas.map((l) => {
          const { precioConIVA, ...resto } = l;
          return { ...lineaVacia(), ...resto, precio: "precio" in l ? l.precio : precioBaseDe(l) };
        })
      : [lineaVacia()],
  }));
  const [ocupado, setOcupado] = useState(false);
  const calc = useMemo(() => calcularFactura(f.lineas, f.retencion), [f.lineas, f.retencion]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  // Al cambiar de serie se aplican sus valores por defecto (todo sigue siendo editable).
  const setSerie = (e) => {
    const serie = e.target.value;
    if (serie === "LCDML") {
      setF({
        ...f,
        serie,
        lugarPrestacion: f.lugarPrestacion === LUGAR_DEFECTO ? "" : f.lugarPrestacion,
        economia: economias.some(([id]) => id === "piso") ? "piso" : f.economia,
        retencion: { ...f.retencion, aplicar: false },
        lineas: f.lineas.map((l) => ({ ...l, iva: 0 })),
      });
    } else {
      setF({
        ...f,
        serie,
        lugarPrestacion: f.lugarPrestacion || LUGAR_DEFECTO,
        economia: f.economia === "piso" ? economias[0]?.[0] || "" : f.economia,
        lineas: f.lineas.map((l) => ({ ...l, iva: l.iva === 0 ? 21 : l.iva })),
      });
    }
  };
  // Si el vencimiento coincidía con la fecha de expedición, se mueve con ella.
  const setFechaExp = (e) => {
    const v = e.target.value;
    setF({ ...f, fechaExpedicion: v, vencimiento: !f.vencimiento || f.vencimiento === f.fechaExpedicion ? v : f.vencimiento });
  };
  const setRet = (k) => (e) => setF({ ...f, retencion: { ...f.retencion, [k]: k === "aplicar" ? e.target.checked : e.target.value } });
  const setCli = (k) => (e) => {
    const v = e.target.value;
    let cliente = { ...f.cliente, [k]: v };
    if (k === "nombre") {
      const prev = clientesPrevios.find((c) => c.nombre.toLowerCase() === v.trim().toLowerCase());
      if (prev) cliente = { ...clienteVacio(), ...prev, nombre: v };
    }
    setF({ ...f, cliente });
  };
  const setLin = (i, k) => (e) => {
    const lineas = f.lineas.map((l, j) => (j === i ? { ...l, [k]: k === "iva" ? Number(e.target.value) : e.target.value } : l));
    setF({ ...f, lineas });
  };
  const datos = () => ({
    serie: serieDe(f),
    fechaExpedicion: f.fechaExpedicion,
    vencimiento: f.vencimiento || f.fechaExpedicion,
    fechaOperacion: String(f.fechaOperacion || "").trim(),
    lugarPrestacion: String(f.lugarPrestacion || "").trim(),
    retencion: { aplicar: !!f.retencion.aplicar, porcentaje: Number(f.retencion.porcentaje) || 0 },
    economia: f.economia,
    cliente: Object.fromEntries(Object.entries(f.cliente).map(([k, v]) => [k, String(v || "").trim()])),
    lineas: f.lineas
      .filter((l) => String(l.concepto).trim() || Number(l.precio))
      .map((l) => ({
        concepto: String(l.concepto || "").trim(),
        detalle: String(l.detalle || "").trim(),
        cantidad: Number(l.cantidad) || 0,
        precio: Number(l.precio) || 0,
        iva: Number(l.iva),
      })),
    formaPago: f.formaPago,
    fechaPago: f.fechaPago || "",
    sustituyeA: String(f.sustituyeA || "").trim(),
  });
  const bloqueoFiscal = faltaFiscal(fiscal);

  const emitir = async () => {
    const d = datos();
    if (bloqueoFiscal) return window.alert("Faltan el NIF o la dirección en los datos fiscales. Complétalos antes de emitir.");
    if (!d.cliente.nombre) return window.alert("Pon el nombre del cliente.");
    if (!d.cliente.nif) return window.alert("Pon el NIF del cliente (en una factura completa es obligatorio).");
    if (!d.fechaExpedicion) return window.alert("Pon la fecha de expedición.");
    if (!d.economia) return window.alert("Elige la economía.");
    if (!d.lineas.length || d.lineas.some((l) => !l.concepto || !(l.cantidad > 0))) return window.alert("Cada línea necesita concepto y una cantidad mayor que 0.");
    if (!(calc.base > 0)) return window.alert("La base imponible de la factura debe ser mayor que 0.");
    if (d.retencion.aplicar && !(d.retencion.porcentaje > 0)) return window.alert("Pon el porcentaje de retención IRPF.");
    if (!window.confirm(`¿Emitir la factura a «${d.cliente.nombre}» por ${eur(calc.total)} (total a pagar)?\n\nSe le asignará el siguiente número de la serie ${serieDe(f)} y se creará el ingreso en Finanzas por la base imponible (${eur(calc.base)}). Una vez emitida no se puede borrar, solo anular.`)) return;
    setOcupado(true);
    try {
      await onEmitir(d);
      onClose();
    } catch (e) {
      window.alert("No se ha podido emitir: " + (e?.message || e));
      setOcupado(false);
    }
  };

  return (
    <Modal titulo={inicial?.id ? "Editar borrador" : "Nueva factura"} onClose={onClose}>
      {bloqueoFiscal && (
        <div style={{ background: C.dangerBg, color: C.danger, padding: "10px 12px", borderRadius: 8, fontSize: 13, fontWeight: 600, marginBottom: 14 }}>
          Faltan el NIF o la dirección del emisor. Puedes guardar el borrador, pero no emitir.{" "}
          <button style={{ ...btn(false), padding: "2px 8px", fontSize: 12 }} onClick={onAbrirFiscal}>Completar datos fiscales</button>
        </div>
      )}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12 }}>
        <label style={{ ...lbl, gridColumn: "1 / 3" }}>Serie
          <select style={inp} value={f.serie} onChange={setSerie}>
            {SERIES.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
          </select>
        </label>
        <div style={{ gridColumn: "3 / 5", fontSize: 12, color: C.soft, alignSelf: "end", paddingBottom: 10 }}>
          {f.serie === "LCDML" ? `Emisor: ${fiscalDeSerie(fiscal, "LCDML", seriesCfg).nombreComercial} · IVA 0 % exento, sin retención` : `Emisor: ${fiscal.nombreComercial}`}
        </div>
        <label style={lbl}>Fecha de expedición<input type="date" style={inp} value={f.fechaExpedicion} onChange={setFechaExp} /></label>
        <label style={lbl}>Vencimiento<input type="date" style={inp} value={f.vencimiento} onChange={set("vencimiento")} /></label>
        <label style={lbl}>Economía
          <select style={inp} value={f.economia} onChange={set("economia")}>
            {economias.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
          </select>
        </label>
        <label style={lbl}>Fecha de operación<input style={inp} placeholder="opcional, p. ej. noviembre 2026" value={f.fechaOperacion} onChange={set("fechaOperacion")} /></label>
        <label style={{ ...lbl, gridColumn: "1 / 4" }}>Lugar de prestación <span style={{ fontWeight: 400 }}>(opcional: déjalo vacío para no mostrarlo)</span>
          <input style={inp} value={f.lugarPrestacion} onChange={set("lugarPrestacion")} />
        </label>
        <label style={lbl}>Sustituye a ticket nº<input style={inp} placeholder="T… (opcional)" value={f.sustituyeA} onChange={set("sustituyeA")} /></label>
      </div>

      <div style={{ fontWeight: 700, color: C.ink, margin: "18px 0 6px" }}>Cliente</div>
      <datalist id="fact-clientes">{clientesPrevios.map((c) => <option key={c.nombre} value={c.nombre} />)}</datalist>
      <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr", gap: 12 }}>
        <label style={lbl}>Nombre o razón social<input style={inp} list="fact-clientes" value={f.cliente.nombre} onChange={setCli("nombre")} /></label>
        <label style={lbl}>NIF<input style={inp} value={f.cliente.nif} onChange={setCli("nif")} /></label>
        <label style={lbl}>Email<input style={inp} type="email" value={f.cliente.email} onChange={setCli("email")} /></label>
        <label style={lbl}>Dirección<input style={inp} value={f.cliente.direccion} onChange={setCli("direccion")} /></label>
        <label style={lbl}>C.P.<input style={inp} value={f.cliente.cp} onChange={setCli("cp")} /></label>
        <label style={lbl}>Ciudad<input style={inp} value={f.cliente.ciudad} onChange={setCli("ciudad")} /></label>
      </div>

      <div style={{ fontWeight: 700, color: C.ink, margin: "18px 0 6px" }}>Líneas <span style={{ fontWeight: 400, fontSize: 12, color: C.soft }}>(precio SIN IVA)</span></div>
      {f.lineas.map((l, i) => {
        const c = calc.filas[i];
        return (
          <div key={i} style={{ display: "grid", gridTemplateColumns: "2fr 2fr 70px 110px 80px 100px 32px", gap: 8, alignItems: "end", marginBottom: 8 }}>
            <label style={lbl}>{i === 0 && "Concepto"}<input style={inp} value={l.concepto} onChange={setLin(i, "concepto")} /></label>
            <label style={lbl}>{i === 0 && "Detalle"}<input style={inp} value={l.detalle} onChange={setLin(i, "detalle")} /></label>
            <label style={lbl}>{i === 0 && "Cant."}<input style={inp} type="number" step="any" min="0" value={l.cantidad} onChange={setLin(i, "cantidad")} /></label>
            <label style={lbl}>{i === 0 && "Precio (sin IVA)"}<input style={inp} type="number" step="0.01" value={l.precio} onChange={setLin(i, "precio")} /></label>
            <label style={lbl}>{i === 0 && "IVA"}
              <select style={inp} value={l.iva} onChange={setLin(i, "iva")}>{TIPOS_IVA.map((t) => <option key={t} value={t}>{t} %</option>)}</select>
            </label>
            <div style={{ fontSize: 12, color: C.soft, paddingBottom: 10, textAlign: "right" }}>Base {eur(c?.importeBase)}</div>
            <button
              title="Quitar línea"
              style={{ ...btn(false), padding: "6px 8px", marginBottom: 1 }}
              onClick={() => setF({ ...f, lineas: f.lineas.length > 1 ? f.lineas.filter((_, j) => j !== i) : [{ ...lineaVacia(), iva: f.serie === "LCDML" ? 0 : 21 }] })}
            >✕</button>
          </div>
        );
      })}
      <button style={btn(false)} onClick={() => setF({ ...f, lineas: [...f.lineas, { ...lineaVacia(), iva: f.serie === "LCDML" ? 0 : 21 }] })}>+ Añadir línea</button>

      <div style={{ display: "flex", justifyContent: "space-between", gap: 20, marginTop: 18, flexWrap: "wrap" }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, minWidth: 320 }}>
          <label style={lbl}>Forma de pago
            <select style={inp} value={f.formaPago} onChange={set("formaPago")}>{FORMAS_PAGO.map((p) => <option key={p}>{p}</option>)}</select>
          </label>
          <label style={lbl}>Fecha de pago<input type="date" style={inp} value={f.fechaPago} onChange={set("fechaPago")} /></label>
          <label style={{ ...lbl, display: "flex", alignItems: "center", gap: 8, color: C.ink }}>
            <input type="checkbox" checked={!!f.retencion.aplicar} onChange={setRet("aplicar")} />
            Aplicar retención IRPF
          </label>
          <label style={{ ...lbl, opacity: f.retencion.aplicar ? 1 : 0.5 }}>Retención (%)
            <input style={inp} type="number" step="0.01" min="0" disabled={!f.retencion.aplicar} value={f.retencion.porcentaje} onChange={setRet("porcentaje")} />
          </label>
        </div>
        <div style={{ minWidth: 280, fontSize: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between" }}><span>Base imponible</span><span>{eur(calc.base)}</span></div>
          {calc.desglose.map((d) => (
            <div key={d.iva} style={{ display: "flex", justifyContent: "space-between", color: C.soft }}>
              <span>IVA {pct(d.iva)} % (base {eur(d.base)})</span><span>{eur(d.cuota)}</span>
            </div>
          ))}
          {calc.retImporte > 0 && (
            <div style={{ display: "flex", justifyContent: "space-between", color: C.soft }}>
              <span>Retención IRPF {pct(calc.retPct)} %</span><span>−{eur(calc.retImporte)}</span>
            </div>
          )}
          <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, fontSize: 18, color: C.verde, borderTop: `2px solid ${C.verde}`, marginTop: 6, paddingTop: 6 }}>
            <span>TOTAL A PAGAR</span><span>{eur(calc.total)}</span>
          </div>
        </div>
      </div>

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 20, flexWrap: "wrap" }}>
        <button style={btn(false)} onClick={onClose}>Cancelar</button>
        <button style={btn(false)} onClick={() => abrirDocumento({ ...datos(), estado: "borrador" }, fiscalDeSerie({ ...FISCAL_DEFECTO, ...fiscal }, serieDe(f), seriesCfg))}>Vista previa</button>
        <button
          style={btn(false)}
          disabled={ocupado}
          onClick={async () => {
            setOcupado(true);
            try {
              await onGuardarBorrador(datos());
              onClose();
            } catch (e) {
              window.alert("No se ha podido guardar el borrador: " + (e?.message || e));
              setOcupado(false);
            }
          }}
        >Guardar borrador</button>
        <button style={{ ...btn(true), opacity: bloqueoFiscal ? 0.5 : 1, cursor: bloqueoFiscal ? "not-allowed" : "pointer" }} disabled={ocupado || bloqueoFiscal} onClick={emitir}>
          {ocupado ? "Un momento…" : "Emitir"}
        </button>
      </div>
    </Modal>
  );
}

/* ------------------------------ Vista principal ------------------------------ */
export default function FacturasView({ db, tenantId, economias }) {
  const base = `clubes/${tenantId}`;
  const [facturas, setFacturas] = useState([]);
  const [fiscal, setFiscal] = useState(null);
  const [error, setError] = useState("");
  const [editando, setEditando] = useState(null); // null | {} (nueva) | factura borrador
  const [verFiscal, setVerFiscal] = useState(false);
  const [anio, setAnio] = useState(String(new Date().getFullYear()));
  const [eco, setEco] = useState("todas");
  const [serieFiltro, setSerieFiltro] = useState("todas");
  const [ultimos, setUltimos] = useState({ CGB: 0, LCDML: 0 });
  const [seriesCfg, setSeriesCfg] = useState({});
  const anioActual = new Date().getFullYear();

  useEffect(() => {
    if (!tenantId) return;
    const u1 = onSnapshot(
      collection(db, `${base}/finanzas_facturas`),
      (s) => setFacturas(s.docs.map((d) => ({ ...d.data(), id: d.id }))),
      (e) => setError("No se pueden leer las facturas: " + (e?.message || e))
    );
    const u2 = onSnapshot(
      doc(db, `${base}/proshop_config`, "fiscal"),
      (s) => setFiscal(s.exists() ? s.data() : {}),
      (e) => setError("No se pueden leer los datos fiscales: " + (e?.message || e))
    );
    const uCont = SERIE_IDS.map((serie) =>
      onSnapshot(
        doc(db, `${base}/finanzas_config`, `contador-${serie}-${anioActual}`),
        (s) => setUltimos((u) => ({ ...u, [serie]: s.exists() ? Number(s.data().ultimo) || 0 : 0 })),
        (e) => setError(`No se puede leer el contador de facturas ${serie}: ` + (e?.message || e))
      )
    );
    const u4 = onSnapshot(
      doc(db, `${base}/finanzas_config`, "series"),
      (s) => setSeriesCfg(s.exists() ? s.data() : {}),
      (e) => setError("No se puede leer la configuración de series: " + (e?.message || e))
    );
    return () => { u1(); u2(); uCont.forEach((u) => u()); u4(); };
  }, [db, tenantId, anioActual]);

  const fiscalCompleto = { ...FISCAL_DEFECTO, ...(fiscal || {}) };
  const nombreEco = (id) => economias.find(([k]) => k === id)?.[1] || id || "—";

  const clientesPrevios = useMemo(() => {
    const m = new Map();
    [...facturas]
      .sort((a, b) => String(a.fechaExpedicion || "").localeCompare(String(b.fechaExpedicion || "")))
      .forEach((f) => {
        const n = String(f.cliente?.nombre || "").trim();
        if (n) m.set(n.toLowerCase(), { ...clienteVacio(), ...f.cliente, nombre: n });
      });
    return [...m.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
  }, [facturas]);

  const anios = useMemo(() => {
    const s = new Set(facturas.map(anioDe).filter(Boolean));
    s.add(String(new Date().getFullYear()));
    return [...s].sort().reverse();
  }, [facturas]);

  const lista = useMemo(
    () =>
      facturas
        .filter((f) => (anio === "todos" || anioDe(f) === anio) && (eco === "todas" || f.economia === eco) && (serieFiltro === "todas" || serieDe(f) === serieFiltro))
        .map((f) => ({ ...f, calc: calcularFactura(f.lineas, f.retencion) }))
        .sort((a, b) => {
          // Borradores arriba; luego por fecha y número, de más reciente a más antigua.
          if ((a.estado === "borrador") !== (b.estado === "borrador")) return a.estado === "borrador" ? -1 : 1;
          return (
            String(b.fechaExpedicion || "").localeCompare(String(a.fechaExpedicion || "")) ||
            String(b.numero || "").localeCompare(String(a.numero || ""))
          );
        }),
    [facturas, anio, eco, serieFiltro]
  );
  const totales = useMemo(() => {
    const v = lista.filter((f) => f.estado === "emitida");
    return {
      n: v.length,
      base: r2(v.reduce((s, f) => s + f.calc.base, 0)),
      cuota: r2(v.reduce((s, f) => s + f.calc.cuota, 0)),
      ret: r2(v.reduce((s, f) => s + f.calc.retImporte, 0)),
      total: r2(v.reduce((s, f) => s + f.calc.total, 0)),
    };
  }, [lista]);

  /* ---------- Acciones ---------- */
  const guardarContador = (serie, ultimo, anio) =>
    setDoc(doc(db, `${base}/finanzas_config`, `contador-${serie}-${anio}`), { ultimo, serie, anio, actualizadoEn: serverTimestamp() }, { merge: true });

  const guardarSeries = (datos) => setDoc(doc(db, `${base}/finanzas_config`, "series"), { ...datos, actualizadoEn: serverTimestamp() }, { merge: true });

  const guardarFiscal = (datos) => setDoc(doc(db, `${base}/proshop_config`, "fiscal"), { ...datos, actualizadoEn: serverTimestamp() }, { merge: true });

  const guardarBorrador = async (datos, id) => {
    if (id) await updateDoc(doc(db, `${base}/finanzas_facturas`, id), { ...datos, estado: "borrador" });
    else await addDoc(collection(db, `${base}/finanzas_facturas`), { ...datos, numero: null, estado: "borrador", creadoEn: serverTimestamp() });
  };

  const emitir = async (datos, id) => {
    if (faltaFiscal(fiscal)) throw new Error("faltan el NIF o la dirección del emisor");
    // 1) Guardar como borrador (si es nueva, para tener su id).
    let facId = id;
    if (facId) await updateDoc(doc(db, `${base}/finanzas_facturas`, facId), { ...datos, estado: "borrador" });
    else facId = (await addDoc(collection(db, `${base}/finanzas_facturas`), { ...datos, numero: null, estado: "borrador", creadoEn: serverTimestamp() })).id;

    // 2) Número de su serie (transacción: nunca se repite).
    const serie = serieDe(datos);
    const anioNum = Number(String(datos.fechaExpedicion).slice(0, 4)) || new Date().getFullYear();
    const refCont = doc(db, `${base}/finanzas_config`, `contador-${serie}-${anioNum}`);
    const refFac = doc(db, `${base}/finanzas_facturas`, facId);
    const numero = await runTransaction(db, async (tx) => {
      const sFac = await tx.get(refFac);
      if (sFac.exists() && sFac.data().numero) return sFac.data().numero; // ya estaba emitida
      const sCont = await tx.get(refCont);
      const ultimo = (sCont.exists() ? Number(sCont.data().ultimo) || 0 : 0) + 1;
      const num = numeroSerie(serie, ultimo, anioNum);
      tx.set(refCont, { ultimo, serie, anio: anioNum, actualizadoEn: serverTimestamp() }, { merge: true });
      tx.update(refFac, { numero: num, estado: "emitida", emitidaEn: serverTimestamp() });
      return num;
    });

    // 3) Ingreso en Finanzas por la BASE imponible, en la economía elegida (id fijo: no se duplica).
    const c = calcularFactura(datos.lineas, datos.retencion);
    const eco = datos.economia;
    const categoria = eco === "academia" ? "Clases" : eco === "proshop" ? "Proshop" : eco === "piso" ? "Alquiler de larga duración" : "Otros ingresos";
    try {
      await setDoc(doc(db, `${base}/finanzas_transacciones`, `factura-${facId}`), {
        type: "income",
        category: categoria,
        subcategory: "",
        proveedor: "",
        description: `Factura ${numero} · ${datos.cliente.nombre}`,
        activity: eco === "academia" ? "Academia" : eco === "proshop" ? "Pro Shop" : eco === "piso" ? "Piso de Burgos" : "",
        amount: c.base.toFixed(2),
        base_amount: null,
        iva_amount: null,
        iva_type: "",
        factura_base: c.base.toFixed(2),
        factura_iva: c.cuota.toFixed(2),
        factura_retencion: c.retImporte.toFixed(2),
        factura_total: c.total.toFixed(2),
        irpf_deductible: "no",
        date: new Date((datos.fechaPago || datos.fechaExpedicion) + "T12:00:00").toISOString(),
        entidad: eco === "club" ? "club" : "jmcf",
        negocio: eco === "club" ? null : eco,
        metodo_pago: eco === "club" ? "" : datos.formaPago || "",
        origen: "factura",
        factura_id: facId,
        factura_numero: numero,
        ticket_path: null,
        ticket_nombre: null,
        created_at: serverTimestamp(),
      });
    } catch (e) {
      window.alert(`La factura ${numero} se ha emitido, pero no se ha podido crear el ingreso en Finanzas: ${e?.message || e}\nAñádelo a mano en Transacciones.`);
    }
    window.alert(`Factura ${numero} emitida.`);
  };

  const anular = async (f) => {
    if (!window.confirm(`¿Anular la factura ${f.numero}?\n\nConservará su número y quedará marcada como ANULADA. No se puede deshacer.`)) return;
    try {
      await updateDoc(doc(db, `${base}/finanzas_facturas`, f.id), { estado: "anulada", anuladaEn: serverTimestamp() });
    } catch (e) {
      return window.alert("No se ha podido anular: " + (e?.message || e));
    }
    if (window.confirm(`¿Quitar también de Finanzas el ingreso de la factura ${f.numero}?`)) {
      try {
        await deleteDoc(doc(db, `${base}/finanzas_transacciones`, `factura-${f.id}`));
      } catch (e) {
        window.alert("No se ha podido quitar el ingreso: " + (e?.message || e) + "\nBórralo a mano en Transacciones.");
      }
    }
  };

  const borrarBorrador = async (f) => {
    if (f.estado !== "borrador" || f.numero) return;
    if (!window.confirm(`¿Borrar el borrador para «${f.cliente?.nombre || "sin cliente"}»?`)) return;
    try {
      await deleteDoc(doc(db, `${base}/finanzas_facturas`, f.id));
    } catch (e) {
      window.alert("No se ha podido borrar: " + (e?.message || e));
    }
  };

  const exportarCSV = () => {
    const sep = ";";
    const num = (n) => Number(n || 0).toFixed(2).replace(".", ",");
    const q = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
    const cab = ["Serie", "Número", "Fecha expedición", "Vencimiento", "Fecha operación", "Cliente", "NIF cliente", "Economía", "Base", "IVA", "Retención IRPF", "Total a pagar", "Forma de pago", "Fecha de pago", "Sustituye a", "Estado"];
    const filas = lista.map((f) =>
      [q(serieDe(f)), q(f.numero || ""), q(fFecha(f.fechaExpedicion)), q(fFecha(f.vencimiento)), q(f.fechaOperacion), q(f.cliente?.nombre), q(f.cliente?.nif), q(nombreEco(f.economia)), num(f.calc.base), num(f.calc.cuota), num(f.calc.retImporte), num(f.calc.total), q(f.formaPago), q(fFecha(f.fechaPago)), q(f.sustituyeA), q(f.estado)].join(sep)
    );
    const blob = new Blob(["﻿" + [cab.map(q).join(sep), ...filas].join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `facturas-${anio}${serieFiltro !== "todas" ? "-" + serieFiltro : ""}${eco !== "todas" ? "-" + eco : ""}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };

  const tonoEstado = { borrador: [C.bg, C.soft], emitida: [C.okBg, C.ok], anulada: [C.dangerBg, C.danger] };
  const th = { textAlign: "left", padding: "10px 12px", fontSize: 12, color: C.soft, fontWeight: 700, borderBottom: `1px solid ${C.border}` };
  const td = { padding: "10px 12px", borderBottom: `1px solid ${C.border}`, fontSize: 14, color: C.ink };

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16, gap: 12, flexWrap: "wrap" }}>
        <div>
          <div style={{ fontWeight: 700, fontSize: 18, color: C.ink }}>Facturas</div>
          <div style={{ fontSize: 12, color: C.soft }}>
            Próxima CGB ({fiscalCompleto.nombreComercial}): {numeroSerie("CGB", ultimos.CGB + 1, anioActual)} · Próxima LCDML ({fiscalDeSerie(fiscalCompleto, "LCDML", seriesCfg).nombreComercial}): {numeroSerie("LCDML", ultimos.LCDML + 1, anioActual)}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button style={btn(false)} onClick={() => setVerFiscal(true)}>Datos fiscales</button>
          <button style={btn(false)} onClick={exportarCSV} disabled={!lista.length}>Exportar CSV</button>
          <button style={btn(true)} onClick={() => setEditando({})}>+ Nueva factura</button>
        </div>
      </div>

      {error && <div style={{ background: C.dangerBg, color: C.danger, padding: "10px 12px", borderRadius: 8, fontSize: 13, marginBottom: 12 }}>{error}</div>}
      {fiscal && faltaFiscal(fiscal) && (
        <div style={{ background: C.dangerBg, color: C.danger, padding: "10px 12px", borderRadius: 8, fontSize: 13, fontWeight: 600, marginBottom: 12 }}>
          Faltan el NIF o la dirección en los datos fiscales: no se pueden emitir facturas hasta completarlos.{" "}
          <button style={{ ...btn(false), padding: "2px 8px", fontSize: 12 }} onClick={() => setVerFiscal(true)}>Completar ahora</button>
        </div>
      )}

      <div style={{ display: "flex", gap: 12, marginBottom: 12, flexWrap: "wrap", alignItems: "end" }}>
        <label style={lbl}>Año
          <select style={{ ...inp, width: 120 }} value={anio} onChange={(e) => setAnio(e.target.value)}>
            <option value="todos">Todos</option>
            {anios.map((a) => <option key={a}>{a}</option>)}
          </select>
        </label>
        <label style={lbl}>Serie
          <select style={{ ...inp, width: 160 }} value={serieFiltro} onChange={(e) => setSerieFiltro(e.target.value)}>
            <option value="todas">Todas</option>
            {SERIE_IDS.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
        </label>
        <label style={lbl}>Economía
          <select style={{ ...inp, width: 220 }} value={eco} onChange={(e) => setEco(e.target.value)}>
            <option value="todas">Todas</option>
            {economias.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
          </select>
        </label>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 12, marginBottom: 16 }}>
        {[["Facturas emitidas", totales.n], ["Base imponible", eur(totales.base)], ["IVA", eur(totales.cuota)], ["Retención IRPF", eur(totales.ret)], ["Total a pagar", eur(totales.total)]].map(([n, v]) => (
          <div key={n} style={{ ...tarjeta, padding: 14 }}>
            <div style={{ fontSize: 12, color: C.soft, fontWeight: 600 }}>{n}</div>
            <div style={{ fontSize: 20, fontWeight: 800, color: C.verde, marginTop: 4 }}>{v}</div>
          </div>
        ))}
      </div>
      <div style={{ fontSize: 11, color: C.soft, marginTop: -8, marginBottom: 12 }}>Los totales solo suman facturas emitidas (no borradores ni anuladas).</div>

      <div style={{ ...tarjeta, padding: 0, overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th style={th}>Serie</th><th style={th}>Número</th><th style={th}>Fecha</th><th style={th}>Cliente</th><th style={th}>Economía</th>
              <th style={{ ...th, textAlign: "right" }}>Total</th><th style={th}>Estado</th><th style={th}></th>
            </tr>
          </thead>
          <tbody>
            {!lista.length && (
              <tr><td style={{ ...td, color: C.soft, textAlign: "center", padding: 28 }} colSpan={8}>No hay facturas con estos filtros.</td></tr>
            )}
            {lista.map((f) => {
              const [bg, fg] = tonoEstado[f.estado] || tonoEstado.borrador;
              return (
                <tr key={f.id} style={{ opacity: f.estado === "anulada" ? 0.65 : 1 }}>
                  <td style={{ ...td, whiteSpace: "nowrap" }}>{serieDe(f)}</td>
                  <td style={{ ...td, fontWeight: 700, whiteSpace: "nowrap" }}>{f.numero || <span style={{ color: C.soft, fontWeight: 400 }}>—</span>}</td>
                  <td style={{ ...td, whiteSpace: "nowrap" }}>{fFecha(f.fechaExpedicion)}</td>
                  <td style={td}>{f.cliente?.nombre || "—"}</td>
                  <td style={td}>{nombreEco(f.economia)}</td>
                  <td style={{ ...td, textAlign: "right", fontWeight: 700, whiteSpace: "nowrap", textDecoration: f.estado === "anulada" ? "line-through" : "none" }}>{eur(f.calc.total)}</td>
                  <td style={td}><span style={{ background: bg, color: fg, fontSize: 12, fontWeight: 700, padding: "2px 8px", borderRadius: 6, textTransform: "capitalize" }}>{f.estado || "borrador"}</span></td>
                  <td style={{ ...td, whiteSpace: "nowrap", textAlign: "right" }}>
                    <button style={{ ...btn(false), padding: "4px 10px", marginLeft: 4 }} onClick={() => abrirDocumento(f, fiscalDeSerie(fiscalCompleto, serieDe(f), seriesCfg))}>Ver / PDF</button>
                    {f.estado === "borrador" && !f.numero && (
                      <>
                        <button style={{ ...btn(false), padding: "4px 10px", marginLeft: 4 }} onClick={() => setEditando(f)}>Editar</button>
                        <button style={{ ...btn(false), padding: "4px 10px", marginLeft: 4, color: C.danger }} onClick={() => borrarBorrador(f)}>Borrar</button>
                      </>
                    )}
                    {f.estado === "emitida" && (
                      <button style={{ ...btn(false), padding: "4px 10px", marginLeft: 4, color: C.danger }} onClick={() => anular(f)}>Anular</button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {editando && (
        <FacturaForm
          inicial={editando}
          economias={economias}
          clientesPrevios={clientesPrevios}
          fiscal={fiscalCompleto}
          seriesCfg={seriesCfg}
          onClose={() => setEditando(null)}
          onAbrirFiscal={() => setVerFiscal(true)}
          onGuardarBorrador={(d) => guardarBorrador(d, editando.id)}
          onEmitir={(d) => emitir(d, editando.id)}
        />
      )}
      {verFiscal && (
        <DatosFiscalesModal fiscal={fiscal || {}} seriesCfg={seriesCfg} ultimos={ultimos} onClose={() => setVerFiscal(false)} onGuardar={guardarFiscal} onGuardarSeries={guardarSeries} onGuardarContador={guardarContador} />
      )}
    </div>
  );
}
