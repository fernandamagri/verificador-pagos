'use strict';
// Sesión de ingreso: una cookie firmada con la contraseña de la app.
// Si cambia la contraseña, todas las sesiones abiertas dejan de valer.
const crypto = require('crypto');

const NOMBRE = 'vp_sesion';
const DURACION_S = 30 * 24 * 3600; // 30 días

const llave = (password) => crypto.createHash('sha256').update('vp-sesion:' + password).digest();
const firma = (password, texto) => crypto.createHmac('sha256', llave(password)).update(texto).digest('base64url');

function iguales(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

function crearValor(password, ahora = Date.now()) {
  const vence = String(Math.floor(ahora / 1000) + DURACION_S);
  return `${vence}.${firma(password, vence)}`;
}

function leerCookie(header, nombre = NOMBRE) {
  for (const parte of String(header || '').split(';')) {
    const i = parte.indexOf('=');
    if (i > 0 && parte.slice(0, i).trim() === nombre) return decodeURIComponent(parte.slice(i + 1).trim());
  }
  return '';
}

function sesionValida(cookieHeader, password, ahora = Date.now()) {
  const valor = leerCookie(cookieHeader);
  const [vence, sello] = valor.split('.');
  if (!vence || !sello || !/^\d+$/.test(vence)) return false;
  if (Number(vence) * 1000 < ahora) return false;
  return iguales(sello, firma(password, vence));
}

function cookieSesion(valor, segura) {
  const base = `${NOMBRE}=${encodeURIComponent(valor)}; Path=/; HttpOnly; Max-Age=${DURACION_S}`;
  // En https se manda también cuando Android abre la app desde "Compartir".
  return segura ? `${base}; Secure; SameSite=None` : `${base}; SameSite=Lax`;
}

function cookieBorrar(segura) {
  return `${NOMBRE}=; Path=/; HttpOnly; Max-Age=0${segura ? '; Secure; SameSite=None' : '; SameSite=Lax'}`;
}

/** Frena a quien prueba contraseñas: `max` intentos fallidos cada `ventanaMs` por dirección. */
class Limitador {
  constructor({ max = 8, ventanaMs = 15 * 60 * 1000 } = {}) { this.max = max; this.ventana = ventanaMs; this.registro = new Map(); }
  bloqueado(ip, ahora = Date.now()) {
    const r = this.registro.get(ip);
    if (!r || ahora - r.desde > this.ventana) return false;
    return r.fallos >= this.max;
  }
  fallo(ip, ahora = Date.now()) {
    const r = this.registro.get(ip);
    if (!r || ahora - r.desde > this.ventana) this.registro.set(ip, { desde: ahora, fallos: 1 });
    else r.fallos += 1;
    if (this.registro.size > 5000) this.registro.clear();
  }
  exito(ip) { this.registro.delete(ip); }
}

module.exports = { crearValor, sesionValida, cookieSesion, cookieBorrar, iguales, Limitador, leerCookie };
