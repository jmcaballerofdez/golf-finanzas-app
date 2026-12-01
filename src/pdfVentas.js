// PDF del Panel de ventas (ventas reales del TPV). NO incluye nada del bonus.
// Los gráficos se dibujan directamente en el PDF (sin capturas de pantalla), así salen nítidos.
const PINE = [31, 79, 55];
const ACC = [198, 162, 83];
const INK = [22, 36, 28];
const SOFT = [92, 108, 98];
const GRID = [226, 231, 227];
const OK = [47, 125, 79];
const BAD = [179, 70, 44];
const PAL = [
  [31, 107, 74], [198, 162, 83], [59, 110, 165], [181, 82, 59], [122, 92, 153],
  [74, 154, 154], [140, 140, 58], [194, 123, 160], [107, 123, 140], [160, 82, 45],
];
const MESES = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];

const W = 595.28;
const H = 841.89;
const M = 40;
const CW = W - M * 2;

const kfmt = (v) => (Math.abs(v) >= 1000 ? `${Math.round(v / 1000)}k` : String(Math.round(v)));
const pct = (a, b) => (b ? `${a - b >= 0 ? "+" : ""}${(((a - b) / Math.abs(b)) * 100).toFixed(1).replace(".", ",")} %` : "—");

// Eje Y "bonito": devuelve { max, step } con 4-5 marcas.
function ejeY(maxVal) {
  const mx = maxVal > 0 ? maxVal : 1;
  const bruto = mx / 4;
  const pot = Math.pow(10, Math.floor(Math.log10(bruto)));
  const f = bruto / pot;
  const paso = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * pot;
  return { max: Math.ceil(mx / paso) * paso, step: paso };
}

export async function pdfVentas({ A, fmtEUR, entidad, hoy = new Date() }) {
  const { jsPDF } = await import("jspdf");
  const autoTable = (await import("jspdf-autotable")).default;
  const doc = new jsPDF({ unit: "pt", format: "a4" });

  const ult = `${MESES[Number(A.ultimo.slice(5)) - 1].toLowerCase()} ${A.ultimo.slice(0, 4)}`;
  const hasta = `${MESES[A.corte - 1].toLowerCase()} ${A.anioAct}`;
  const fecha = hoy.toLocaleDateString("es-ES", { day: "2-digit", month: "2-digit", year: "numeric" });

  const cabecera = () => {
    doc.setFillColor(...PINE);
    doc.rect(0, 0, W, 78, "F");
    doc.setFillColor(...ACC);
    doc.rect(0, 78, W, 2.5, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(19);
    doc.text(entidad || "Golf Ciudad Real", M, 33);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(11);
    doc.text("Panel de ventas", M, 51);
    doc.setFontSize(8.5);
    doc.setTextColor(226, 230, 220);
    doc.text(`Ventas reales del TPV (no es contabilidad) · meses completos hasta ${ult}`, M, 66);
    doc.text(`Generado el ${fecha}`, W - M, 66, { align: "right" });
  };

  let y = 0;
  const nuevaPagina = () => {
    doc.addPage();
    y = M + 8;
  };
  const asegura = (alto) => {
    if (y + alto > H - 50) nuevaPagina();
  };

  const titulo = (t, sub) => {
    doc.setTextColor(...INK);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12.5);
    doc.text(t, M, y);
    y += 4;
    if (sub) {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(8.5);
      doc.setTextColor(...SOFT);
      const lineas = doc.splitTextToSize(sub, CW);
      doc.text(lineas, M, y + 9);
      y += 9 + lineas.length * 10;
    } else {
      y += 6;
    }
  };

  // Leyenda en filas que se ajustan al ancho.
  const leyenda = (items) => {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    let x = M;
    items.forEach(({ nombre, color }) => {
      const w = doc.getTextWidth(nombre) + 20;
      if (x + w > M + CW) { x = M; y += 12; }
      doc.setFillColor(...color);
      doc.rect(x, y - 6.5, 8, 8, "F");
      doc.setTextColor(...SOFT);
      doc.text(nombre, x + 12, y);
      x += w + 6;
    });
    y += 14;
  };

  // Marco de un gráfico: ejes, rejilla y etiquetas. Devuelve la zona de dibujo.
  const marco = (alto, maxVal, etiquetasX, cadaX) => {
    const { max, step } = ejeY(maxVal);
    const px = M + 34, pw = CW - 34 - 4, py = y, ph = alto - 18;
    doc.setLineWidth(0.4);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    for (let v = 0; v <= max + 1e-9; v += step) {
      const yy = py + ph - (v / max) * ph;
      doc.setDrawColor(...GRID);
      doc.line(px, yy, px + pw, yy);
      doc.setTextColor(...SOFT);
      doc.text(kfmt(v), px - 4, yy + 2.5, { align: "right" });
    }
    const n = etiquetasX.length;
    const paso = pw / n;
    etiquetasX.forEach((e, i) => {
      if (i % cadaX !== 0) return;
      doc.setTextColor(...SOFT);
      doc.text(String(e), px + paso * i + paso / 2, py + ph + 11, { align: "center" });
    });
    return { px, py, pw, ph, max, n, paso };
  };
  const yv = (z, v) => z.py + z.ph - (v / z.max) * z.ph;

  // ---------------- Cabecera y cifras clave ----------------
  cabecera();
  y = 104;

  const kpis = [
    [`${A.anioAct} hasta ${hasta}`, fmtEUR(A.ytdAct), `${pct(A.ytdAct, A.ytdAnt)} vs mismo periodo ${A.anioAct - 1}`, A.ytdAct - A.ytdAnt],
    ["Últimos 12 meses", fmtEUR(A.ult12), A.prev12 != null ? `${pct(A.ult12, A.prev12)} vs 12 meses anteriores` : "", A.prev12 != null ? A.ult12 - A.prev12 : 0],
    ["Media mensual (12 meses)", fmtEUR(A.ult12 / 12), "", 0],
    ["Mejor mes del histórico", fmtEUR(A.mejor[1]), `${MESES[Number(A.mejor[0].slice(5)) - 1]} ${A.mejor[0].slice(0, 4)}`, 0],
  ];
  const kw = (CW - 3 * 8) / 4;
  kpis.forEach(([t, v, s, d], i) => {
    const x = M + i * (kw + 8);
    doc.setDrawColor(226, 231, 227);
    doc.setLineWidth(0.8);
    doc.roundedRect(x, y, kw, 60, 5, 5, "S");
    doc.setFillColor(...ACC);
    doc.rect(x, y, 3.5, 60, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.setTextColor(...SOFT);
    doc.text(doc.splitTextToSize(t.toUpperCase(), kw - 18), x + 12, y + 14);
    doc.setFontSize(13.5);
    doc.setTextColor(...INK);
    doc.text(v, x + 12, y + 37);
    if (s) {
      doc.setFontSize(7);
      doc.setFont("helvetica", "bold");
      doc.setTextColor(...(d > 0 ? OK : d < 0 ? BAD : SOFT));
      doc.text(doc.splitTextToSize(s, kw - 18), x + 12, y + 50);
    }
  });
  y += 60 + 24;

  // ---------------- 1. Tendencia mensual ----------------
  titulo("Tendencia mensual y media móvil de 12 meses", "La línea suaviza la estacionalidad: si sube, el negocio crece; si baja, se erosiona.");
  {
    const alto = 170;
    const mx = Math.max(...A.tendencia.map((t) => Math.max(t.total || 0, t.media || 0)), 1);
    const z = marco(alto, mx, A.tendencia.map((t) => t.mes), 6);
    A.tendencia.forEach((t, i) => {
      const bw = Math.max(1.2, z.paso * 0.72);
      const x = z.px + z.paso * i + (z.paso - bw) / 2;
      doc.setFillColor(150, 188, 168);
      doc.rect(x, yv(z, t.total), bw, z.py + z.ph - yv(z, t.total), "F");
    });
    doc.setDrawColor(...BAD);
    doc.setLineWidth(1.6);
    let prev = null;
    A.tendencia.forEach((t, i) => {
      if (t.media == null) { prev = null; return; }
      const p = [z.px + z.paso * i + z.paso / 2, yv(z, t.media)];
      if (prev) doc.line(prev[0], prev[1], p[0], p[1]);
      prev = p;
    });
    y += alto + 6;
    leyenda([{ nombre: "Ventas del mes", color: [150, 188, 168] }, { nombre: "Media móvil 12 meses", color: BAD }]);
    y += 8;
  }

  // ---------------- 2. Ventas por año ----------------
  asegura(230);
  titulo("Ventas por año y de dónde vienen", "Los años incompletos llevan entre paréntesis los meses que incluyen.");
  {
    const alto = 160;
    const mx = Math.max(...A.anual.map((r) => r.total), 1);
    const z = marco(alto, mx, A.anual.map((r) => r.anio), 1);
    A.anual.forEach((r, i) => {
      const bw = Math.min(46, z.paso * 0.6);
      const x = z.px + z.paso * i + (z.paso - bw) / 2;
      let base = 0;
      A.familias.forEach((f, k) => {
        const v = r[f] || 0;
        if (v <= 0) return;
        doc.setFillColor(...PAL[k % PAL.length]);
        doc.rect(x, yv(z, base + v), bw, yv(z, base) - yv(z, base + v), "F");
        base += v;
      });
    });
    y += alto + 6;
    leyenda(A.familias.map((f, k) => ({ nombre: f, color: PAL[k % PAL.length] })));
    y += 8;
  }

  // ---------------- 3. Estacionalidad ----------------
  asegura(235);
  titulo("Estacionalidad: cada año mes a mes", "Sirve para saber cuándo vender más y comparar el año actual con los anteriores en el mismo mes.");
  {
    const alto = 165;
    let mx = 1;
    A.estac.forEach((r) => A.anios.forEach((a) => { if (r[a] != null) mx = Math.max(mx, r[a]); }));
    const z = marco(alto, mx, A.estac.map((r) => r.mes), 1);
    A.anios.forEach((a, k) => {
      doc.setDrawColor(...PAL[k % PAL.length]);
      doc.setLineWidth(a === A.anioAct ? 2.4 : 1.1);
      let prev = null;
      A.estac.forEach((r, i) => {
        if (r[a] == null) { prev = null; return; }
        const p = [z.px + z.paso * i + z.paso / 2, yv(z, r[a])];
        if (prev) doc.line(prev[0], prev[1], p[0], p[1]);
        prev = p;
      });
    });
    y += alto + 6;
    leyenda(A.anios.map((a, k) => ({ nombre: String(a), color: PAL[k % PAL.length] })));
    y += 8;
  }

  // ---------------- 4. Ventas de campo ----------------
  asegura(250);
  titulo("Ventas de campo por tipo (sin cuotas ni academia)", "Green fees de socios y no socios, torneos, bolas, alquileres, taquillas… cómo evoluciona cada línea.");
  {
    const alto = 165;
    const claves = [...A.topSub, "Otras"];
    const mx = Math.max(...A.campoAnual.map((r) => claves.reduce((s, c) => s + (r[c] || 0), 0)), 1);
    const z = marco(alto, mx, A.campoAnual.map((r) => r.anio), 1);
    A.campoAnual.forEach((r, i) => {
      const bw = Math.min(46, z.paso * 0.6);
      const x = z.px + z.paso * i + (z.paso - bw) / 2;
      let base = 0;
      claves.forEach((c, k) => {
        const v = r[c] || 0;
        if (v <= 0) return;
        doc.setFillColor(...PAL[k % PAL.length]);
        doc.rect(x, yv(z, base + v), bw, yv(z, base) - yv(z, base + v), "F");
        base += v;
      });
    });
    y += alto + 6;
    leyenda(claves.map((c, k) => ({ nombre: c, color: PAL[k % PAL.length] })));
    y += 8;
  }

  // ---------------- 5. Qué ha cambiado ----------------
  nuevaPagina();
  titulo(`Qué ha cambiado: ${A.anioAct} hasta ${hasta} frente a ${A.anioAct - 1}`, "Misma ventana de meses en los dos años, para comparar lo comparable.");
  const colDif = (data) => {
    if (data.section === "head") { if (data.column.index >= 1) data.cell.styles.halign = "right"; return; }
    if (data.section !== "body") return;
    const v = data.row.raw && data.row.raw.__dif;
    if (v == null) return;
    if (data.column.index >= 3) data.cell.styles.textColor = v > 0 ? OK : v < 0 ? BAD : SOFT;
  };
  const estiloTabla = {
    theme: "plain",
    styles: { font: "helvetica", fontSize: 8.5, cellPadding: { top: 4.5, bottom: 4.5, left: 6, right: 6 }, textColor: INK, lineColor: GRID, lineWidth: { bottom: 0.5 } },
    headStyles: { fillColor: PINE, textColor: [255, 255, 255], fontStyle: "bold", fontSize: 8.5 },
    margin: { left: M, right: M },
  };
  autoTable(doc, {
    ...estiloTabla,
    startY: y + 2,
    head: [["Familia · Subfamilia", String(A.anioAct - 1), String(A.anioAct), "Dif.", "%"]],
    body: A.porSub.map((x) => Object.assign([x.clave, fmtEUR(x.ant), fmtEUR(x.act), fmtEUR(x.dif), pct(x.act, x.ant)], { __dif: x.dif })),
    columnStyles: { 1: { halign: "right" }, 2: { halign: "right" }, 3: { halign: "right", fontStyle: "bold" }, 4: { halign: "right" } },
    didParseCell: colDif,
  });
  y = doc.lastAutoTable.finalY + 22;

  const tablaProd = (filas, t) => {
    asegura(40 + filas.length * 20);
    doc.setTextColor(...INK);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(11);
    doc.text(t, M, y);
    autoTable(doc, {
      ...estiloTabla,
      startY: y + 6,
      head: [["Producto", String(A.anioAct - 1), String(A.anioAct), "Dif."]],
      body: filas.length
        ? filas.map((x) => Object.assign([x.clave, fmtEUR(x.ant), fmtEUR(x.act), fmtEUR(x.dif)], { __dif: x.dif }))
        : [["Sin datos.", "", "", ""]],
      columnStyles: { 0: { cellWidth: 230 }, 1: { halign: "right" }, 2: { halign: "right" }, 3: { halign: "right", fontStyle: "bold" } },
      didParseCell: colDif,
    });
    y = doc.lastAutoTable.finalY + 20;
  };
  tablaProd(A.suben, "Productos que más suben");
  tablaProd(A.bajan, "Productos que más bajan");

  // ---------------- Pie de página en todas ----------------
  const n = doc.internal.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    doc.setDrawColor(...GRID);
    doc.setLineWidth(0.6);
    doc.line(M, H - 34, W - M, H - 34);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(...SOFT);
    doc.text(`${entidad || "Golf Ciudad Real"} · Panel de ventas · importes con IVA incluido`, M, H - 22);
    doc.text(`Página ${i} de ${n}`, W - M, H - 22, { align: "right" });
  }

  const nombre = `panel_ventas_${hoy.toISOString().slice(0, 10)}.pdf`;
  return { doc, nombre };
}
