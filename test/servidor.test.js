'use strict';
// Prueba de punta a punta del servidor, con Mercado Pago, Claude y el guardado falsos (sin internet).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { crearApp } = require('../server');
const { AlmacenMemoria } = require('../lib/almacen');

const CSV = fs.readFileSync(path.join(__dirname, 'ejemplos', 'bancor_ejemplo.csv'));
const lectorFalso = {
  configurado: true,
  async leer() { return { monto: 128500, moneda: 'ARS', fecha: '2026-12-17', hora: '', nroOperacion: '77788899', cbuDestino: '', titularDestino: '', pagador: 'Juan Perez', cuitPagador: '', bancoOrigen: '', dudas: [] }; },
  async leerExtractoPdf() { return { movimientos: [{ fecha: '2026-12-10', monto: 5000, descripcion: 'TRANSF RECIBIDA ANA', referencia: '' }], desde: '2026-12-10', hasta: '2026-12-10', columnas: { origen: 'PDF' } }; },
};
const mpApagado = { configurado: false };

async function conServidor(fn, almacen = new AlmacenMemoria()) {
  const app = crearApp({ mp: mpApagado, almacen, lector: lectorFalso, password: 'clave', enRender: true });
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const auth = { Authorization: 'Basic ' + Buffer.from('x:clave').toString('base64') };
  try { await fn(base, auth, almacen); } finally { srv.close(); }
}

test('pide contraseña, salvo para instalar la app', async () => conServidor(async (base, auth) => {
  assert.strictEqual((await fetch(base + '/api/estado')).status, 401);
  assert.strictEqual((await fetch(base + '/manifest.webmanifest')).status, 200);
  assert.strictEqual((await fetch(base + '/api/estado', { headers: auth })).status, 200);
}));

test('foto -> verificar -> marcar cobrado -> el mismo comprobante otra vez avisa', async () => conServidor(async (base, auth, almacen) => {
  const fd = new FormData(); fd.append('archivo', new Blob([CSV]), 'bancor.csv'); fd.append('banco', 'Bancor');
  assert.strictEqual((await fetch(base + '/api/extractos', { method: 'POST', body: fd, headers: auth })).status, 200);

  const ff = new FormData(); ff.append('foto', new Blob([Buffer.from('jpg')], { type: 'image/jpeg' }), 'c.jpg');
  const leido = await (await fetch(base + '/api/leer-comprobante', { method: 'POST', body: ff, headers: auth })).json();
  assert.ok(leido.comprobanteId);

  const json = { ...auth, 'Content-Type': 'application/json' };
  const v1 = await (await fetch(base + '/api/verificar', { method: 'POST', headers: json, body: JSON.stringify({ ...leido }) })).json();
  assert.strictEqual(v1.veredicto, 'verificado');
  const h = v1.hallazgos[0];
  await fetch(base + '/api/marcar', { method: 'POST', headers: json, body: JSON.stringify({ fuente: h.fuente, id: h.id, nota: 'venta', comprobanteId: leido.comprobanteId }) });

  // El mismo comprobante (mismo número de operación) cargado a mano: ya cobrado.
  const v2 = await (await fetch(base + '/api/verificar', { method: 'POST', headers: json, body: JSON.stringify({ monto: '128.500', fecha: '2026-12-17', nroOperacion: '77788899' }) })).json();
  assert.strictEqual(v2.veredicto, 'ya_cobrado');
  // Otro comprobante distinto que apunta a la misma plata: posible comprobante repetido.
  const v3 = await (await fetch(base + '/api/verificar', { method: 'POST', headers: json, body: JSON.stringify({ monto: '128.500', fecha: '2026-12-17', nroOperacion: '55555555' }) })).json();
  assert.strictEqual(v3.veredicto, 'no_encontrado');
  assert.ok(v3.alertas.some((a) => a.includes('comprobante repetido')));

  const hist = await (await fetch(base + '/api/comprobantes', { headers: auth })).json();
  assert.strictEqual(hist.length, 2);
  const guardado = await almacen.obtenerComprobante(leido.comprobanteId);
  assert.strictEqual(guardado.cobrado, true);
  assert.strictEqual(guardado.veredicto, 'verificado');
  assert.ok(guardado.foto_path);
}));

test('acepta resúmenes en PDF', async () => conServidor(async (base, auth) => {
  const fd = new FormData(); fd.append('archivo', new Blob([Buffer.from('%PDF-1.4')], { type: 'application/pdf' }), 'resumen.pdf'); fd.append('banco', 'Galicia dic');
  const r = await (await fetch(base + '/api/extractos', { method: 'POST', body: fd, headers: auth })).json();
  assert.strictEqual(r.cantidad, 1);
}));

test('lo compartido desde WhatsApp se guarda y abre la app con ese comprobante', async () => conServidor(async (base, auth) => {
  const fd = new FormData(); fd.append('foto', new Blob([Buffer.from('jpg')], { type: 'image/jpeg' }), 'w.jpg');
  const r = await fetch(base + '/compartir', { method: 'POST', body: fd, headers: auth, redirect: 'manual' });
  assert.strictEqual(r.status, 303);
  assert.match(r.headers.get('location'), /^\/\?c=/);
}));

test('el mismo comprobante otra vez dice "ya cobrado", no "no encontrado"', async () => conServidor(async (base, auth, almacen) => {
  const fd = new FormData(); fd.append('archivo', new Blob([CSV]), 'bancor.csv'); fd.append('banco', 'Bancor');
  await fetch(base + '/api/extractos', { method: 'POST', body: fd, headers: auth });
  const json = { ...auth, 'Content-Type': 'application/json' };
  const subirFoto = async () => {
    const ff = new FormData(); ff.append('foto', new Blob([Buffer.from('jpg')], { type: 'image/jpeg' }), 'c.jpg');
    return (await fetch(base + '/api/leer-comprobante', { method: 'POST', body: ff, headers: auth })).json();
  };
  const a = await subirFoto();
  const v1 = await (await fetch(base + '/api/verificar', { method: 'POST', headers: json, body: JSON.stringify(a) })).json();
  const h = v1.hallazgos[0];
  await fetch(base + '/api/marcar', { method: 'POST', headers: json, body: JSON.stringify({ fuente: h.fuente, id: h.id, nota: 'venta', comprobanteId: a.comprobanteId }) });

  const b = await subirFoto();
  assert.strictEqual(b.comprobanteId, a.comprobanteId, 'no crea un registro nuevo para el mismo comprobante');
  const v2 = await (await fetch(base + '/api/verificar', { method: 'POST', headers: json, body: JSON.stringify(b) })).json();
  assert.strictEqual(v2.veredicto, 'ya_cobrado');
  assert.ok(!v2.alertas.some((x) => x.includes('repetido')));
  assert.strictEqual((await almacen.listarComprobantes()).length, 1);
  assert.strictEqual((await almacen.obtenerComprobante(a.comprobanteId)).veredicto, 'verificado');
}));

test('avisa si Supabase no está preparado y muestra el nombre del negocio', async () => {
  const almacen = new AlmacenMemoria();
  let falta = 'Falta preparar Supabase (vp_usados): corré supabase/esquema.sql en el SQL Editor.';
  almacen.chequear = async () => falta;
  process.env.NOMBRE_NEGOCIO = 'Kiosco Prueba';
  await conServidor(async (base, auth) => {
    let e = await (await fetch(base + '/api/estado', { headers: auth })).json();
    assert.match(e.problemaGuardado, /esquema\.sql/);
    assert.strictEqual(e.negocio, 'Kiosco Prueba');
    falta = null;
    e = await (await fetch(base + '/api/estado', { headers: auth })).json();
    assert.strictEqual(e.problemaGuardado, null);
  }, almacen);
  delete process.env.NOMBRE_NEGOCIO;
});
