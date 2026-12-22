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
