// Limpia el nombre de las partidas de gasto para verlas y sumarlas bien. No cambia lo guardado: solo lo que se enseña.
//  - Escritas de dos formas ("Mantenimient o" y "Mantenimiento"): se juntan con el nombre más usado.
//  - Vacías o con un "0" (la celda de la familia estaba sin rellenar en el Excel de proveedores): se usa la partida habitual
//    de ese proveedor; si no tiene, la de su cuenta contable; y si tampoco, "Sin clasificar".
const compacta = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
const sinNombre = (s) => !/[a-zñáéíóú]/i.test(String(s ?? "")) || /^(#?n\/a|sin clasificar|sin categor[ií]a)$/i.test(String(s).trim());

export function limpiarPartidas(transacciones) {
  const nombres = {}, porProveedor = {}, porCuenta = {};
  const suma = (m, k, v) => { if (k) { m[k] = m[k] || {}; m[k][v] = (m[k][v] || 0) + 1; } };
  const masUsada = (m) => (m ? Object.entries(m).sort((a, b) => b[1] - a[1])[0][0] : "");
  const gastos = transacciones.filter((t) => t.type === "expense");
  gastos.forEach((t) => {
    if (sinNombre(t.category)) return;
    const k = compacta(t.category);
    suma(nombres, k, String(t.category).trim());
    suma(porProveedor, compacta(t.proveedor), k);
    suma(porCuenta, t.cuenta, k);
  });
  return transacciones.map((t) => {
    if (t.type !== "expense") return t;
    const k = sinNombre(t.category) ? masUsada(porProveedor[compacta(t.proveedor)]) || masUsada(porCuenta[t.cuenta]) : compacta(t.category);
    const category = k ? masUsada(nombres[k]) : "Sin clasificar";
    return category === t.category ? t : { ...t, category };
  });
}
