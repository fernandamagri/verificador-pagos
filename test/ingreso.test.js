'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { crearApp } = require('../server');
const { AlmacenMemoria } = require('../lib/almacen');
const { sesionValida, crearValor, Limitador } = require('../lib/sesion');

const mpApagado = { configurado: false };
const lectorFalso = { configurado: true, async leer() { return {}; }, async leerExtractoPdf() { return { movimientos: [] }; } };

async function servidor(fn, opciones = {}) {
  const almacen = new AlmacenMemoria();
  const app = crearApp({ mp: mpApagado, lector: lectorFalso, almacen, password: 'secreta', enRender: false, env: {}, ...opciones });
  const srv = app.listen(0);
  const base = `http://127.0.0.1:${srv.address().port}`;
  try { await fn(base, almacen); } finally { srv.close(); }
}

const ingresar = (base, clave) => fetch(base + '/ingresar', {
  method: 'POST', redirect: 'manual',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ clave }),
});

test('sin sesión: la página lleva a ingresar y la API responde 401', async () => servidor(async (base) => {
  const r = await fetch(base + '/', { redirect: 'manual' });
  assert.strictEqual(r.status, 303);
  assert.strictEqual(r.headers.get('location'), '/ingresar');
  const a = await fetch(base + '/api/estado');
  assert.strictEqual(a.status, 401);
  assert.strictEqual((await a.json()).ingresar, true);
  const p = await fetch(base + '/ingresar');
  assert.strictEqual(p.status, 200);
  assert.match(await p.text(), /Contraseña/);
}));

test('contraseña mal: vuelve con error; bien: entra con cookie y puede salir', async () => servidor(async (base) => {
  const mal = await ingresar(base, 'otra');
  assert.strictEqual(mal.headers.get('location'), '/ingresar?error=1');
  assert.strictEqual(mal.headers.get('set-cookie'), null);

  const bien = await ingresar(base, 'secreta');
  assert.strictEqual(bien.headers.get('location'), '/');
  const cookie = bien.headers.get('set-cookie');
  assert.match(cookie, /vp_sesion=.*HttpOnly/);
  const sesion = cookie.split(';')[0];
  const e = await fetch(base + '/api/estado', { headers: { cookie: sesion } });
  assert.strictEqual(e.status, 200);

  const salir = await fetch(base + '/salir', { redirect: 'manual', headers: { cookie: sesion } });
  assert.match(salir.headers.get('set-cookie'), /Max-Age=0/);
}));

test('frena después de muchos intentos fallidos', async () => servidor(async (base) => {
  for (let i = 0; i < 8; i++) await ingresar(base, 'mal' + i);
  const r = await ingresar(base, 'secreta');
  assert.strictEqual(r.headers.get('location'), '/ingresar?espera=1');
}));

test('rechaza cambios mandados desde otra página', async () => servidor(async (base) => {
  const sesion = (await ingresar(base, 'secreta')).headers.get('set-cookie').split(';')[0];
  const r = await fetch(base + '/api/config', {
    method: 'POST', headers: { cookie: sesion, origin: 'https://otro-sitio.com', 'Content-Type': 'application/json' },
    body: JSON.stringify({ negocio: 'Hackeado' }),
  });
  assert.strictEqual(r.status, 403);
}));

test('la sesión vence y deja de valer si cambia la contraseña', () => {
  const v = crearValor('a', Date.UTC(2026, 0, 1));
  assert.ok(sesionValida('vp_sesion=' + v, 'a', Date.UTC(2026, 0, 2)));
  assert.ok(!sesionValida('vp_sesion=' + v, 'b', Date.UTC(2026, 0, 2)));
  assert.ok(!sesionValida('vp_sesion=' + v, 'a', Date.UTC(2026, 3, 1)));
  const l = new Limitador({ max: 2, ventanaMs: 1000 });
  l.fallo('x', 0); l.fallo('x', 10);
  assert.ok(l.bloqueado('x', 20));
  assert.ok(!l.bloqueado('x', 2000));
});

test('configuración desde la app: negocio, color, cuentas, token y logo', async () => {
  const probados = [];
  await servidor(async (base) => {
    const sesion = (await ingresar(base, 'secreta')).headers.get('set-cookie').split(';')[0];
    const h = { cookie: sesion, 'Content-Type': 'application/json' };
    let c = await (await fetch(base + '/api/config', { headers: h })).json();
    assert.strictEqual(c.configurada, false);

    const mala = await fetch(base + '/api/config', { method: 'POST', headers: h, body: JSON.stringify({ misCuentas: '123' }) });
    assert.match((await mala.json()).error, /22 números/);

    const contrasena = await fetch(base + '/api/config', { method: 'POST', headers: h, body: JSON.stringify({ mpToken: 'clave1234' }) });
    assert.match((await contrasena.json()).error, /no es un token de Mercado Pago/);
    const tokenMalo = await fetch(base + '/api/config', { method: 'POST', headers: h, body: JSON.stringify({ mpToken: 'APP_USR-MALO' }) });
    assert.match((await tokenMalo.json()).error, /no aceptó/);

    const ok = await fetch(base + '/api/config', {
      method: 'POST', headers: h,
      body: JSON.stringify({ negocio: 'Farmacia Sol', color: '#AA3300', misCuentas: '0000003100012345678901\n2850590940090418135201', mpToken: 'APP_USR-bueno-1234567890' }),
    });
    assert.strictEqual(ok.status, 200);
    c = await (await fetch(base + '/api/config', { headers: h })).json();
    assert.strictEqual(c.negocio, 'Farmacia Sol');
    assert.strictEqual(c.color, '#aa3300');
    assert.strictEqual(c.misCuentas.length, 2);
    assert.strictEqual(c.configurada, true);
    assert.deepStrictEqual(c.mercadoPago, { cargado: true, final: '…7890', origen: 'app' });
    assert.ok(!JSON.stringify(c).includes('bueno-1234567890'), 'el token completo nunca vuelve a la pantalla');

    // La marca se ve sin ingresar (para la pantalla de ingreso), los datos no.
    const marca = await (await fetch(base + '/api/marca')).json();
    assert.deepStrictEqual(marca, { negocio: 'Farmacia Sol', color: '#aa3300', logo: false });

    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
    const fd = new FormData();
    fd.append('logo', new Blob([png], { type: 'image/png' }), 'logo.png');
    const up = await fetch(base + '/api/config/logo', { method: 'POST', headers: { cookie: sesion }, body: fd });
    assert.strictEqual(up.status, 200);
    const logo = await fetch(base + '/logo');
    assert.strictEqual(logo.headers.get('content-type'), 'image/png');

    const svg = new FormData();
    svg.append('logo', new Blob(['<svg/>'], { type: 'image/svg+xml' }), 'logo.svg');
    const rechazado = await fetch(base + '/api/config/logo', { method: 'POST', headers: { cookie: sesion }, body: svg });
    assert.strictEqual(rechazado.status, 400);
  }, { probarMp: async (t) => { probados.push(t); if (t === 'APP_USR-MALO') throw new Error('401'); } });
  assert.deepStrictEqual(probados, ['APP_USR-MALO', 'APP_USR-bueno-1234567890']);
});
