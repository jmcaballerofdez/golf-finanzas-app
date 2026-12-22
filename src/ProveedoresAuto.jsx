import React, { useEffect, useState } from "react";
import { X, Download } from "lucide-react";
import { proveedoresExcel } from "./firebase";

/* Excel de proveedores del club, que llega solo desde un ordenador del club (golf-functions/functions/proveedores.js).
   Aquí se ve cuándo llegó, se resuelven las dudas y se descarga el instalador. Solo superadmin. */
const DIAS_SIN_NOTICIAS = 4; // un puente normal no debe dar la alarma
const cuando = (ms) => (ms ? new Date(ms).toLocaleString("es-ES", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "nunca");
const dia = (iso) => String(iso || "").split("-").reverse().join("/");
const MOTIVOS = {
  duplicada: "Está repetida en el Excel", futura: "Tiene fecha futura", otro_anio: "Es de otro año", sin_cuenta: "No tiene cuenta contable",
  correccion: "Puede ser una corrección de una factura que ya está",
};
const FRENOS = {
  primera: "Es el primer envío. Comprueba el resumen antes de apuntarlo.",
  muchas_nuevas: "Han llegado muchas facturas nuevas de golpe.",
  muchas_correcciones: "Han cambiado muchas facturas de golpe.",
  faltan_muchas: "Faltan muchas facturas que antes estaban. Puede ser otro archivo.",
};

export default function ProveedoresAuto({ theme, fmtEUR, cuentas }) {
  const [e, setE] = useState(null);
  const [abierto, setAbierto] = useState(false);
  const [ocupado, setOcupado] = useState("");
  const [error, setError] = useState("");
  const [elegido, setElegido] = useState({});

  // Si la función aún no está publicada, no se enseña nada.
  useEffect(() => {
    let vivo = true;
    proveedoresExcel({ accion: "estado" }).then((r) => vivo && setE(r.data)).catch((x) => console.warn("Excel de proveedores:", x?.code));
    return () => { vivo = false; };
  }, []);
  if (!e) return null;

  const pedir = async (id, datos) => {
    setError(""); setOcupado(id);
    try { const r = await proveedoresExcel(datos); if (r.data?.contacto !== undefined) setE(r.data); return r.data; }
    catch (x) { setError(x?.code === "functions/internal" ? "No se ha podido hacer. Prueba otra vez en un minuto." : x?.message || "No se ha podido hacer."); return null; }
    finally { setOcupado(""); }
  };
  const instalador = async () => {
    if (e.conectado && !window.confirm("Ya hay un ordenador conectado. Si descargas otro instalador, el anterior dejará de enviar el Excel.\n\n¿Seguir?")) return;
    const r = await pedir("inst", { accion: "instalador" });
    if (!r?.cmd) return;
    const url = URL.createObjectURL(new Blob([r.cmd], { type: "application/octet-stream" }));
    const a = document.createElement("a");
    a.href = url; a.download = "Instalar envio Excel proveedores.cmd"; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    pedir("estado", { accion: "estado" });
  };
  const desconectar = () => window.confirm("El ordenador del club dejará de enviar el Excel. Lo que ya está apuntado se queda.\n\n¿Desconectar?") && pedir("des", { accion: "desconectar" });

  const pend = e.pendientes || [], faltan = e.desaparecidas || [], ret = e.retenido;
  const callado = e.conectado && e.contacto && Date.now() - e.contacto > DIAS_SIN_NOTICIAS * 86400000;
  const problema = e.problema ? "El ordenador del club no encuentra el Excel" : e.error ? "El último Excel no se ha podido leer" : callado ? `Sin noticias del ordenador del club desde el ${cuando(e.contacto)}` : "";
  const dudas = ret ? 1 : (e.nPendientes || 0) + (e.nDesaparecidas || 0);
  const texto = !e.conectado ? "Excel automático: sin conectar"
    : problema || (ret ? "Hay un envío del Excel esperando tu visto bueno" : dudas ? `${dudas} por revisar` : e.leidoEn ? `Excel al día · visto el ${cuando(e.contacto)}` : "Esperando el primer envío");

  const boton = (principal) => ({ background: principal ? theme.accent : "#fff", color: principal ? "#fff" : theme.ink, border: principal ? "none" : `1px solid ${theme.border}`, borderRadius: 8, padding: "7px 12px", fontWeight: 600, fontSize: 12.5, cursor: "pointer" });
  const caja = { border: `1px solid ${theme.border}`, borderRadius: 10, padding: 12, marginTop: 8 };
  const linea = (x) => (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 13 }}>
      <div><b>{x.proveedor}</b> · {dia(x.fecha)}{x.factura ? ` · nº ${x.factura}` : ""}<div style={{ color: theme.inkSoft }}>{x.concepto}</div></div>
      <b style={{ whiteSpace: "nowrap" }}>{fmtEUR(x.importe)}</b>
    </div>
  );
  const titulo = (t, ayuda) => <div style={{ marginTop: 18 }}><div style={{ fontWeight: 700, fontSize: 14 }}>{t}</div>{ayuda && <div style={{ fontSize: 12.5, color: theme.inkSoft }}>{ayuda}</div>}</div>;

  return (
    <>
      <button type="button" onClick={() => setAbierto(true)} className="rounded-md"
        style={{ display: "flex", alignItems: "center", gap: 6, background: "#fff", color: problema ? theme.danger : dudas ? theme.warn : theme.pine, border: `1px solid ${problema ? theme.danger : dudas ? theme.warn : theme.border}`, padding: "8px 14px", fontWeight: 600, cursor: "pointer" }}>
        {(problema || dudas > 0) && "⚠️ "}{texto}
      </button>
      {abierto && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(28,43,34,0.35)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 60 }}>
          <div className="shadow-lg rounded-2xl" style={{ background: theme.surface, color: theme.ink, padding: 24, width: 720, maxWidth: "94vw", maxHeight: "90vh", overflow: "auto", textAlign: "left" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <div style={{ fontWeight: 700, fontSize: 16 }}>Excel de proveedores automático</div>
              <button type="button" aria-label="Cerrar" onClick={() => setAbierto(false)} style={{ border: "none", background: "none", cursor: "pointer" }}><X size={18} /></button>
            </div>
            <div style={{ fontSize: 13, color: theme.inkSoft, marginTop: 6 }}>
              {!e.conectado ? "Ningún ordenador está enviando el Excel."
                : e.leidoEn ? <>«{e.archivo}» · {(e.anios || []).join(" y ")} · {e.filas} facturas.<br />Último Excel recibido: {cuando(e.leidoEn)}. Último aviso del ordenador: {cuando(e.contacto)}.</>
                  : "El instalador está descargado. Falta el primer envío desde el ordenador del club."}
            </div>
            {problema && <div style={{ background: "#FBEAE5", color: theme.danger, padding: 10, borderRadius: 10, fontSize: 13, marginTop: 10 }}>{problema}.{e.error ? ` ${e.error}` : ""} {e.problema ? "Puede que lo hayan movido, que tenga otro nombre o que no haya red." : callado ? "Comprueba que está encendido y con la sesión iniciada." : ""}</div>}
            {error && <div style={{ background: "#FBEAE5", color: theme.danger, padding: 10, borderRadius: 10, fontSize: 13, marginTop: 10 }}>{error}</div>}

            {ret && (
              <div style={{ ...caja, borderColor: theme.warn }}>
                <div style={{ fontWeight: 700, fontSize: 14 }}>Pendiente de tu visto bueno</div>
                <div style={{ fontSize: 13, margin: "4px 0 8px" }}>{FRENOS[ret.motivo]} Todavía no se ha apuntado nada.</div>
                <ul style={{ fontSize: 13, margin: "0 0 8px", paddingLeft: 18, listStyle: "disc" }}>
                  <li>{ret.iguales} ya estaban en Finanzas</li>
                  <li>{ret.nuevas} nuevas, por {fmtEUR(ret.nuevasImporte)}</li>
                  <li>{ret.corregidas} corregidas en el Excel</li>
                  <li>{e.nPendientes || 0} con dudas y {ret.faltan} que ya no están en el Excel: las verás después</li>
                </ul>
                {ret.muestra?.length > 0 && <details style={{ fontSize: 13, marginBottom: 10 }}><summary style={{ cursor: "pointer" }}>Ver las nuevas{ret.nuevas > ret.muestra.length ? ` (las primeras ${ret.muestra.length})` : ""}</summary>{ret.muestra.map((x) => <div key={x.id} style={{ marginTop: 6 }}>{linea(x)}</div>)}</details>}
                <button type="button" disabled={!!ocupado} style={boton(true)} onClick={() => pedir("ap", { accion: "aplicar", huella: ret.huella })}>{ocupado === "ap" ? "Apuntando…" : "Está bien, apuntar"}</button>
              </div>
            )}

            {!ret && pend.length > 0 && titulo(`Facturas con dudas (${e.nPendientes})`, "No suman en Finanzas hasta que decidas.")}
            {!ret && pend.map((x) => {
              const v = elegido[x.id] || {};
              const pon = (c) => setElegido((s) => ({ ...s, [x.id]: { ...s[x.id], ...c } }));
              const corr = x.motivos.includes("correccion"), fecha = v.fecha || x.fecha, gastoId = v.gastoId || x.posibles?.[0]?.id;
              const datos = { accion: "resolver", id: x.id, ...(x.sinCuentaOriginal ? { cuenta: v.cuenta || x.cuenta } : {}), ...(x.fechaFutura ? { fecha } : {}) };
              return (
                <div key={x.id} style={caja}>
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: theme.warn, marginBottom: 4 }}>{x.motivos.map((m) => MOTIVOS[m]).join(" · ")}</div>
                  {linea(x)}
                  {corr && x.posibles.map((p) => (
                    <label key={p.id} style={{ display: "flex", gap: 8, marginTop: 8, padding: 8, background: "#F7F8F9", borderRadius: 8, cursor: "pointer" }}>
                      <input type="radio" name={x.id} checked={gastoId === p.id} onChange={() => pon({ gastoId: p.id })} />
                      <div style={{ flex: 1 }}><div style={{ fontSize: 12, color: theme.inkSoft }}>Ya apuntada en Finanzas:</div>{linea(p)}</div>
                    </label>
                  ))}
                  {x.fechaFutura && <label style={{ display: "block", fontSize: 12.5, marginTop: 8 }}>En el Excel pone {dia(x.fechaOriginal)}. Fecha buena: <input type="date" value={fecha} onChange={(ev) => ev.target.value && pon({ fecha: ev.target.value })} style={{ border: `1px solid ${theme.border}`, borderRadius: 6, padding: "3px 6px" }} /></label>}
                  {x.sinCuentaOriginal && <label style={{ display: "block", fontSize: 12.5, marginTop: 8 }}>Cuenta (propuesta): <select value={v.cuenta || x.cuenta} onChange={(ev) => pon({ cuenta: ev.target.value })} style={{ border: `1px solid ${theme.border}`, borderRadius: 6, padding: "4px 6px", maxWidth: "100%" }}>{cuentas.map(([c, t]) => <option key={c} value={c}>{t}</option>)}</select></label>}
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
                    {corr && <button type="button" disabled={!!ocupado} style={boton(true)} onClick={() => pedir(x.id, { ...datos, decision: "corrige", gastoId })}>Es la misma: corregirla</button>}
                    <button type="button" disabled={!!ocupado} style={boton(!corr)} onClick={() => pedir(x.id, { ...datos, decision: "anadir" })}>{corr ? "Es otra: añadirla" : "Añadir"}</button>
                    <button type="button" disabled={!!ocupado} style={boton(false)} onClick={() => pedir(x.id, { ...datos, decision: "ignorar" })}>No añadir</button>
                    {ocupado === x.id && <span style={{ fontSize: 12.5, color: theme.inkSoft, alignSelf: "center" }}>Guardando…</span>}
                  </div>
                </div>
              );
            })}

            {!ret && faltan.length > 0 && titulo(`Ya no están en el Excel (${e.nDesaparecidas})`, "Siguen contando como gasto. Si sobran, bórralas en la lista de Transacciones; si están bien, pulsa «Dejarla».")}
            {!ret && faltan.map((x) => (
              <div key={x.id} style={caja}>{linea(x)}<button type="button" disabled={!!ocupado} style={{ ...boton(false), marginTop: 8 }} onClick={() => pedir(x.id, { accion: "resolver", id: x.id, decision: "mantener" })}>Dejarla</button></div>
            ))}

            {e.omitidas?.length > 0 && titulo(`Filas incompletas en el Excel (${e.omitidas.length})`, "Les falta la fecha o el importe, así que no se han leído. Se añadirán solas cuando se completen.")}
            {e.omitidas?.length > 0 && <div style={{ fontSize: 13, marginTop: 6 }}>{e.omitidas.map((o) => <div key={`${o.hoja}-${o.fila}`}>Hoja «{o.hoja}», fila {o.fila}: {o.proveedor} (falta {o.falta})</div>)}</div>}

            {titulo(e.conectado ? "Ordenador del club" : "Conectar el ordenador del club")}
            <div style={{ fontSize: 13, color: theme.inkSoft, margin: "4px 0 10px" }}>
              Hazlo <b>desde el ordenador del club</b> donde se rellena el Excel: descarga el instalador, ábrelo y elige el Excel. Lleva una clave dentro, así que no lo envíes a nadie; se borra solo al terminar.
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" disabled={!!ocupado} style={{ ...boton(!e.conectado), display: "flex", alignItems: "center", gap: 6 }} onClick={instalador}><Download size={15} /> {ocupado === "inst" ? "Preparando…" : e.conectado ? "Descargar otro instalador" : "Descargar instalador"}</button>
              {e.conectado && <button type="button" disabled={!!ocupado} style={{ ...boton(false), color: theme.danger }} onClick={desconectar}>Desconectar</button>}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
