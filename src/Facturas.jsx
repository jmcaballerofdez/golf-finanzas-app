import React, { useEffect, useMemo, useState } from "react";
import { cobrosParaFactura, basePorIngresar } from "./clasesCobradas";
import {
  collection,
  doc,
  getDoc,
  onSnapshot,
  addDoc,
  updateDoc,
  deleteDoc,
  setDoc,
  runTransaction,
  serverTimestamp,
} from "firebase/firestore";

/* ============================== FACTURAS (solo superadmin) ==============================
   - Datos fiscales del titular: clubes/{club}/proshop_config/fiscal (compartidos con Proshop).
     NIF, dirección e IBAN solo se rellenan desde la pantalla "Datos fiscales".
   - Series (nombre comercial de cabecera en clubes/{club}/finanzas_config/series):
       CGB    · Caballero Golf Business · IVA 21 % · retención IRPF opcional (15 %).
       ACACGB · Caballero Golf Business · IVA 21 % · retención IRPF opcional (15 %) · economía Academia.
       LCDML  · La Casa de mi Lola · IVA 0 % exento (art. 20.Uno.23º) · sin retención · economía Piso de Burgos.
   - Con fecha de expedición en 2026 (o antes) solo existe CGB. Desde 2027, las tres.
   - Contador por serie y año (año de la fecha de expedición):
       clubes/{club}/finanzas_config/contador-{SERIE}-{año}, campo "ultimo". Formato CGB0013-26.
     El número solo se asigna al emitir (runTransaction).
   - Facturas en clubes/{club}/finanzas_facturas. Líneas con precio SIN IVA.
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

const FORMAS_PAGO = ["Transferencia", "Bizum", "Efectivo", "Tarjeta"];
const TIPOS_IVA = [21, 10, 4, 0];
const LUGAR_DEFECTO = "Golf Ciudad Real · Ctra. N-401, Km 182 (Finca Valcansado) · 13005 Ciudad Real";
const RETENCION_DEFECTO = 15;
const MENCION_EXENTA = "Operación exenta de IVA (art. 20.Uno.23º Ley 37/1992)";
const FISCAL_DEFECTO = { nombreComercial: "", titular: "", nif: "", direccion: "", cp: "", ciudad: "", telefono: "", email: "", iban: "" };

const SERIES_DEF = {
  CGB: { etiqueta: "Caballero Golf Business (CGB)", nombre: "Caballero Golf Business", iva: 21, retencion: true, economia: null, lugar: LUGAR_DEFECTO, exenta: false },
  ACACGB: { etiqueta: "Academia · Caballero Golf Business (ACACGB)", nombre: "Caballero Golf Business", iva: 21, retencion: true, economia: "academia", lugar: LUGAR_DEFECTO, exenta: false },
  LCDML: { etiqueta: "Piso de Burgos · La Casa de mi Lola (LCDML)", nombre: "La Casa de mi Lola", iva: 0, retencion: false, economia: "piso", lugar: "", exenta: true },
};
const SERIE_IDS = Object.keys(SERIES_DEF);
const ANIO_TRES_SERIES = 2027;
const seriesDelAnio = (anio) => (Number(anio) >= ANIO_TRES_SERIES ? SERIE_IDS : ["CGB"]);
const serieDe = (f) => (SERIE_IDS.includes(f?.serie) ? f.serie : "CGB");
const numeroSerie = (serie, ultimo, anio) => `${serie}${String(ultimo).padStart(4, "0")}-${String(anio).slice(-2)}`;
const nombreSerie = (serie, cfg) => String(cfg?.[`nombreComercial${serie}`] || "").trim() || SERIES_DEF[serie].nombre;
// Datos del emisor para una serie: mismo titular, NIF, dirección…; cambia el nombre comercial.
const fiscalDeSerie = (fiscal, serie, cfg) => ({ ...FISCAL_DEFECTO, ...fiscal, nombreComercial: nombreSerie(serie, cfg) });

const pct = (n) => String(n).replace(".", ",");
const r2 = (n) => Math.round((Number(n) || 0) * 100 + Number.EPSILON) / 100;
const eur = (n) => new Intl.NumberFormat("es-ES", { style: "currency", currency: "EUR" }).format(Number(n || 0));
const hoyISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const anioDeFecha = (iso) => Number(String(iso || "").slice(0, 4)) || new Date().getFullYear();
const fFecha = (iso) => {
  if (!iso) return "";
  const [y, m, d] = String(iso).slice(0, 10).split("-");
  return d && m && y ? `${d}/${m}/${y}` : String(iso);
};
const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const lineaVacia = (iva = 21) => ({ concepto: "", detalle: "", cantidad: 1, precio: "", iva });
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
  const serie = serieDe(f);
  const { filas, desglose, base, retPct, retImporte, total } = calcularFactura(f.lineas, f.retencion);
  const exenta = SERIES_DEF[serie].exenta && desglose.some((d) => d.iva === 0);
  const cli = f.cliente || {};
  const nombre = fiscal.nombreComercial || SERIES_DEF[serie].nombre;
  const cpCiudad = [fiscal.cp, fiscal.ciudad].filter(Boolean).join(" ");
  const contacto = [fiscal.telefono, fiscal.email].filter(Boolean).join(" · ");
  const lugar = String(f.lugarPrestacion || "").trim();
  const esTransf = f.formaPago === "Transferencia";
  const formaPagoTxt = esTransf ? `Transferencia bancaria${fiscal.iban ? " · IBAN " + fiscal.iban : ""}` : f.formaPago || "";
  const obs = [String(f.observaciones || "").trim(), f.sustituyeA ? `Esta factura sustituye a la factura simplificada nº ${f.sustituyeA}.` : ""].filter(Boolean).join("\n");
  const dirCli = [cli.direccion, [cli.cp, cli.ciudad].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const numero = f.numero || "BORRADOR";
  const asunto = `Factura ${numero} · ${nombre}`;
  const cuerpo = `Hola${cli.nombre ? " " + cli.nombre : ""}:\n\nTe adjunto la factura ${numero} por importe de ${eur(total)}.\n\nUn saludo,\n${fiscal.titular || ""}\n${nombre}${fiscal.telefono ? "\nTel. " + fiscal.telefono : ""}`;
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
  .tot { margin-left: auto; margin-top: 16px; width: 340px; border-collapse: collapse; }
  .tot td { padding: 4px 0; }
  .tot .det { display: inline; font-size: 11px; }
  .tot td:last-child { text-align: right; }
  .tot .exenta td { font-size: 11px; font-style: italic; color: #16241C; text-align: left; }
  .tot .gran td { border-top: 2px solid #0C2A1C; padding-top: 8px; font-size: 18px; font-weight: 800; color: #0C2A1C; }
  .pago { margin-top: 24px; line-height: 1.6; }
  .obs { margin-top: 6px; white-space: pre-line; }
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
      <div class="nom">${esc(nombre)}</div>
      ${fiscal.titular ? `<div class="tit">${esc(fiscal.titular)}</div>` : ""}
      ${fiscal.nif ? `<div>NIF: ${esc(fiscal.nif)}</div>` : ""}
      ${fiscal.direccion ? `<div>${esc(fiscal.direccion)}</div>` : ""}
      ${cpCiudad ? `<div>${esc(cpCiudad)}</div>` : ""}
      ${contacto ? `<div>${esc(contacto)}</div>` : ""}
    </div>
    <div class="fac">
      <div class="t">FACTURA</div>
      <table>
        <tr><td>Nº</td><td>${esc(numero)}</td></tr>
        <tr><td>Fecha de expedición</td><td>${esc(fFecha(f.fechaExpedicion))}</td></tr>
        <tr><td>Vencimiento</td><td>${esc(fFecha(f.vencimiento || f.fechaExpedicion))}</td></tr>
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
    ${exenta ? `<tr class="exenta"><td colspan="2">${esc(MENCION_EXENTA)}</td></tr>` : ""}
    <tr class="gran"><td>TOTAL A PAGAR</td><td>${eur(total)}</td></tr>
  </table>
  <div class="pago">
    ${formaPagoTxt ? `<div><b>Forma de pago:</b> ${esc(formaPagoTxt)}</div>` : ""}
    ${obs ? `<div class="obs">${esc(obs)}</div>` : ""}
    ${f.estado === "anulada" ? `<div class="anulada">FACTURA ANULADA</div>` : ""}
  </div>
  <div class="pie">${esc(nombre)} · ${esc(fiscal.titular || "")} · NIF ${esc(fiscal.nif || "")} · Factura emitida conforme al RD 1619/2012</div>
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
function DatosFiscalesModal({ fiscal, seriesCfg, leerContador, onClose, onGuardar, onGuardarSeries, onGuardarContador }) {
  const anioActual = new Date().getFullYear();
  const [f, setF] = useState({ ...FISCAL_DEFECTO, ...fiscal });
  const [nombres, setNombres] = useState(() => Object.fromEntries(SERIE_IDS.map((s) => [s, nombreSerie(s, seriesCfg)])));
  const [anioCont, setAnioCont] = useState(anioActual);
  const [contOrig, setContOrig] = useState(null); // { CGB: 12, … } del año elegido
  const [cont, setCont] = useState({});
  const [guardando, setGuardando] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const aniosCont = [...new Set([2026, ANIO_TRES_SERIES, anioActual, anioActual + 1])].sort();
  const seriesAnio = seriesDelAnio(anioCont);

  useEffect(() => {
    let vivo = true;
    setContOrig(null);
    Promise.all(seriesAnio.map((s) => leerContador(s, anioCont).then((n) => [s, n])))
      .then((pares) => {
        if (!vivo) return;
        const o = Object.fromEntries(pares);
        setContOrig(o);
        setCont(Object.fromEntries(pares.map(([s, n]) => [s, String(n)])));
      })
      .catch((e) => vivo && window.alert("No se pueden leer los contadores: " + (e?.message || e)));
    return () => { vivo = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anioCont]);

  const campos = [
    ["nombreComercial", "Nombre comercial (Proshop)"],
    ["titular", "Titular"],
    ["nif", "NIF"],
    ["direccion", "Dirección (domicilio fiscal)"],
    ["cp", "Código postal"],
    ["ciudad", "Ciudad"],
    ["telefono", "Teléfono"],
    ["email", "Email"],
    ["iban", "IBAN (para pagos por transferencia)"],
  ];

  const guardar = async () => {
    if (!contOrig) return window.alert("Espera a que se carguen los contadores.");
    const nuevos = {};
    for (const s of seriesAnio) {
      const n = parseInt(cont[s], 10);
      if (!(n >= 0)) return window.alert(`El último nº emitido de ${s} debe ser un número (0 o más).`);
      if (n !== contOrig[s]) {
        if (n < contOrig[s] && !window.confirm(`Vas a bajar el contador ${s} ${anioCont} de ${contOrig[s]} a ${n}. Podrían repetirse números ya emitidos. ¿Seguro?`)) return;
        nuevos[s] = n;
      }
    }
    setGuardando(true);
    try {
      const datos = Object.fromEntries(campos.map(([k]) => [k, String(f[k] || "").trim()]));
      datos.iban = datos.iban.replace(/\s+/g, " ").toUpperCase();
      await onGuardar(datos);
      await onGuardarSeries(Object.fromEntries(SERIE_IDS.map((s) => [`nombreComercial${s}`, String(nombres[s] || "").trim() || SERIES_DEF[s].nombre])));
      for (const [s, n] of Object.entries(nuevos)) await onGuardarContador(s, n, anioCont);
      onClose();
    } catch (e) {
      window.alert("No se han podido guardar los datos: " + (e?.message || e));
      setGuardando(false);
    }
  };

  return (
    <Modal titulo="Datos fiscales del emisor" onClose={onClose} ancho={600}>
      <div style={{ fontSize: 12, color: C.soft, marginBottom: 12 }}>Titular, NIF, dirección, teléfono, email e IBAN son los mismos que usa Proshop: si los cambias aquí, cambian también allí.</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        {campos.map(([k, n]) => (
          <label key={k} style={{ ...lbl, gridColumn: k === "direccion" || k === "nombreComercial" || k === "iban" ? "1 / -1" : undefined }}>
            {n}
            <input style={inp} value={f[k] || ""} onChange={set(k)} />
          </label>
        ))}
      </div>

      <div style={{ marginTop: 16, paddingTop: 14, borderTop: `1px solid ${C.border}` }}>
        <div style={{ fontWeight: 700, color: C.ink, marginBottom: 8 }}>Nombre comercial en la cabecera de cada serie</div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 12 }}>
          {SERIE_IDS.map((s) => (
            <label key={s} style={lbl}>
              {s}
              <input style={inp} value={nombres[s]} onChange={(e) => setNombres({ ...nombres, [s]: e.target.value })} />
            </label>
          ))}
        </div>
      </div>

      <div style={{ marginTop: 16, paddingTop: 14, borderTop: `1px solid ${C.border}` }}>
        <div style={{ display: "flex", alignItems: "end", gap: 12, marginBottom: 8 }}>
          <div style={{ fontWeight: 700, color: C.ink, paddingBottom: 8 }}>Último nº emitido</div>
          <label style={lbl}>Año
            <select style={{ ...inp, width: 110 }} value={anioCont} onChange={(e) => setAnioCont(Number(e.target.value))}>
              {aniosCont.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </label>
        </div>
        {!contOrig ? (
          <div style={{ fontSize: 13, color: C.soft }}>Cargando contadores…</div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 12 }}>
            {seriesAnio.map((s) => (
              <label key={s} style={lbl}>
                {s} · {anioCont}
                <input style={inp} type="number" min="0" step="1" value={cont[s] ?? ""} onChange={(e) => setCont({ ...cont, [s]: e.target.value })} />
                <span style={{ fontWeight: 400, display: "block", marginTop: 4 }}>
                  Próxima: <b>{numeroSerie(s, (parseInt(cont[s], 10) || 0) + 1, anioCont)}</b>
                </span>
              </label>
            ))}
          </div>
        )}
        {anioCont < ANIO_TRES_SERIES && <div style={{ fontSize: 12, color: C.soft, marginTop: 6 }}>En {anioCont} solo existe la serie CGB. ACACGB y LCDML empiezan el 1/1/{ANIO_TRES_SERIES}.</div>}
      </div>

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
        <button style={btn(false)} onClick={onClose}>Cancelar</button>
        <button style={btn(true)} disabled={guardando} onClick={guardar}>{guardando ? "Guardando…" : "Guardar"}</button>
      </div>
    </Modal>
  );
}

/* ------------------------------ Formulario de factura ------------------------------ */
// Aplica los valores por defecto de una serie (todo sigue siendo editable).
function aplicarSerie(f, serie, economias) {
  const d = SERIES_DEF[serie];
  const hayEco = (id) => economias.some(([k]) => k === id);
  let economia = f.economia;
  if (d.economia && hayEco(d.economia)) economia = d.economia;
  else if (!d.economia && Object.values(SERIES_DEF).some((x) => x.economia && x.economia === f.economia)) economia = ""; // CGB: la elige el usuario
  return {
    ...f,
    serie,
    economia,
    lugarPrestacion: ["", LUGAR_DEFECTO].includes(String(f.lugarPrestacion || "").trim()) ? d.lugar : f.lugarPrestacion,
    retencion: d.retencion ? f.retencion : { ...f.retencion, aplicar: false },
    lineas: f.lineas.map((l) => ({ ...l, iva: d.iva === 0 ? 0 : Number(l.iva) === 0 ? d.iva : l.iva })),
  };
}

function FacturaForm({ inicial, ingresosAcademia, facturas, economias, clientesPrevios, fiscal, seriesCfg, onClose, onGuardarBorrador, onEmitir, onAbrirFiscal }) {
  const [f, setF] = useState(() => {
    const serie = serieDe(inicial);
    const fechaExpedicion = inicial?.fechaExpedicion || hoyISO();
    const base = {
      serie,
      fechaExpedicion,
      lugarPrestacion: SERIES_DEF[serie].lugar,
      economia: SERIES_DEF[serie].economia || "",
      formaPago: "Transferencia",
      observaciones: "",
      clasesCobradas: [],
      ...inicial,
      vencimiento: inicial?.vencimiento || fechaExpedicion,
      retencion: { aplicar: false, porcentaje: RETENCION_DEFECTO, ...(inicial?.retencion || {}) },
      cliente: { ...clienteVacio(), ...(inicial?.cliente || {}) },
      lineas: inicial?.lineas?.length
        ? inicial.lineas.map((l) => {
            const { precioConIVA, ...resto } = l;
            return { ...lineaVacia(), ...resto, precio: "precio" in l ? l.precio : precioBaseDe(l) };
          })
        : [lineaVacia(SERIES_DEF[serie].iva)],
    };
    // Borradores antiguos: incorporar "sustituye a" a las observaciones.
    if (inicial?.sustituyeA && !String(base.observaciones || "").includes(inicial.sustituyeA)) {
      base.observaciones = [base.observaciones, `Esta factura sustituye a la factura simplificada nº ${inicial.sustituyeA}.`].filter(Boolean).join("\n");
    }
    base.serie = seriesDelAnio(anioDeFecha(fechaExpedicion)).includes(serie) ? serie : "CGB";
    return base;
  });
  const [ocupado, setOcupado] = useState(false);
  const [buscaClase, setBuscaClase] = useState("");
  const def = SERIES_DEF[f.serie];
  const seriesPosibles = seriesDelAnio(anioDeFecha(f.fechaExpedicion));
  const calc = useMemo(() => calcularFactura(f.lineas, f.retencion), [f.lineas, f.retencion]);
  // Cobros de Academia y Proshop que esta factura puede cubrir (ya cuentan como ingreso).
  const totalConIVA = r2(calc.base + calc.cuota);
  const cobros = useMemo(() => (f.economia === "academia" ? cobrosParaFactura(f, totalConIVA, ingresosAcademia, facturas) : []), [f, totalConIVA, ingresosAcademia, facturas]);
  const marcadas = cobros.filter((c) => f.clasesCobradas.some((x) => x.id === c.id));
  const cobrado = r2(marcadas.reduce((t, c) => t + c.importe, 0));
  const porIngresar = basePorIngresar(calc.base, totalConIVA, marcadas);
  const sinTildes = (t) => String(t).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const visibles = buscaClase.trim()
    ? cobros.filter((c) => sinTildes(c.concepto).includes(sinTildes(buscaClase.trim()))).slice(0, 30)
    : cobros.filter((c) => c.sugerido || marcadas.includes(c));
  const marcarClase = (c) => setF({ ...f, clasesCobradas: marcadas.includes(c) ? f.clasesCobradas.filter((x) => x.id !== c.id) : [...f.clasesCobradas, c] });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const setSerie = (e) => setF(aplicarSerie(f, e.target.value, economias));
  // Si el vencimiento coincidía con la fecha de expedición, se mueve con ella.
  // Si la serie no existe en el año de la nueva fecha, se pasa a CGB.
  const setFechaExp = (e) => {
    const v = e.target.value;
    let nf = { ...f, fechaExpedicion: v, vencimiento: !f.vencimiento || f.vencimiento === f.fechaExpedicion ? v : f.vencimiento };
    if (v && !seriesDelAnio(anioDeFecha(v)).includes(nf.serie)) nf = aplicarSerie(nf, "CGB", economias);
    setF(nf);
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
    retencion: { aplicar: def.retencion && !!f.retencion.aplicar, porcentaje: Number(f.retencion.porcentaje) || 0 },
    lugarPrestacion: String(f.lugarPrestacion || "").trim(),
    formaPago: f.formaPago,
    observaciones: String(f.observaciones || "").trim(),
    clasesCobradas: marcadas.map(({ id, concepto, fecha, importe }) => ({ id, concepto, fecha, importe })),
  });
  const bloqueoFiscal = faltaFiscal(fiscal);

  const emitir = async () => {
    const d = datos();
    if (bloqueoFiscal) return window.alert("Faltan el NIF o la dirección en los datos fiscales. Complétalos antes de emitir.");
    if (!d.fechaExpedicion) return window.alert("Pon la fecha de expedición.");
    if (!seriesDelAnio(anioDeFecha(d.fechaExpedicion)).includes(d.serie)) return window.alert(`La serie ${d.serie} no existe en ${anioDeFecha(d.fechaExpedicion)}.`);
    if (!d.cliente.nombre) return window.alert("Pon el nombre del cliente.");
    if (!d.cliente.nif) return window.alert("Pon el NIF del cliente (en una factura completa es obligatorio).");
    if (!d.economia) return window.alert("Elige la economía.");
    if (!d.lineas.length || d.lineas.some((l) => !l.concepto || !(l.cantidad > 0))) return window.alert("Cada línea necesita concepto y una cantidad mayor que 0.");
    if (!(calc.base > 0)) return window.alert("La base imponible de la factura debe ser mayor que 0.");
    if (d.retencion.aplicar && !(d.retencion.porcentaje > 0)) return window.alert("Pon el porcentaje de retención IRPF.");
    const sinMarcar = cobros.filter((c) => c.sugerido && !marcadas.includes(c));
    if (!marcadas.length && sinMarcar.length && !window.confirm(`⚠️ Parece que esto ya está cobrado:\n\n${sinMarcar.slice(0, 6).map((c) => `· ${c.concepto}: ${eur(c.importe)}, cobrado el ${fFecha(c.fecha)}`).join("\n")}\n\nSi es lo mismo, pulsa Cancelar y márcalo en «Clases ya cobradas», o se contará dos veces.\n\n¿Seguir sin marcarlo?`)) return;
    if (!window.confirm(`¿Emitir la factura a «${d.cliente.nombre}» por ${eur(calc.total)} (total a pagar)?\n\nSe le asignará el siguiente número de la serie ${d.serie} de ${anioDeFecha(d.fechaExpedicion)}.\n\n${porIngresar <= 0 ? "No se creará ningún ingreso: las clases marcadas ya están cobradas y cuentan en Finanzas." : `Se creará en Finanzas un ingreso de ${eur(porIngresar)} (sin IVA)${marcadas.length ? ", lo que falta por cobrar" : ""}.`}\n\nUna vez emitida no se puede borrar, solo anular.`)) return;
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
        <label style={lbl}>Fecha de expedición<input type="date" style={inp} value={f.fechaExpedicion} onChange={setFechaExp} /></label>
        <label style={{ ...lbl, gridColumn: "2 / 4" }}>Serie
          <select style={inp} value={f.serie} onChange={setSerie}>
            {seriesPosibles.map((id) => <option key={id} value={id}>{SERIES_DEF[id].etiqueta}</option>)}
          </select>
        </label>
        <label style={lbl}>Vencimiento<input type="date" style={inp} value={f.vencimiento} onChange={set("vencimiento")} /></label>
        <div style={{ gridColumn: "1 / -1", fontSize: 12, color: C.soft, marginTop: -4 }}>
          Cabecera: <b>{nombreSerie(f.serie, seriesCfg)}</b>
          {def.exenta ? " · IVA 0 % exento, sin retención" : ""}
          {seriesPosibles.length === 1 ? ` · En ${anioDeFecha(f.fechaExpedicion)} solo existe la serie CGB.` : ""}
        </div>
        <label style={lbl}>Economía
          <select style={inp} value={f.economia} onChange={set("economia")}>
            <option value="">— Elige —</option>
            {economias.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
          </select>
        </label>
        <label style={{ ...lbl, gridColumn: "2 / -1" }}>Lugar de prestación <span style={{ fontWeight: 400 }}>(opcional: déjalo vacío para no mostrarlo)</span>
          <input style={inp} value={f.lugarPrestacion} onChange={set("lugarPrestacion")} />
        </label>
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
              onClick={() => setF({ ...f, lineas: f.lineas.length > 1 ? f.lineas.filter((_, j) => j !== i) : [lineaVacia(def.iva)] })}
            >✕</button>
          </div>
        );
      })}
      <button style={btn(false)} onClick={() => setF({ ...f, lineas: [...f.lineas, lineaVacia(def.iva)] })}>+ Añadir línea</button>

      {f.economia === "academia" && (
        <div style={{ border: `1px solid ${C.border}`, borderRadius: 10, padding: 12, marginTop: 16 }}>
          <div style={{ fontWeight: 700, color: C.ink }}>Clases ya cobradas</div>
          <div style={{ fontSize: 12, color: C.soft, margin: "2px 0 8px" }}>Marca los cobros de Academia o Proshop que corresponden a esta factura: ya cuentan como ingreso y no se sumarán otra vez.</div>
          <input style={inp} value={buscaClase} onChange={(e) => setBuscaClase(e.target.value)} placeholder="Buscar por alumno o clase" />
          <div style={{ maxHeight: 180, overflowY: "auto", marginTop: 6 }}>
            {visibles.map((c) => (
              <label key={c.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 0", fontSize: 13, color: C.ink, cursor: "pointer" }}>
                <input type="checkbox" checked={marcadas.includes(c)} onChange={() => marcarClase(c)} />
                <span style={{ flex: 1 }}>{c.concepto} <span style={{ color: C.soft }}>· cobrado el {fFecha(c.fecha)}</span></span>
                <b>{eur(c.importe)}</b>
              </label>
            ))}
            {!visibles.length && <div style={{ fontSize: 12, color: C.soft, paddingTop: 4 }}>{buscaClase.trim() ? "No hay cobros con ese nombre." : "No hay cobros que coincidan con el cliente o el importe. Búscalo por el alumno."}</div>}
          </div>
          {marcadas.length > 0 && (
            <div style={{ fontSize: 13, marginTop: 8, color: C.ink }}>
              Ya cobrado: <b>{eur(cobrado)}</b> de {eur(totalConIVA)} (IVA incluido). {porIngresar > 0 ? <>Se apuntará solo lo que falta: <b>{eur(porIngresar)}</b> sin IVA.</> : <b>No se sumará ningún ingreso.</b>}
              {cobrado > totalConIVA + 0.02 && <div style={{ color: C.danger, fontWeight: 600 }}>Lo marcado suma más que la factura: revísalo.</div>}
            </div>
          )}
        </div>
      )}

      <div style={{ display: "flex", justifyContent: "space-between", gap: 20, marginTop: 18, flexWrap: "wrap" }}>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, minWidth: 320, alignContent: "start" }}>
          <label style={lbl}>Forma de pago
            <select style={inp} value={f.formaPago} onChange={set("formaPago")}>{FORMAS_PAGO.map((p) => <option key={p}>{p}</option>)}</select>
          </label>
          <div />
          {def.retencion ? (
            <>
              <label style={{ ...lbl, display: "flex", alignItems: "center", gap: 8, color: C.ink }}>
                <input type="checkbox" checked={!!f.retencion.aplicar} onChange={setRet("aplicar")} />
                Aplicar retención IRPF
              </label>
              <label style={{ ...lbl, opacity: f.retencion.aplicar ? 1 : 0.5 }}>Retención (%)
                <input style={inp} type="number" step="0.01" min="0" disabled={!f.retencion.aplicar} value={f.retencion.porcentaje} onChange={setRet("porcentaje")} />
              </label>
            </>
          ) : (
            <div style={{ gridColumn: "1 / -1", fontSize: 12, color: C.soft }}>Serie {f.serie}: sin retención IRPF.</div>
          )}
          <label style={{ ...lbl, gridColumn: "1 / -1" }}>Observaciones
            <textarea style={{ ...inp, minHeight: 60, fontFamily: "inherit" }} value={f.observaciones} onChange={set("observaciones")} />
          </label>
        </div>
        <div style={{ minWidth: 280, fontSize: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between" }}><span>Base imponible</span><span>{eur(calc.base)}</span></div>
          {calc.desglose.map((d) => (
            <div key={d.iva} style={{ display: "flex", justifyContent: "space-between", color: C.soft }}>
              <span>IVA {pct(d.iva)} % (base {eur(d.base)})</span><span>{eur(d.cuota)}</span>
            </div>
          ))}
          {def.retencion && calc.retImporte > 0 && (
            <div style={{ display: "flex", justifyContent: "space-between", color: C.soft }}>
              <span>Retención IRPF {pct(calc.retPct)} %</span><span>−{eur(calc.retImporte)}</span>
            </div>
          )}
          {def.exenta && calc.desglose.some((d) => d.iva === 0) && <div style={{ fontSize: 12, fontStyle: "italic", color: C.ink, marginTop: 4 }}>{MENCION_EXENTA}</div>}
          <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, fontSize: 18, color: C.verde, borderTop: `2px solid ${C.verde}`, marginTop: 6, paddingTop: 6 }}>
            <span>TOTAL A PAGAR</span><span>{eur(def.retencion ? calc.total : r2(calc.base + calc.cuota))}</span>
          </div>
        </div>
      </div>

      <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 20, flexWrap: "wrap" }}>
        <button style={btn(false)} onClick={onClose}>Cancelar</button>
        <button style={btn(false)} onClick={() => abrirDocumento({ ...datos(), estado: "borrador" }, fiscalDeSerie(fiscal, serieDe(f), seriesCfg))}>Vista previa</button>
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
export default function FacturasView({ db, tenantId, economias, ingresosAcademia, transacciones }) {
  const base = `clubes/${tenantId}`;
  const [facturas, setFacturas] = useState([]);
  const [fiscal, setFiscal] = useState(null);
  const [seriesCfg, setSeriesCfg] = useState({});
  const [ultimos, setUltimos] = useState({});
  const [error, setError] = useState("");
  const [editando, setEditando] = useState(null); // null | {} (nueva) | factura borrador
  const [verFiscal, setVerFiscal] = useState(false);
  const [anio, setAnio] = useState(String(new Date().getFullYear()));
  const [serieFiltro, setSerieFiltro] = useState("todas");
  const [eco, setEco] = useState("todas");
  const anioActual = new Date().getFullYear();
  const seriesActuales = seriesDelAnio(anioActual);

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
    const u3 = onSnapshot(
      doc(db, `${base}/finanzas_config`, "series"),
      (s) => setSeriesCfg(s.exists() ? s.data() : {}),
      (e) => setError("No se puede leer la configuración de series: " + (e?.message || e))
    );
    const uCont = seriesDelAnio(anioActual).map((serie) =>
      onSnapshot(
        doc(db, `${base}/finanzas_config`, `contador-${serie}-${anioActual}`),
        (s) => setUltimos((u) => ({ ...u, [serie]: s.exists() ? Number(s.data().ultimo) || 0 : 0 })),
        (e) => setError(`No se puede leer el contador ${serie}: ` + (e?.message || e))
      )
    );
    return () => { u1(); u2(); u3(); uCont.forEach((u) => u()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
        .filter((f) => (anio === "todos" || anioDe(f) === anio) && (serieFiltro === "todas" || serieDe(f) === serieFiltro) && (eco === "todas" || f.economia === eco))
        .map((f) => ({ ...f, calc: calcularFactura(f.lineas, f.retencion) }))
        .sort((a, b) => {
          // Borradores arriba; luego por fecha y número, de más reciente a más antigua.
          if ((a.estado === "borrador") !== (b.estado === "borrador")) return a.estado === "borrador" ? -1 : 1;
          return (
            String(b.fechaExpedicion || "").localeCompare(String(a.fechaExpedicion || "")) ||
            String(b.numero || "").localeCompare(String(a.numero || ""))
          );
        }),
    [facturas, anio, serieFiltro, eco]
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

  // Facturas de Academia ya emitidas cuyo ingreso podría estar repetido (solo aviso: no se toca nada).
  const porRevisar = useMemo(() => {
    const ids = new Set((transacciones || []).map((t) => t.id));
    return facturas
      .filter((f) => f.estado === "emitida" && f.economia === "academia" && !(f.clasesCobradas || []).length && ids.has(`factura-${f.id}`))
      .map((f) => {
        const c = calcularFactura(f.lineas, f.retencion);
        return { f, cobros: cobrosParaFactura(f, r2(c.base + c.cuota), ingresosAcademia, facturas).filter((x) => x.sugerido) };
      })
      .filter((x) => x.cobros.length);
  }, [facturas, transacciones, ingresosAcademia]);

  /* ---------- Acciones ---------- */
  const leerContador = async (serie, anioC) => {
    const s = await getDoc(doc(db, `${base}/finanzas_config`, `contador-${serie}-${anioC}`));
    return s.exists() ? Number(s.data().ultimo) || 0 : 0;
  };
  const guardarContador = (serie, ultimo, anioC) =>
    setDoc(doc(db, `${base}/finanzas_config`, `contador-${serie}-${anioC}`), { ultimo, serie, anio: anioC, actualizadoEn: serverTimestamp() }, { merge: true });
  const guardarSeries = (datos) => setDoc(doc(db, `${base}/finanzas_config`, "series"), { ...datos, actualizadoEn: serverTimestamp() }, { merge: true });
  const guardarFiscal = (datos) => setDoc(doc(db, `${base}/proshop_config`, "fiscal"), { ...datos, actualizadoEn: serverTimestamp() }, { merge: true });

  const guardarBorrador = async (datos, id) => {
    if (id) await updateDoc(doc(db, `${base}/finanzas_facturas`, id), { ...datos, estado: "borrador" });
    else await addDoc(collection(db, `${base}/finanzas_facturas`), { ...datos, numero: null, estado: "borrador", creadoEn: serverTimestamp() });
  };

  const emitir = async (datos, id) => {
    if (faltaFiscal(fiscal)) throw new Error("faltan el NIF o la dirección del emisor");
    const serie = serieDe(datos);
    const anioNum = anioDeFecha(datos.fechaExpedicion);
    if (!seriesDelAnio(anioNum).includes(serie)) throw new Error(`la serie ${serie} no existe en ${anioNum}`);

    // 1) Guardar como borrador (si es nueva, para tener su id).
    let facId = id;
    if (facId) await updateDoc(doc(db, `${base}/finanzas_facturas`, facId), { ...datos, estado: "borrador" });
    else facId = (await addDoc(collection(db, `${base}/finanzas_facturas`), { ...datos, numero: null, estado: "borrador", creadoEn: serverTimestamp() })).id;

    // 2) Número de su serie y año (transacción: nunca se repite).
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
    const baseIngreso = eco === "academia" ? basePorIngresar(c.base, r2(c.base + c.cuota), datos.clasesCobradas) : c.base;
    if (baseIngreso <= 0) {
      window.alert(`Factura ${numero} emitida.\n\nNo se ha sumado ningún ingreso: esas clases ya estaban cobradas.`);
      return;
    }
    const categoria = eco === "academia" ? "Clases" : eco === "proshop" ? "Proshop" : eco === "piso" ? "Alquiler de larga duración" : "Otros ingresos";
    try {
      await setDoc(doc(db, `${base}/finanzas_transacciones`, `factura-${facId}`), {
        type: "income",
        category: categoria,
        subcategory: "",
        proveedor: "",
        description: `Factura ${numero} · ${datos.cliente.nombre}`,
        activity: eco === "academia" ? "Academia" : eco === "proshop" ? "Pro Shop" : eco === "piso" ? "Piso de Burgos" : "",
        amount: baseIngreso.toFixed(2),
        base_amount: null,
        iva_amount: null,
        iva_type: "",
        factura_base: c.base.toFixed(2),
        factura_iva: c.cuota.toFixed(2),
        factura_retencion: c.retImporte.toFixed(2),
        factura_total: c.total.toFixed(2),
        irpf_deductible: "no",
        date: new Date(datos.fechaExpedicion + "T12:00:00").toISOString(),
        entidad: eco === "club" ? "club" : "jmcf",
        negocio: eco === "club" ? null : eco,
        metodo_pago: eco === "club" ? "" : datos.formaPago || "",
        origen: "factura",
        factura_id: facId,
        factura_numero: numero,
        factura_serie: serie,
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
    if (f.economia === "academia" && (f.clasesCobradas || []).length) {
      const c = calcularFactura(f.lineas, f.retencion);
      if (basePorIngresar(c.base, r2(c.base + c.cuota), f.clasesCobradas) <= 0) return; // no creó ingreso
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
    const cab = ["Número", "Fecha expedición", "Vencimiento", "Serie", "Cliente", "NIF cliente", "Economía", "Base", "IVA", "Retención IRPF", "Total a pagar", "Forma de pago", "Observaciones", "Estado"];
    const filas = lista.map((f) =>
      [q(f.numero || ""), q(fFecha(f.fechaExpedicion)), q(fFecha(f.vencimiento)), q(serieDe(f)), q(f.cliente?.nombre), q(f.cliente?.nif), q(nombreEco(f.economia)), num(f.calc.base), num(f.calc.cuota), num(f.calc.retImporte), num(f.calc.total), q(f.formaPago), q(f.observaciones), q(f.estado)].join(sep)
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
            Próxima en {anioActual}: {seriesActuales.map((s) => numeroSerie(s, (ultimos[s] || 0) + 1, anioActual)).join(" · ")}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button style={btn(false)} onClick={() => setVerFiscal(true)}>Datos fiscales</button>
          <button style={btn(false)} onClick={exportarCSV} disabled={!lista.length}>Exportar CSV</button>
          <button style={btn(true)} onClick={() => setEditando({})}>+ Nueva factura</button>
        </div>
      </div>

      {error && <div style={{ background: C.dangerBg, color: C.danger, padding: "10px 12px", borderRadius: 8, fontSize: 13, marginBottom: 12 }}>{error}</div>}
      {porRevisar.length > 0 && (
        <details style={{ background: "#FFF6E0", color: "#7A5A12", padding: "10px 12px", borderRadius: 8, fontSize: 13, marginBottom: 12 }}>
          <summary style={{ cursor: "pointer", fontWeight: 700 }}>{porRevisar.length === 1 ? "Una factura de Academia podría estar contada dos veces" : `${porRevisar.length} facturas de Academia podrían estar contadas dos veces`}</summary>
          {porRevisar.map(({ f, cobros }) => (
            <div key={f.id} style={{ marginTop: 8 }}>
              <b>{f.numero}</b> · {f.cliente?.nombre} · {fFecha(f.fechaExpedicion)}
              {cobros.slice(0, 5).map((c) => <div key={c.id} style={{ paddingLeft: 12 }}>· {c.concepto}: {eur(c.importe)}, cobrado el {fFecha(c.fecha)}</div>)}
            </div>
          ))}
          <div style={{ marginTop: 8 }}>Si es lo mismo, borra en Transacciones el ingreso «Factura…». La factura no cambia.</div>
        </details>
      )}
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
          <select style={{ ...inp, width: 150 }} value={serieFiltro} onChange={(e) => setSerieFiltro(e.target.value)}>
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
              <th style={th}>Número</th><th style={th}>Fecha</th><th style={th}>Serie</th><th style={th}>Cliente</th><th style={th}>Economía</th>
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
                  <td style={{ ...td, fontWeight: 700, whiteSpace: "nowrap" }}>{f.numero || <span style={{ color: C.soft, fontWeight: 400 }}>—</span>}</td>
                  <td style={{ ...td, whiteSpace: "nowrap" }}>{fFecha(f.fechaExpedicion)}</td>
                  <td style={{ ...td, whiteSpace: "nowrap" }}>{serieDe(f)}</td>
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
          ingresosAcademia={ingresosAcademia}
          facturas={facturas}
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
        <DatosFiscalesModal
          fiscal={fiscal || {}}
          seriesCfg={seriesCfg}
          leerContador={leerContador}
          onClose={() => setVerFiscal(false)}
          onGuardar={guardarFiscal}
          onGuardarSeries={guardarSeries}
          onGuardarContador={guardarContador}
        />
      )}
    </div>
  );
}
