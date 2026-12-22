'use strict';
// Lee el aviso que la app del banco muestra en el celular ("Recibiste una transferencia de ... por $ ...")
// y lo convierte en un movimiento de entrada. Lo reenvía MacroDroid desde un Android.
const crypto = require('crypto');
const { parseMonto } = require('./normalize');

// Palabras que indican plata que ENTRA.
const ENTRA = /(recibiste|te\s+(transfiri[oó]|transfirieron|envi[oó]|enviaron|lleg[oó]|ingres[oó]|depositaron|pag[oó]|pagaron)|transferencia\s+recibida|ingres[oó]|acredit(amos|ó|o|aron)|se\s+acredit|cobraste|dinero\s+recibido)/i;
// Palabras que indican plata que SALE o avisos que no son cobros.
const SALE = /(enviaste|transferiste|pagaste|compraste|compra\s|d[eé]bito|debitamos|extracci[oó]n|retiraste|vence|vencimiento|resumen|pr[eé]stamo|c[oó]digo|clave|token|inici(o|aste)\s+sesi[oó]n|ingresaste\s+a)/i;

// "$ 45.000,00", "$45.000", "ARS 1.234,5", "$ 1,234.50"
const MONTO = /(?:\$|ARS|AR\$)\s*([0-9][0-9.,]*)/i;

function textoDe(cuerpo) {
  if (cuerpo == null) return '';
  if (typeof cuerpo === 'string') return cuerpo;
  if (Buffer.isBuffer(cuerpo)) return cuerpo.toString('utf8');
  if (typeof cuerpo === 'object') return Object.values(cuerpo).map(textoDe).join(' ');
  return String(cuerpo);
}

function quienPago(texto) {
  // Galicia: "¡Recibiste plata! Cristian Javier Bera te envió: $1"
  const g = texto.match(/(?:^|[!.:;]\s*|\s)([A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñü'.]+(?:\s+[A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñü'.]+){0,5})\s+te\s+(?:envi[oó]|transfiri[oó])/);
  if (g) return g[1].trim();
  const m = texto.match(/\bde\s+([A-ZÁÉÍÓÚÑ][A-Za-zÁÉÍÓÚÑáéíóúñü'.\s]{2,60}?)(?=\s+(?:por|te|ha|en)\b|\s*[.,:;!$]|\s*\(|$)/);
  return m ? m[1].trim().replace(/\s+/g, ' ') : '';
}

/**
 * @returns {{ esCobro: boolean, monto?: number, pagador?: string, motivo?: string }}
 */
function leerAviso(cuerpo) {
  const texto = textoDe(cuerpo).replace(/\s+/g, ' ').trim().slice(0, 1000);
  if (!texto) return { esCobro: false, motivo: 'vacío' };
  const m = texto.match(MONTO);
  const monto = m ? parseMonto(m[1].replace(/[.,]$/, '')) : null;
  if (!monto || monto <= 0) return { esCobro: false, motivo: 'sin monto' };
  if (SALE.test(texto) && !/recibiste|te\s+transfiri/i.test(texto)) return { esCobro: false, motivo: 'no es un cobro' };
  if (!ENTRA.test(texto)) return { esCobro: false, motivo: 'no es un cobro' };
  return { esCobro: true, monto, pagador: quienPago(texto), texto };
}

/** Huella para no guardar dos veces el mismo aviso (el celular a veces lo manda repetido). */
function huellaAviso(banco, texto, fecha) {
  return 'aviso:' + crypto.createHash('sha256').update(`${banco}|${fecha}|${texto}`).digest('hex').slice(0, 16);
}

module.exports = { leerAviso, huellaAviso, textoDe };
