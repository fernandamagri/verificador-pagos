'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { leerAviso } = require('../lib/avisos');
const { crearApp } = require('../server');
const { AlmacenMemoria } = require('../lib/almacen');

test('lee avisos de transferencias recibidas', () => {
  let a = leerAviso('Recibiste una transferencia de JUAN PEREZ por $ 45.000,00');
  assert.strictEqual(a.esCobro, true); assert.strictEqual(a.monto, 45000); assert.strictEqual(a.pagador, 'JUAN PEREZ');
  a = leerAviso({ titulo: 'Transferencia recibida', texto: 'Maria Gomez te transfirió $127.200' });
  assert.strictEqual(a.esCobro, true); assert.strictEqual(a.monto, 127200);
  a = leerAviso('Te ingresó una transferencia de Horacio Omar Peralta. $ 277.000,00');
  assert.strictEqual(a.monto, 277000); assert.strictEqual(a.pagador, 'Horacio Omar Peralta');
});

test('ignora lo que no es plata que entra', () => {
  for (const t of ['Enviaste $ 5.000 a Pedro', 'Compra con tu tarjeta por $ 3.200', 'Tu código de seguridad es 123456', 'Tu resumen vence el 10/01 por $ 50.000', 'Recibiste un mensaje nuevo', '']) {
    assert.strictEqual(leerAviso(t).esCobro, false, t);
  }
});

test('el aviso del celular confirma el comprobante al instante', async () => {
  const almacen = new AlmacenMemoria();
  const app = crearApp({ mp: { configurado: false }, lector: { configurado: false }, almacen, password: 'p', enRender: false, env: {} });
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  const auth = { Authorization: 'Basic ' + Buffer.from('x:p').toString('base64'), 'Content-Type': 'application/json' };
  try {
    const cfg = await (await fetch(base + '/api/config', { headers: auth })).json();
    assert.ok(cfg.avisos.clave.length > 20);
    assert.strictEqual(cfg.configurada, false, 'crear la clave de avisos no cuenta como configurada');

    const malo = await fetch(base + '/api/aviso?banco=Galicia&clave=otra', { method: 'POST', body: 'Recibiste $ 1' });
    assert.strictEqual(malo.status, 401);

    const url = `${base}/api/aviso?banco=Galicia&clave=${encodeURIComponent(cfg.avisos.clave)}`;
    const texto = 'Recibiste una transferencia de JUAN PEREZ por $ 45.000,00';
    let r = await (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: texto })).json();
    assert.deepStrictEqual([r.cobro, r.guardado], [true, true]);
    r = await (await fetch(url, { method: 'POST', body: texto })).json();
    assert.strictEqual(r.guardado, false, 'el mismo aviso dos veces se guarda una sola');
    // Un cuerpo "JSON" roto por comillas igual se lee.
    r = await (await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"texto":"Recibiste $ 2.500 de "Ana""}' })).json();
    assert.strictEqual(r.cobro, true);
    r = await (await fetch(url, { method: 'POST', body: 'Tu código es 4455' })).json();
    assert.strictEqual(r.cobro, false);

    const hoy = new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10);
    const v = await (await fetch(base + '/api/verificar', { method: 'POST', headers: auth, body: JSON.stringify({ monto: '45.000,00', fecha: hoy, pagador: 'Juan Perez' }) })).json();
    assert.strictEqual(v.veredicto, 'verificado');
    assert.match(v.hallazgos[0].fuente, /Galicia \(avisos\)/);

    const cfg2 = await (await fetch(base + '/api/config', { headers: auth })).json();
    assert.strictEqual(cfg2.avisos.ultimo.cobro, false);
    assert.strictEqual(cfg2.configurada, false);
  } finally { srv.close(); }
});

test('aviso de Galicia: lee quién pagó y, con mismo nombre, monto y día, la coincidencia es fuerte', async () => {
  const { verificar } = require('../lib/verificar');
  const a = leerAviso('¡Recibiste plata! 💰🤑 Cristian Javier Bera te envió: $1');
  assert.equal(a.esCobro, true);
  assert.equal(a.pagador, 'Cristian Javier Bera');
  const ctx = { extractos: [{ banco: 'Galicia (avisos)', desde: '2026-12-22', hasta: '2026-12-22', movimientos: [{ fecha: '2026-12-22', monto: 1, descripcion: 'Aviso del celular: ' + a.texto, referencia: 'aviso:x' }] }] };
  const r = await verificar({ monto: 1, fecha: '2026-12-22', pagador: 'Cristian Javier Berardo' }, ctx);
  assert.equal(r.hallazgos[0].fuerza, 'fuerte');
});

test('un aviso de otra persona o de otro banco no confirma el comprobante', async () => {
  const { verificar } = require('../lib/verificar');
  const mov = { fecha: '2026-12-22', monto: 1, descripcion: 'Aviso del celular: ¡Recibiste plata! Cristian Javier Bera te envió: $1', referencia: 'aviso:x' };
  const ctx = { misCuentas: ['0200370011000000436212', '0070176730004046113412'], extractos: [{ banco: 'Galicia (avisos)', desde: '2026-12-22', hasta: '2026-12-22', movimientos: [mov] }] };
  // Otra persona, a Galicia
  let r = await verificar({ monto: 1, fecha: '2026-12-22', pagador: 'Magri, Maria Fernanda', cbuDestino: '0070176730004046113412' }, ctx);
  assert.notEqual(r.veredicto, 'verificado');
  // Misma persona pero el comprobante dice Bancor
  r = await verificar({ monto: 1, fecha: '2026-12-22', pagador: 'Cristian Javier Berardo', cbuDestino: '0200370011000000436212' }, ctx);
  assert.notEqual(r.veredicto, 'verificado');
  // Misma persona, a Galicia: sí
  r = await verificar({ monto: 1, fecha: '2026-12-22', pagador: 'Cristian Javier Berardo', cbuDestino: '0070176730004046113412' }, ctx);
  assert.equal(r.hallazgos[0].fuerza, 'fuerte');
});

test('el aviso guardado con la hora sigue leyendo quién pagó', async () => {
  const { verificar } = require('../lib/verificar');
  const mov = { fecha: '2026-12-22', monto: 1, descripcion: 'Aviso del celular (01:28): ¡Recibiste plata! Cristian Javier Bera te envió: $1', referencia: 'aviso:y' };
  const ctx = { extractos: [{ banco: 'Galicia (avisos)', desde: '2026-12-22', hasta: '2026-12-22', movimientos: [mov] }] };
  let r = await verificar({ monto: 1, fecha: '2026-12-22', pagador: 'Otra Persona' }, ctx);
  assert.notEqual(r.veredicto, 'verificado');
  r = await verificar({ monto: 1, fecha: '2026-12-22', pagador: 'Cristian Javier Berardo' }, ctx);
  assert.equal(r.hallazgos[0].fuerza, 'fuerte');
});
