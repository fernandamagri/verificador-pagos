'use strict';
// Lee extractos / movimientos bajados del homebanking (CSV, XLS o XLSX)
// y los convierte en una lista uniforme de movimientos.
const XLSX = require('xlsx');
const { parseMonto, parseFecha, plano } = require('./normalize');

const PISTAS = {
  fecha: ['fecha', 'fecha operacion', 'fecha de operacion', 'fecha mov', 'fecha movimiento', 'fecha valor', 'date'],
  monto: ['importe', 'monto', 'importe en pesos', 'importe $', 'valor', 'amount'],
  credito: ['credito', 'creditos', 'haber', 'ingreso', 'ingresos', 'deposito', 'depositos', 'acreditacion'],
  debito: ['debito', 'debitos', 'debe', 'egreso', 'egresos', 'retiro'],
  descripcion: ['descripcion', 'concepto', 'detalle', 'movimiento', 'leyenda', 'observaciones', 'description'],
  referencia: ['referencia', 'comprobante', 'nro comprobante', 'numero de comprobante', 'n° comprobante', 'nro operacion', 'numero de operacion', 'operacion', 'id', 'cod operacion', 'codigo'],
};

function encontrarColumna(encabezados, claves, usadas) {
  // Primero coincidencia exacta, después "contiene".
  for (const clave of claves) {
    const i = encabezados.findIndex((h, idx) => !usadas.has(idx) && h === clave);
    if (i >= 0) return i;
  }
  for (const clave of claves) {
    const i = encabezados.findIndex((h, idx) => !usadas.has(idx) && h.includes(clave));
    if (i >= 0) return i;
  }
  return -1;
}

/** Busca la fila de encabezados (los extractos suelen traer títulos arriba). */
function detectarEncabezado(filas) {
  for (let i = 0; i < Math.min(filas.length, 40); i++) {
    const h = filas[i].map(plano);
    const tieneFecha = h.some((c) => c.startsWith('fecha') || c === 'date');
    const tieneMonto = h.some((c) => [...PISTAS.monto, ...PISTAS.credito].some((p) => c.includes(p)));
    if (tieneFecha && tieneMonto) return i;
  }
  return -1;
}

/**
 * @param {Buffer} buffer contenido del archivo
 * @param {string} banco nombre que le pone el usuario (ej. "Bancor")
 * @returns {{movimientos: Array, columnas: object, desde: string|null, hasta: string|null}}
 */
function leerExtracto(buffer, banco) {
  // En CSV dejamos todo como texto: si no, "45.000,00" se lee como 45.
  const esPlanilla = buffer.length > 4 && ((buffer[0] === 0x50 && buffer[1] === 0x4b) || (buffer[0] === 0xd0 && buffer[1] === 0xcf));
  const libro = XLSX.read(buffer, esPlanilla ? { type: 'buffer', cellDates: true } : { type: 'buffer', raw: true, codepage: 65001 });
  let filas = [];
  for (const nombre of libro.SheetNames) {
    const hoja = XLSX.utils.sheet_to_json(libro.Sheets[nombre], { header: 1, raw: true, defval: '' });
    if (detectarEncabezado(hoja) >= 0) { filas = hoja; break; }
  }
  const idxEnc = detectarEncabezado(filas);
  if (idxEnc < 0) {
    throw new Error('No encontré las columnas de fecha e importe. Bajá los movimientos en Excel o CSV desde el homebanking.');
  }
  const enc = filas[idxEnc].map(plano);
  const usadas = new Set();
  const col = {};
  for (const campo of ['fecha', 'credito', 'debito', 'monto', 'referencia', 'descripcion']) {
    const i = encontrarColumna(enc, PISTAS[campo], usadas);
    col[campo] = i;
    if (i >= 0) usadas.add(i);
  }
  if (col.monto < 0 && col.credito < 0) {
    throw new Error('No encontré la columna de importe o de créditos.');
  }

  const movimientos = [];
  for (let r = idxEnc + 1; r < filas.length; r++) {
    const fila = filas[r];
    const fecha = parseFecha(fila[col.fecha]);
    if (!fecha) continue;
    let monto = null;
    if (col.credito >= 0) {
      const c = parseMonto(fila[col.credito]);
      const d = col.debito >= 0 ? parseMonto(fila[col.debito]) : null;
      if (c) monto = Math.abs(c);
      else if (d) monto = -Math.abs(d);
    }
    if (monto === null && col.monto >= 0) monto = parseMonto(fila[col.monto]);
    if (monto === null || monto === 0) continue;
    movimientos.push({
      fecha,
      monto,
      descripcion: col.descripcion >= 0 ? String(fila[col.descripcion]).trim() : '',
      referencia: col.referencia >= 0 ? String(fila[col.referencia]).trim() : '',
      banco,
    });
  }
  const fechas = movimientos.map((m) => m.fecha).sort();
  const columnas = Object.fromEntries(Object.entries(col).filter(([, i]) => i >= 0).map(([k, i]) => [k, filas[idxEnc][i]]));
  return { movimientos, columnas, desde: fechas[0] || null, hasta: fechas[fechas.length - 1] || null };
}

module.exports = { leerExtracto };
