'use strict';
// Utilidades para leer montos, fechas y CBU/CVU escritos "a la argentina".

/** "$ 1.570.678,36" -> 1570678.36 ; "15000.5" -> 15000.5 ; "-2.000" -> -2000 */
function parseMonto(valor) {
  if (valor === null || valor === undefined || valor === '') return null;
  if (typeof valor === 'number') return Number.isFinite(valor) ? valor : null;
  let s = String(valor).trim();
  let negativo = false;
  if (/^\(.*\)$/.test(s)) { negativo = true; s = s.slice(1, -1); }
  s = s.replace(/\s|\$|ARS|USD|U\$S/gi, '');
  if (s.startsWith('-')) { negativo = true; s = s.slice(1); }
  if (s.endsWith('-')) { negativo = true; s = s.slice(0, -1); }
  if (!/^[\d.,]+$/.test(s)) return null;
  const ultimaComa = s.lastIndexOf(',');
  const ultimoPunto = s.lastIndexOf('.');
  if (ultimaComa > ultimoPunto) {
    // 1.234,56  -> coma decimal
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (ultimoPunto > ultimaComa) {
    const decimales = s.length - ultimoPunto - 1;
    const puntos = (s.match(/\./g) || []).length;
    if (ultimaComa === -1 && (puntos > 1 || decimales === 3)) {
      // 1.234 o 1.234.567 -> punto de miles
      s = s.replace(/\./g, '');
    } else {
      // 1,234.56 o 1234.5 -> punto decimal
      s = s.replace(/,/g, '');
    }
  }
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negativo ? -n : n;
}

function pad(n) { return String(n).padStart(2, '0'); }

/** Devuelve "YYYY-MM-DD" o null. Acepta dd/mm/aaaa, dd-mm-aa, aaaa-mm-dd, Date y serial de Excel. */
function parseFecha(valor) {
  if (valor === null || valor === undefined || valor === '') return null;
  if (valor instanceof Date && !isNaN(valor)) {
    return `${valor.getFullYear()}-${pad(valor.getMonth() + 1)}-${pad(valor.getDate())}`;
  }
  if (typeof valor === 'number' && valor > 20000 && valor < 80000) {
    // Serial de Excel (días desde 1899-12-30)
    const d = new Date(Math.round((valor - 25569) * 86400 * 1000));
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  const s = String(valor).trim();
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m) return valida(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) {
    let anio = +m[3];
    if (anio < 100) anio += 2000;
    return valida(anio, +m[2], +m[1]);
  }
  return null;
}

function valida(a, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const f = new Date(Date.UTC(a, m - 1, d));
  if (f.getUTCMonth() !== m - 1) return null;
  return `${a}-${pad(m)}-${pad(d)}`;
}

/** Diferencia en días entre dos "YYYY-MM-DD" (b - a). */
function diasEntre(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

function sumarDias(fecha, dias) {
  const d = new Date(Date.parse(fecha + 'T00:00:00Z') + dias * 86400000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function soloDigitos(s) { return String(s || '').replace(/\D/g, ''); }

function mismoMonto(a, b) {
  return a !== null && b !== null && Math.abs(Math.abs(a) - Math.abs(b)) < 0.005;
}

/** Texto sin acentos, minúsculas, para comparar encabezados. */
function plano(s) {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

module.exports = { parseMonto, parseFecha, diasEntre, sumarDias, soloDigitos, mismoMonto, plano };
