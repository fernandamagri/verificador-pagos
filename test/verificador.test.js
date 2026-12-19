'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const { parseMonto, parseFecha } = require('../lib/normalize');
const { leerExtracto } = require('../lib/extractos');
const { verificar } = require('../lib/verificar');
const { MercadoPago } = require('../lib/mercadopago');

const CSV = fs.readFileSync(path.join(__dirname, 'ejemplos', 'bancor_ejemplo.csv'));
const MI_CBU = '0200000000000000000001';
const HOY = '2026-12-18';

// Mercado Pago falso: responde como la API real, sin salir a internet.
function mpFalso() {
  const pagos = [
    { id: 1111111111, status: 'approved', transaction_amount: 23999, date_approved: '2026-12-16T11:20:00.000-03:00', collector_id: 555, payment_type_id: 'account_money', payer: { first_name: 'Lucia' } },
    { id: 2222222222, status: 'pending', transaction_amount: 60000, date_created: '2026-12-17T10:00:00.000-03:00', collector_id: 555 },
    { id: 3333333333, status: 'approved', transaction_amount: 80000, date_approved: '2026-12-17T10:00:00.000-03:00', collector_id: 999 },
  ];
  const fetchImpl = async (url) => {
    const u = new URL(url);
    const ok = (body) => ({ ok: true, status: 200, json: async () => body });
    if (u.pathname === '/users/me') return ok({ id: 555 });
    if (u.pathname === '/v1/payments/search') {
      const mios = pagos.filter((p) => p.collector_id === 555);
      return ok({ results: mios, paging: { total: mios.length } });
    }
    const m = u.pathname.match(/^\/v1\/payments\/(\d+)$/);
    if (m) { const p = pagos.find((x) => String(x.id) === m[1]); return p ? ok(p) : { ok: false, status: 404 }; }
    return { ok: false, status: 500 };
  };
  return new MercadoPago({ token: 'TOKEN-DE-PRUEBA', fetchImpl });
}

function ctx(extra = {}) {
  return { misCuentas: [MI_CBU], mp: mpFalso(), extractos: [{ banco: 'Bancor', ...leerExtracto(CSV, 'Bancor') }], usados: {}, hoy: HOY, ...extra };
}

test('lee montos y fechas argentinos', () => {
  assert.strictEqual(parseMonto('$ 1.570.678,36'), 1570678.36);
  assert.strictEqual(parseMonto('45.000'), 45000);
  assert.strictEqual(parseMonto('45000.50'), 45000.5);
  assert.strictEqual(parseMonto('-2.000,00'), -2000);
  assert.strictEqual(parseFecha('15/12/2026'), '2026-12-15');
  assert.strictEqual(parseFecha('2026-12-15'), '2026-12-15');
  assert.strictEqual(parseFecha('31/02/2026'), null);
});

test('lee un extracto CSV con títulos arriba', () => {
  const r = leerExtracto(CSV, 'Bancor');
  assert.strictEqual(r.movimientos.length, 4);
  assert.strictEqual(r.movimientos[0].monto, 45000);
  assert.strictEqual(r.movimientos[1].monto, -12300.5);
  assert.strictEqual(r.hasta, '2026-12-17');
});

test('lee un extracto XLSX con una sola columna de importe', () => {
  const hoja = XLSX.utils.aoa_to_sheet([['Fecha', 'Descripción', 'Importe'], ['10/12/2026', 'Transferencia de Ruiz', '30.000,00'], ['11/12/2026', 'Compra', '-5.000,00']]);
  const libro = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(libro, hoja, 'Movs');
  const r = leerExtracto(XLSX.write(libro, { type: 'buffer', bookType: 'xlsx' }), 'Galicia');
  assert.deepStrictEqual(r.movimientos.map((m) => m.monto), [30000, -5000]);
});

test('transferencia real al banco con número de operación: verificado', async () => {
  const r = await verificar({ monto: '128.500', fecha: '2026-12-17', nroOperacion: '77788899', cbuDestino: MI_CBU }, ctx());
  assert.strictEqual(r.veredicto, 'verificado');
  assert.strictEqual(r.hallazgos[0].fuerza, 'fuerte');
});

test('dos transferencias del mismo monto: elige la del nombre del pagador', async () => {
  const r = await verificar({ monto: '45000', fecha: '2026-12-15', pagador: 'Juan Perez' }, ctx());
  assert.strictEqual(r.veredicto, 'revisar'); // la de Ana (día siguiente) también coincide en monto
  assert.match(r.hallazgos[0].descripcion, /PEREZ/);
});

test('comprobante falso: no está en ninguna cuenta', async () => {
  const r = await verificar({ monto: '99.999', fecha: '2026-12-16', nroOperacion: '123456789' }, ctx());
  assert.strictEqual(r.veredicto, 'no_encontrado');
});

test('comprobante a una cuenta que no es tuya: avisa', async () => {
  const r = await verificar({ monto: '99.999', fecha: '2026-12-16', cbuDestino: '0000003100099999999999' }, ctx());
  assert.ok(r.alertas.some((a) => a.includes('no es ninguna de tus cuentas')));
});

test('Mercado Pago: cobro aprobado por número de operación', async () => {
  const r = await verificar({ monto: '23.999', fecha: '2026-12-16', nroOperacion: '1111111111' }, ctx());
  assert.strictEqual(r.veredicto, 'verificado');
  assert.strictEqual(r.hallazgos[0].fuente, 'Mercado Pago');
});

test('Mercado Pago: operación pendiente no cuenta como cobrada', async () => {
  const r = await verificar({ monto: '60.000', fecha: '2026-12-17', nroOperacion: '2222222222' }, ctx());
  assert.strictEqual(r.veredicto, 'no_encontrado');
  assert.ok(r.alertas.some((a) => a.includes('pending')));
});

test('Mercado Pago: operación real pero cobrada por otra persona', async () => {
  const r = await verificar({ monto: '80.000', fecha: '2026-12-17', nroOperacion: '3333333333' }, ctx());
  assert.strictEqual(r.veredicto, 'no_encontrado');
  assert.ok(r.alertas.some((a) => a.includes('no es un cobro en tu cuenta')));
});

test('comprobante repetido: el movimiento ya se marcó como cobrado', async () => {
  const primero = await verificar({ monto: '128.500', fecha: '2026-12-17', nroOperacion: '77788899' }, ctx());
  const h = primero.hallazgos[0];
  const usados = { [`${h.fuente}|${h.id}`]: { cuando: '2026-12-17T12:00:00Z', nota: 'venta notebook' } };
  const r = await verificar({ monto: '128.500', fecha: '2026-12-17', nroOperacion: '77788899' }, ctx({ usados }));
  assert.strictEqual(r.veredicto, 'no_encontrado');
  assert.ok(r.alertas.some((a) => a.includes('comprobante repetido')));
});

test('el extracto no llega a la fecha del comprobante: lo avisa', async () => {
  const r = await verificar({ monto: '10.000', fecha: '2026-12-18' }, ctx({ mp: null }));
  assert.ok(r.alertas.some((a) => a.includes('subí uno más nuevo')));
});

// ---- Lectura de fotos (con un cliente de Claude falso, sin salir a internet) ----
const { LectorFotos } = require('../lib/leerFoto');
function clienteFalso(respuesta, guardar = {}) {
  return { beta: { messages: { create: async (params) => { guardar.params = params; return respuesta; } } } };
}
const textoJSON = (o) => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(o) }] });

test('lee una foto de comprobante y deja los datos listos para verificar', async () => {
  const guardado = {};
  const lector = new LectorFotos({ cliente: clienteFalso(textoJSON({
    es_comprobante: true, monto: 128500, moneda: 'ARS', fecha: '2026-12-17', hora: '10:42', nro_operacion: '77788899',
    cbu_destino: '0200-0000-0000 0000000001', titular_destino: 'Maria Fernanda', pagador: 'Juan Perez', cuit_pagador: '20-12345678-9',
    banco_origen: 'Banco Galicia', dudas: [],
  }), guardado) });
  const d = await lector.leer(Buffer.from('foto'), 'image/jpeg');
  assert.strictEqual(d.monto, 128500);
  assert.strictEqual(d.cbuDestino, MI_CBU);
  assert.strictEqual(d.cuitPagador, '20123456789');
  assert.strictEqual(guardado.params.messages[0].content[0].type, 'image');
  // y con esos datos, la verificación encuentra el pago en el extracto
  const r = await verificar(d, ctx());
  assert.strictEqual(r.veredicto, 'verificado');
});

test('acepta PDF y rechaza otros archivos', async () => {
  const guardado = {};
  const lector = new LectorFotos({ cliente: clienteFalso(textoJSON({ es_comprobante: true, monto: 1, moneda: 'ARS', fecha: '2026-12-17', hora: null, nro_operacion: null, cbu_destino: null, titular_destino: null, pagador: null, cuit_pagador: null, banco_origen: null, dudas: ['número de operación cortado'] }), guardado) });
  const d = await lector.leer(Buffer.from('%PDF'), 'application/pdf');
  assert.strictEqual(guardado.params.messages[0].content[0].type, 'document');
  assert.deepStrictEqual(d.dudas, ['número de operación cortado']);
  await assert.rejects(lector.leer(Buffer.from('x'), 'text/plain'), /foto/);
});

test('si la imagen no es un comprobante, lo dice', async () => {
  const lector = new LectorFotos({ cliente: clienteFalso(textoJSON({ es_comprobante: false, monto: null, moneda: null, fecha: null, hora: null, nro_operacion: null, cbu_destino: null, titular_destino: null, pagador: null, cuit_pagador: null, banco_origen: null, dudas: [] })) });
  await assert.rejects(lector.leer(Buffer.from('x'), 'image/png'), /no parece un comprobante/);
});

test('sin clave de Claude, avisa en vez de fallar', async () => {
  const lector = new LectorFotos({ cliente: null });
  lector.cliente = null;
  await assert.rejects(lector.leer(Buffer.from('x'), 'image/png'), /ANTHROPIC_API_KEY/);
});

test('el CUIT de quien pagó en el movimiento del banco confirma el pago', async () => {
  const hoja = XLSX.utils.aoa_to_sheet([['Fecha', 'Descripción', 'Importe'],
    ['29/09/2026', 'TRANSFERENCIA DE TERCEROS | HORACIO PERALTA | 20385392452 | VARIOS', '277.000,00'],
    ['29/09/2026', 'TRANSFERENCIA DE TERCEROS | OTRA PERSONA | 27111111112', '277.000,00']]);
  const libro = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(libro, hoja, 'Movs');
  const ex = { banco: 'Galicia', ...leerExtracto(XLSX.write(libro, { type: 'buffer', bookType: 'xlsx' }), 'Galicia') };
  const viejo = { banco: 'Galicia SEP', ...leerExtracto(CSV, 'Galicia SEP'), hasta: '2026-09-25' };
  const r = await verificar({ monto: '277000', fecha: '2026-09-29', cuitPagador: '20-38539245-2' }, ctx({ mp: null, extractos: [viejo, ex] }));
  assert.strictEqual(r.veredicto, 'verificado');
  assert.strictEqual(r.hallazgos[0].fuerza, 'fuerte');
  assert.ok(!r.alertas.some((a) => a.includes('más nuevo')), 'no avisa por el extracto viejo si otro cubre la fecha');
});

test('si el pago se confirmó seguro, no avisa que faltan extractos', async () => {
  const r = await verificar({ monto: '23.999', fecha: '2026-12-16', nroOperacion: '1111111111' }, ctx());
  assert.strictEqual(r.veredicto, 'verificado');
  assert.ok(!r.alertas.some((a) => a.includes('más nuevo')));
});
