import React, { useState } from "react";
import { doc, getDoc, setDoc, serverTimestamp } from "firebase/firestore";
import { ref, uploadBytes, deleteObject } from "firebase/storage";
import { Upload, X, FileText } from "lucide-react";
import { db, auth, storage, leerTicketIA } from "./firebase";
import { prepararFoto, abrirPdf, recortarTexto, fotoDePdf, leerTextoSinIA, leerConReintento, aNumero } from "./lectorTickets";
import { facturaDatos, facturaId, facturaATransaccion } from "./facturasIngreso";
import { RECIBO_TIPOS, reciboParsear, reciboFecha, reciboId, reciboCuentaComoIngreso, reciboInvitadosEnVentas, reciboParecidas, reciboATransaccion, mismoPagador } from "./recibos";

const idDe = (r) => (r.clase === "factura" ? facturaId(r) : reciboId(r));

// Lo que saca el lector de tickets de una factura (importe con IVA, base, IVA, fecha). null si no responde.
async function leerFactura(envio) {
  const d = await leerConReintento(leerTicketIA, envio);
  const iva = aNumero(d?.ivaPct);
  return { importe: aNumero(d?.importeTotal), base: aNumero(d?.importeBase), ivaPct: iva != null && iva > 0 && iva < 1 ? Math.round(iva * 100) : iva, fecha: d?.fecha, descripcion: d?.descripcion, proveedor: d?.proveedor };
}

// Abre el archivo y decide si es un recibo o una factura. Lo que no se puede leer se devuelve vacío para rellenarlo a mano.
async function leerArchivo(file) {
  let texto = "", foto = null, fechaHoja = "";
  if (/\.xlsx?$/i.test(file.name)) {
    const XLSX = await import("xlsx");
    const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
    for (const n of wb.SheetNames) {
      const filas = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: "" });
      const r = reciboParsear(filas);
      if (r) return r;
      fechaHoja = fechaHoja || reciboFecha(filas);
      // raw:false = tal como se ve en la hoja (fechas e importes con su formato)
      const t = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: "", raw: false, dateNF: "dd/mm/yyyy" })
        .map((f) => f.map((v) => String(v).replace(/\s+/g, " ").trim()).filter(Boolean).join("  ")).filter(Boolean).join("\n");
      if (t.length > texto.length) texto = t;
    }
  } else if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
    pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/legacy/build/pdf.worker.min.mjs", import.meta.url).toString();
    const pdf = await pdfjsLib.getDocument({ data: await file.arrayBuffer() }).promise;
    texto = await abrirPdf(pdf);
    const r = /recib\w+ la cantidad/i.test(texto) ? reciboParsear(texto.split("\n").map((l) => l.split(/\s{2,}/))) : null;
    if (r) return r;
    if (texto.length < 40) { texto = ""; foto = await fotoDePdf(pdf); }
  } else {
    foto = await prepararFoto(file);
  }
  let leido = null;
  try { leido = await leerFactura(foto || { texto: recortarTexto(texto) }); } catch (e) { console.warn("Lector de facturas:", e); }
  if (texto && leido?.importe == null) {
    const s = leerTextoSinIA(texto);
    leido = { ...(leido || {}), importe: s.importeTotal, fecha: leido?.fecha || s.fecha };
  }
  if (fechaHoja) leido = { ...(leido || {}), fecha: fechaHoja };
  if (!leido && !texto) return null;
  return facturaDatos({ texto, nombre: file.name, leido });
}

// Sube los ingresos del club que tienen recibo o factura (torneos, patrocinios, alquileres…), varios a la vez.
// Se leen Excel, PDF y fotos, y todo se revisa antes de guardar.
// Cada uno se identifica por su número y año: subirlo otra vez no lo duplica.
export default function RecibosIngresos({ theme, fmtEUR, tenantId, transacciones, aFecha }) {
  const [abierto, setAbierto] = useState(false);
  const [recibos, setRecibos] = useState([]);
  const [leyendo, setLeyendo] = useState(false);
  const [progreso, setProgreso] = useState("");
  const [error, setError] = useState("");
  const [hecho, setHecho] = useState(null);

  const cerrar = () => { if (progreso) return; setAbierto(false); setRecibos([]); setError(""); setHecho(null); };
  const existente = (r) => (r.numero && (r.clase === "factura" ? r.fecha : r.anio) ? transacciones.find((t) => t.id === idDe(r)) : null);

  // Un recibo y una factura del mismo cobro en la misma tanda: mismo importe, mismo pagador y fechas cercanas.
  const gemelo = (a, b) => a.clase !== b.clase && a.importe > 0 && a.importe === b.importe && !!a.fecha && !!b.fecha
    && Math.abs(Date.parse(a.fecha) - Date.parse(b.fecha)) < 60 * 86400000 && mismoPagador(a.pagador, b.pagador);

  const leer = async (lista) => {
    const files = [...(lista || [])];
    if (!files.length) return;
    setLeyendo(true); setError(""); setHecho(null);
    const cacheVentas = {};
    const ventasMes = async (ym) => {
      if (!(ym in cacheVentas)) {
        const s = await getDoc(doc(db, `clubes/${tenantId}/ventas_gcr`, ym));
        cacheVentas[ym] = s.exists() ? s.data().lineas || [] : [];
      }
      return cacheVentas[ym];
    };
    const nuevos = [];
    for (const [i, file] of files.entries()) {
      let r = null;
      try { r = await leerArchivo(file); } catch (e) { console.warn("Archivo no leído:", file.name, e); }
      const leido = !!r;
      r = r || { clase: /recibo/i.test(file.name) ? "recibo" : "factura", numero: null, anio: new Date().getFullYear(), fecha: "", pagador: "", concepto: "", importe: null, tipo: "Otros ingresos", formaCobro: "", noCuadra: null, invitados: null };
      r.yaEnVentas = 0;
      let ventasSinMirar = false;
      if (r.invitados && r.fecha) {
        try { r.yaEnVentas = reciboInvitadosEnVentas(r, await ventasMes(r.fecha.slice(0, 7))); } catch (e) { ventasSinMirar = true; }
      }
      // Lo que ya está subido, o parece apuntado de otra forma, sale desmarcado: lo decide José.
      nuevos.push({ ...r, clave: `${Date.now()}-${i}`, file, leido, ventasSinMirar, incluir: !r.otroEmisor && !existente(r) && reciboParecidas(r, transacciones, aFecha).length === 0 && !nuevos.concat(recibos).some((x) => gemelo(r, x)) });
    }
    setRecibos((prev) => [...prev, ...nuevos].sort((a, b) => (a.anio || 0) - (b.anio || 0) || (a.numero || 9999) - (b.numero || 9999)));
    setLeyendo(false);
  };

  const titulo = (r) => (r.clase === "factura" ? `Factura ${r.numero || "sin número"}` : r.numero ? `Recibo ${r.numero}/${r.anio}` : "Recibo sin número");
  const cambiar = (clave, campos) => setRecibos((arr) => arr.map((r) => (r.clave === clave ? { ...r, ...campos } : r)));

  const falta = (r) => {
    if (r.clase === "factura") {
      if (!String(r.numero || "").trim()) return "Falta el número de factura.";
    } else if (!(Number.isInteger(r.numero) && r.numero > 0)) return "Falta el número de recibo.";
    else if (!(r.anio > 2000)) return "Falta el año del recibo.";
    if (!/^2\d{3}-\d{2}-\d{2}$/.test(r.fecha)) return "Falta la fecha.";
    if (!r.pagador.trim()) return "Falta quién paga.";
    if (!(r.clase === "factura" ? r.importe : r.importe > 0)) return "Falta el importe.";
    if (r.yaEnVentas < 0 || (r.yaEnVentas > 0 && reciboCuentaComoIngreso(r) <= 0)) return "Lo ya registrado en ventas tiene que ser menor que el importe.";
    if (recibos.some((x) => x.clave !== r.clave && x.incluir && x.numero && x.fecha && idDe(x) === idDe(r))) return "Hay otro con el mismo número en esta lista.";
    return "";
  };
  const marcados = recibos.filter((r) => r.incluir);
  const conFallo = marcados.filter(falta).length;
  const total = marcados.reduce((s, r) => s + (reciboCuentaComoIngreso(r) || 0), 0);

  const guardar = async () => {
    setError("");
    const uid = auth.currentUser?.uid;
    const sinArchivo = [];
    const guardados = new Set();
    let suma = 0;
    try {
      for (const [i, r] of marcados.entries()) {
        setProgreso(`Guardando ${i + 1} de ${marcados.length}…`);
        const previo = existente(r);
        const datos = r.clase === "factura" ? facturaATransaccion(r) : reciboATransaccion(r);
        try {
          const path = `clubes/${tenantId}/finanzas/tickets/${uid}/${Date.now()}_${r.file.name.replace(/[^\w.-]+/g, "_")}`;
          await uploadBytes(ref(storage, path), r.file, r.file.type ? { contentType: r.file.type } : undefined);
          datos.ticket_path = path;
          datos.ticket_nombre = r.file.name;
        } catch (e) {
          console.warn("Archivo del recibo no guardado:", e);
          sinArchivo.push(titulo(r));
        }
        await setDoc(doc(db, `clubes/${tenantId}/finanzas_transacciones`, idDe(r)), previo ? { ...datos, editado_en: Date.now() } : { ...datos, created_at: serverTimestamp() }, { merge: true });
        if (previo?.ticket_path && datos.ticket_path) deleteObject(ref(storage, previo.ticket_path)).catch(() => {});
        guardados.add(r.clave);
        suma += Number(datos.amount);
      }
      setHecho({ n: guardados.size, suma, sinArchivo });
      setRecibos([]);
    } catch (e) {
      setRecibos((arr) => arr.filter((r) => !guardados.has(r.clave)));
      setError(`${guardados.size ? `Se han guardado ${guardados.size}. ` : ""}No se ha podido guardar el resto: ${e?.message || e}`);
    }
    setProgreso("");
  };

  const campo = { width: "100%", padding: "6px 8px", borderRadius: 7, border: `1px solid ${theme.border}`, fontSize: 13, marginTop: 3, color: theme.ink, background: "#fff", boxSizing: "border-box" };
  const etq = { fontSize: 11.5, fontWeight: 600, color: theme.inkSoft, display: "block" };
  const nota = (color, fondo, texto) => <div style={{ background: fondo, color, borderRadius: 8, padding: "7px 10px", fontSize: 12.5, marginTop: 8 }}>{texto}</div>;
  const num = (v) => (v === "" ? null : Number(v));

  return (
    <>
      <button onClick={() => setAbierto(true)} className="rounded-md" style={{ display: "flex", alignItems: "center", gap: 6, background: "#fff", color: theme.success, border: `1px solid ${theme.success}`, padding: "8px 14px", fontWeight: 600, cursor: "pointer" }}>
        <Upload size={16} /> Subir recibos y facturas de ingresos
      </button>

      {abierto && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(28,43,34,0.35)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 60 }}>
          <div className="shadow-lg rounded-2xl" style={{ background: theme.surface, padding: 24, width: 760, maxWidth: "94vw", maxHeight: "90vh", overflow: "auto" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <div style={{ fontWeight: 700, fontSize: 16, color: theme.ink }}>Subir recibos y facturas de ingresos del club</div>
              <button type="button" onClick={cerrar} aria-label="Cerrar" style={{ border: "none", background: "none", cursor: "pointer" }}><X size={18} /></button>
            </div>

            {hecho && (
              <>
                {nota(theme.success, "#E7F3EB", `Listo: ${hecho.n} ${hecho.n === 1 ? "ingreso guardado" : "ingresos guardados"}, ${fmtEUR(hecho.suma)} de ingresos del club.`)}
                {hecho.sinArchivo.length > 0 && nota(theme.danger, "#FBEAE5", `El ingreso está guardado, pero sin el archivo adjunto: ${hecho.sinArchivo.join(", ")}. Vuelve a subirlos para adjuntarlo.`)}
                <div style={{ height: 12 }} />
              </>
            )}

            {!progreso && (
              <label style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 8, border: `2px dashed ${theme.border}`, borderRadius: 12, padding: recibos.length ? "12px 16px" : "32px 16px", cursor: "pointer", textAlign: "center" }}>
                <Upload size={recibos.length ? 18 : 28} color={theme.accent} />
                <span style={{ fontSize: 13, color: theme.inkSoft }}>
                  {leyendo ? "Leyendo los archivos… Las facturas tardan unos segundos cada una." : recibos.length ? "Añadir más" : "Elige uno o varios archivos a la vez: recibos y facturas que emite el club, en Excel, PDF o foto. Se leen solos y los revisas antes de guardar."}
                </span>
                <input type="file" multiple accept=".xlsx,.xls,.pdf,image/*" disabled={leyendo} style={{ display: "none" }} onChange={(e) => { leer(e.target.files); e.target.value = ""; }} />
              </label>
            )}

            {recibos.map((r) => {
              const ya = existente(r);
              const parecidas = ya ? [] : reciboParecidas(r, transacciones, aFecha);
              const fallo = r.incluir ? falta(r) : "";
              return (
                <div key={r.clave} style={{ border: `1px solid ${fallo ? theme.danger : theme.border}`, borderRadius: 12, padding: 12, marginTop: 12, opacity: r.incluir ? 1 : 0.75 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
                    <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, fontSize: 14, color: theme.ink, cursor: "pointer" }}>
                      <input type="checkbox" checked={r.incluir} disabled={!!progreso} onChange={(e) => cambiar(r.clave, { incluir: e.target.checked })} />
                      {titulo(r)}
                    </label>
                    <span style={{ fontSize: 12, color: theme.inkSoft, display: "flex", alignItems: "center", gap: 4, overflowWrap: "anywhere" }}><FileText size={13} /> {r.file.name}</span>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(135px, 1fr))", gap: 8 }}>
                    <label style={etq}>Documento
                      <select style={campo} value={r.clase} onChange={(e) => cambiar(r.clave, e.target.value === "factura" ? { clase: "factura", numero: r.numero == null ? "" : `${r.numero}` } : { clase: "recibo", numero: parseInt(r.numero, 10) || null, anio: r.anio || Number(String(r.fecha).slice(0, 4)) || new Date().getFullYear() })}>
                        <option value="recibo">Recibo</option><option value="factura">Factura</option>
                      </select>
                    </label>
                    {r.clase === "factura"
                      ? <label style={etq}>Nº de factura<input style={campo} value={r.numero ?? ""} onChange={(e) => cambiar(r.clave, { numero: e.target.value })} /></label>
                      : <>
                          <label style={etq}>Nº de recibo<input style={campo} type="number" min="1" value={r.numero ?? ""} onChange={(e) => cambiar(r.clave, { numero: num(e.target.value) })} /></label>
                          <label style={etq}>Año del recibo<input style={campo} type="number" value={r.anio ?? ""} onChange={(e) => cambiar(r.clave, { anio: num(e.target.value) })} /></label>
                        </>}
                    <label style={etq}>Fecha<input style={campo} type="date" value={r.fecha} onChange={(e) => cambiar(r.clave, { fecha: e.target.value })} /></label>
                    <label style={etq}>Tipo de ingreso
                      <select style={campo} value={r.tipo} onChange={(e) => cambiar(r.clave, { tipo: e.target.value })}>{RECIBO_TIPOS.map(([t]) => <option key={t} value={t}>{t}</option>)}</select>
                    </label>
                    <label style={etq}>{r.clase === "factura" ? "Total con IVA (€)" : "Importe del recibo (€)"}<input style={campo} type="number" step="0.01" value={r.importe ?? ""} onChange={(e) => cambiar(r.clave, { importe: num(e.target.value) })} /></label>
                    {r.clase === "factura" && <label style={etq}>Base sin IVA (€)<input style={campo} type="number" step="0.01" value={r.base ?? ""} placeholder="Opcional" onChange={(e) => cambiar(r.clave, { base: num(e.target.value) })} /></label>}
                    {r.clase === "factura" && <label style={etq}>IVA %<input style={campo} type="number" value={r.ivaPct ?? ""} placeholder="Opcional" onChange={(e) => cambiar(r.clave, { ivaPct: num(e.target.value) })} /></label>}
                    <label style={etq}>Ya registrado en ventas (€)<input style={campo} type="number" step="0.01" min="0" value={r.yaEnVentas || ""} placeholder="0" onChange={(e) => cambiar(r.clave, { yaEnVentas: num(e.target.value) || 0 })} /></label>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: 8, marginTop: 8 }}>
                    <label style={etq}>Quién paga<input style={campo} value={r.pagador} onChange={(e) => cambiar(r.clave, { pagador: e.target.value })} /></label>
                    <label style={etq}>Concepto<input style={campo} value={r.concepto} onChange={(e) => cambiar(r.clave, { concepto: e.target.value })} /></label>
                  </div>
                  <div style={{ fontSize: 13, color: theme.ink, marginTop: 8 }}>Cuenta como ingreso: <b style={{ color: theme.success }}>{fmtEUR(reciboCuentaComoIngreso(r))}</b></div>
                  {!r.leido && nota("#7A5B14", "#FBF3E0", "No se han podido leer los datos de este archivo: rellénalos a mano. El archivo quedará adjunto.")}
                  {r.otroEmisor && nota(theme.danger, "#FBEAE5", "Esta factura no parece emitida por el club: el primer CIF que aparece no es el suyo. Si es un gasto o una factura tuya, no la guardes aquí. Márcala solo si es un ingreso del club.")}
                  {r.clase === "factura" && r.base != null && r.ivaPct != null && r.importe != null && Math.abs(r.base * (1 + r.ivaPct / 100) - r.importe) > 0.05 && nota("#7A5B14", "#FBF3E0", "La base y el IVA no cuadran con el total. Revísalos.")}
                  {r.puedeEstarEnVentas && !r.yaEnVentas && nota("#7A5B14", "#FBF3E0", "Menciona green fees, buggies, cuotas o bolas. Si ya se cobró por Golf Manager, pon ese importe en «Ya registrado en ventas» para no contarlo dos veces.")}
                  {recibos.some((x) => x.clave !== r.clave && gemelo(r, x)) && nota("#7A5B14", "#FBF3E0", "En esta lista hay un recibo y una factura del mismo pagador y el mismo importe. Si son el mismo cobro, marca solo uno.")}
                  {r.noCuadra != null && nota(theme.danger, "#FBEAE5", `El importe en letra (${fmtEUR(r.noCuadra)}) no coincide con el importe en cifra. Revísalo.`)}
                  {r.invitados && (r.yaEnVentas > 0
                    ? nota("#7A5B14", "#FBF3E0", `Los ${r.invitados.n} invitados (${fmtEUR(r.invitados.importe)}) ya están cobrados en las ventas de Golf Manager. Se descuentan para no contarlos dos veces.`)
                    : nota("#7A5B14", "#FBF3E0", `Incluye ${r.invitados.n} invitados (${fmtEUR(r.invitados.importe)}). ${r.ventasSinMirar ? "No se han podido consultar las ventas" : "No aparecen cobrados por ese importe en las ventas"}, así que se cuenta todo. Si ya los registraste en Golf Manager, pon el importe en «Ya registrado en ventas».`))}
                  {ya && nota("#7A5B14", "#FBF3E0", `${r.clase === "factura" ? "Esta factura" : "Este recibo"} ya está en la app (${ya.proveedor || "sin nombre"}, ${fmtEUR(ya.amount)}). Marca la casilla solo si quieres sustituir los datos.`)}
                  {parecidas.length > 0 && nota("#7A5B14", "#FBF3E0", `Puede que ya esté apuntado: ${parecidas.slice(0, 3).map((t) => `${aFecha(t.date).toLocaleDateString("es-ES")} · ${t.category} · ${t.description || t.proveedor || "sin descripción"} · ${fmtEUR(t.amount)}`).join(" / ")}. Márcalo solo si es otro ingreso.`)}
                  {fallo && nota(theme.danger, "#FBEAE5", fallo)}
                </div>
              );
            })}

            {recibos.length > 0 && (
              <div style={{ display: "flex", justifyContent: "flex-end", alignItems: "center", gap: 12, flexWrap: "wrap", marginTop: 14 }}>
                <span style={{ fontSize: 13, color: theme.inkSoft }}>{progreso || `${marcados.length} de ${recibos.length} marcados · ${fmtEUR(total)}`}</span>
                <button onClick={guardar} disabled={!!progreso || leyendo || !marcados.length || conFallo > 0}
                  style={{ background: theme.accent, color: "#fff", border: "none", borderRadius: 8, padding: "9px 16px", fontWeight: 600, cursor: "pointer", opacity: progreso || leyendo || !marcados.length || conFallo ? 0.5 : 1 }}>
                  Guardar como ingresos
                </button>
              </div>
            )}
            {error && nota(theme.danger, "#FBEAE5", error)}
          </div>
        </div>
      )}
    </>
  );
}
