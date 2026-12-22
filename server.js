'use strict';
const path = require('path');
const express = require('express');
const multer = require('multer');
const { leerExtracto } = require('./lib/extractos');
const { MercadoPago } = require('./lib/mercadopago');
const { verificar } = require('./lib/verificar');
const { LectorFotos } = require('./lib/leerFoto');
const { crearAlmacen } = require('./lib/almacen');
const { Configuracion, separarCuentas, finalDe } = require('./lib/config');
const { leerAviso, huellaAviso } = require('./lib/avisos');
const cryptoNode = require('crypto');
const { crearValor, sesionValida, cookieSesion, cookieBorrar, iguales, Limitador } = require('./lib/sesion');
const { parseMonto, parseFecha } = require('./lib/normalize');

// ---- Configuración: claves por variables de entorno o desde la pantalla Configuración, nunca en el código ----
const PORT = process.env.PORT || 3000;
// Lo que se puede ver sin ingresar: lo necesario para instalar la app y la pantalla de ingreso (no muestran datos).
const PUBLICOS = new Set(['/manifest.webmanifest', '/sw.js', '/icono-192.png', '/icono-512.png', '/ingresar', '/salir', '/logo', '/api/marca', '/api/aviso']);
const TIPOS_LOGO = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const COLOR_OK = /^#[0-9a-f]{6}$/i;

function crearApp({ mp, almacen, lector, password = process.env.APP_PASSWORD || '', enRender = Boolean(process.env.RENDER), probarMp, env = process.env } = {}) {
  almacen = almacen || crearAlmacen();
  const config = new Configuracion({ almacen, env, mp, lector });
  probarMp = probarMp || ((token) => new MercadoPago({ token }).miId());
  const limitador = new Limitador();
  // Una vez que Supabase está bien preparado no se vuelve a revisar; si falta algo, se revisa en cada carga.
  let guardadoOk = false;
  const chequearGuardado = async () => {
    if (guardadoOk || !almacen.chequear) return null;
    const p = await almacen.chequear().catch((e) => `No pude conectar con Supabase: ${e.message}`);
    guardadoOk = !p;
    return p;
  };
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  const limitadorAvisos = new Limitador({ max: 20, ventanaMs: 15 * 60 * 1000 });

  // ---- Avisos del celular: MacroDroid reenvía acá el aviso de la app del banco ----
  // Va antes del lector de JSON: el texto del aviso puede venir en cualquier formato.
  app.post('/api/aviso', express.text({ type: () => true, limit: '20kb' }), async (req, res) => {
    try {
      const ip = req.ip || '';
      if (limitadorAvisos.bloqueado(ip)) return res.status(429).json({ error: 'Demasiados intentos.' });
      const g = await config.guardados();
      const clave = String(req.query.clave || req.headers['x-clave'] || '');
      if (!g.tokenAvisos || !clave || !iguales(clave, g.tokenAvisos)) {
        limitadorAvisos.fallo(ip);
        return res.status(401).json({ error: 'Clave de avisos incorrecta.' });
      }
      let cuerpo = req.body || '';
      try { cuerpo = JSON.parse(cuerpo); } catch { /* texto plano */ }
      const a = leerAviso(cuerpo);
      const bancoBase = String(req.query.banco || '').replace(/[^\p{L}\p{N} .-]/gu, '').trim().slice(0, 40) || 'Banco';
      const banco = `${bancoBase} (avisos)`;
      const ahoraAR = new Date(Date.now() - 3 * 3600e3).toISOString();
      const fecha = ahoraAR.slice(0, 10);
      const hora = ahoraAR.slice(11, 16); // dos pagos iguales de la misma persona el mismo día se distinguen por la hora del aviso
      let guardado = false;
      if (a.esCobro) {
        guardado = await almacen.agregarAviso({
          banco, fecha, monto: a.monto,
          descripcion: (`Aviso del celular (${hora}): ` + a.texto).slice(0, 300),
          referencia: huellaAviso(banco, a.texto, `${fecha} ${hora}`),
        });
      }
      await config.guardar({ ultimoAviso: { cuando: new Date().toISOString(), banco: bancoBase, cobro: a.esCobro, monto: a.monto || null, repetido: a.esCobro && !guardado } }, { interno: true });
      res.json({ ok: true, cobro: a.esCobro, guardado, motivo: a.motivo || null });
    } catch (e) {
      console.warn('Aviso del celular:', e.message);
      res.status(500).json({ error: 'No pude guardar el aviso.' });
    }
  });

  app.use(express.json({ limit: '200kb' }));
  const seguro = (req) => enRender || req.secure;
  const envolver = (fn) => (req, res) => fn(req, res).catch((e) => res.status(400).json({ error: e.message }));

  // ---- Ingreso ----
  app.get('/ingresar', (req, res) => {
    if (password && sesionValida(req.headers.cookie, password)) return res.redirect(303, '/');
    res.set('Cache-Control', 'no-store').sendFile(path.join(__dirname, 'public', 'ingresar.html'));
  });

  app.post('/ingresar', express.urlencoded({ extended: false, limit: '10kb' }), (req, res) => {
    if (!password) return res.redirect(303, '/');
    const ip = req.ip || '';
    if (limitador.bloqueado(ip)) return res.redirect(303, '/ingresar?espera=1');
    if (!iguales(String((req.body || {}).clave || ''), password)) {
      limitador.fallo(ip);
      return res.redirect(303, '/ingresar?error=1');
    }
    limitador.exito(ip);
    res.set('Set-Cookie', cookieSesion(crearValor(password), seguro(req))).redirect(303, '/');
  });

  app.get('/salir', (req, res) => res.set('Set-Cookie', cookieBorrar(seguro(req))).redirect(303, '/ingresar'));

  const basicOk = (req) => {
    const [tipo, valor] = (req.headers.authorization || '').split(' ');
    if (tipo !== 'Basic' || !valor) return false;
    return iguales(Buffer.from(valor, 'base64').toString().split(':').slice(1).join(':'), password);
  };

  app.use((req, res, next) => {
    if (PUBLICOS.has(req.path)) return next();
    if (!password) {
      if (enRender) return res.status(503).send('Falta cargar APP_PASSWORD en Render (Environment) para usar la app.');
      return next();
    }
    if (!sesionValida(req.headers.cookie, password) && !basicOk(req)) {
      if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Tu sesión terminó. Volvé a ingresar.', ingresar: true });
      return res.redirect(303, '/ingresar');
    }
    // Cambios solo desde la propia app (protege contra páginas ajenas que intenten mandar datos).
    const origen = req.headers.origin;
    if (!['GET', 'HEAD'].includes(req.method) && req.path !== '/compartir' && origen && origen !== 'null') {
      let host = '';
      try { host = new URL(origen).host; } catch { /* origen inválido */ }
      if (host !== req.headers.host) return res.status(403).json({ error: 'Pedido rechazado.' });
    }
    next();
  });

  app.use(express.static(path.join(__dirname, 'public')));
  const subir = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

  // ---- Marca del negocio (también la usa la pantalla de ingreso) ----
  app.get('/api/marca', envolver(async (req, res) => {
    const c = await config.actual();
    res.json({ negocio: c.negocio, color: c.color, logo: Boolean(c.logo) });
  }));

  app.get('/logo', envolver(async (req, res) => {
    const c = await config.actual();
    const buf = c.logo ? await almacen.leerArchivo(c.logo.ruta) : null;
    if (!buf) return res.status(404).end();
    res.set({ 'Content-Type': c.logo.tipo, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' }).send(buf);
  }));

  // ---- Configuración ----
  app.get('/api/config', envolver(async (req, res) => {
    if (!(await config.guardados()).tokenAvisos) await config.guardar({ tokenAvisos: cryptoNode.randomBytes(24).toString('base64url') }, { interno: true });
    const g = await config.guardados();
    const c = await config.actual();
    res.json({
      negocio: c.negocio, color: c.color, logo: Boolean(c.logo), misCuentas: c.misCuentas, configurada: c.configurada,
      mercadoPago: { cargado: Boolean(c.mpToken), final: finalDe(c.mpToken), origen: c.mpOrigen },
      lectura: { cargado: Boolean(c.claveLectura), final: finalDe(c.claveLectura), origen: c.lecturaOrigen },
      supabase: { conectado: almacen.persistente, problema: await chequearGuardado() },
      avisos: { clave: g.tokenAvisos, ultimo: g.ultimoAviso || null },
    });
  }));

  app.post('/api/config', envolver(async (req, res) => {
    const b = req.body || {};
    const cambios = {};
    if (b.negocio !== undefined) cambios.negocio = String(b.negocio).trim().slice(0, 60);
    if (b.color !== undefined) {
      if (!COLOR_OK.test(String(b.color))) throw new Error('El color no es válido.');
      cambios.color = String(b.color).toLowerCase();
    }
    if (b.misCuentas !== undefined) {
      const cuentas = Array.isArray(b.misCuentas) ? b.misCuentas.map((x) => String(x).replace(/\D/g, '')).filter(Boolean) : separarCuentas(b.misCuentas);
      const malas = cuentas.filter((x) => x.length !== 22);
      if (malas.length) throw new Error(`Cada CBU o CVU tiene 22 números. Revisá: ${malas.join(', ')}`);
      cambios.misCuentas = [...new Set(cuentas)];
    }
    let mpConectado = null;
    if (b.quitarMp) cambios.mpToken = null;
    else if (b.mpToken) {
      const token = String(b.mpToken).trim();
      if (!/^APP_USR-/.test(token)) {
        throw new Error(/^TEST-/.test(token)
          ? 'Ese es un token de prueba. Copiá el Access Token de producción (empieza con APP_USR-).'
          : 'Eso no es un token de Mercado Pago (empieza con APP_USR-). Si no lo pegaste vos, el navegador completó una contraseña guardada: borrá ese campo.');
      }
      try { await probarMp(token); } catch { throw new Error('Mercado Pago no aceptó ese token. Copiá el Access Token de producción.'); }
      cambios.mpToken = token; mpConectado = true;
    }
    if (b.quitarLectura) cambios.claveLectura = null;
    else if (b.claveLectura) {
      const clave = String(b.claveLectura).trim();
      if (clave.length < 20 || /\s/.test(clave)) throw new Error('La clave de lectura no parece completa. Copiala de nuevo.');
      cambios.claveLectura = clave;
    }
    await config.guardar(cambios);
    res.json({ ok: true, mpConectado });
  }));

  app.post('/api/config/logo', subir.single('logo'), envolver(async (req, res) => {
    const f = req.file;
    if (!f) throw new Error('Elegí la imagen del logo.');
    const ext = TIPOS_LOGO[f.mimetype];
    if (!ext) throw new Error('El logo tiene que ser PNG, JPG o WEBP.');
    if (f.size > 1024 * 1024) throw new Error('El logo pesa más de 1 MB. Probá con una imagen más chica.');
    const ruta = await almacen.subirArchivo(`config/logo.${ext}`, f.buffer, f.mimetype);
    await config.guardar({ logo: { ruta, tipo: f.mimetype } });
    res.json({ ok: true });
  }));

  app.post('/api/config/avisos/nueva-clave', envolver(async (req, res) => {
    await config.guardar({ tokenAvisos: cryptoNode.randomBytes(24).toString('base64url') }, { interno: true });
    res.json({ ok: true });
  }));

  app.delete('/api/config/logo', envolver(async (req, res) => {
    await config.guardar({ logo: null });
    res.json({ ok: true });
  }));

  app.get('/api/estado', envolver(async (req, res) => {
    const c = await config.actual();
    const { mp, lector } = await config.servicios_();
    res.json({
      mercadoPago: mp.configurado,
      lecturaFotos: lector.configurado,
      misCuentas: c.misCuentas.length,
      conContrasena: Boolean(password),
      guardado: almacen.persistente,
      problemaGuardado: await chequearGuardado(),
      negocio: c.negocio,
      color: c.color,
      logo: Boolean(c.logo),
      configurada: c.configurada,
      extractos: await almacen.listarExtractos(),
    });
  }));

  app.post('/api/extractos', subir.single('archivo'), envolver(async (req, res) => {
    if (!req.file) throw new Error('Elegí el archivo del extracto.');
    const banco = String(req.body.banco || '').trim().slice(0, 60) || 'Banco';
    const esPdf = req.file.mimetype === 'application/pdf' || /\.pdf$/i.test(req.file.originalname);
    const { lector } = await config.servicios_();
    const r = esPdf ? await lector.leerExtractoPdf(req.file.buffer) : leerExtracto(req.file.buffer, banco);
    if (!r.movimientos.length) throw new Error('El archivo no tiene movimientos que pueda leer.');
    const ex = await almacen.guardarExtracto({ banco, archivo: req.file.originalname, desde: r.desde, hasta: r.hasta, columnas: r.columnas, movimientos: r.movimientos });
    res.json({ ok: true, banco, desde: ex.desde, hasta: ex.hasta, cantidad: r.movimientos.length });
  }));

  app.delete('/api/extractos/:id', envolver(async (req, res) => {
    await almacen.borrarExtracto(req.params.id);
    res.json({ ok: true });
  }));

  // Lee la foto o el PDF del comprobante, la guarda y devuelve los datos para el formulario.
  async function leerYGuardar(file, origen) {
    const { lector } = await config.servicios_();
    const datos = await lector.leer(file.buffer, file.mimetype);
    // Si ese mismo comprobante (mismo número de operación) ya estaba guardado, se usa el mismo registro.
    const previo = datos.nroOperacion ? await almacen.buscarPorOperacion(datos.nroOperacion).catch(() => null) : null;
    if (previo) return { ...datos, comprobanteId: previo.id, yaGuardado: true };
    const id = await almacen.crearComprobante({ origen, ...aFilas(datos) });
    try {
      const ruta = await almacen.subirFoto(id, file.buffer, file.mimetype);
      await almacen.actualizarComprobante(id, { foto_path: ruta });
    } catch (e) { console.warn('No pude guardar la foto:', e.message); }
    return { ...datos, comprobanteId: id };
  }

  app.post('/api/leer-comprobante', subir.single('foto'), envolver(async (req, res) => {
    if (!req.file) throw new Error('Elegí la foto del comprobante.');
    res.json(await leerYGuardar(req.file, 'foto'));
  }));

  // Lo que se comparte desde WhatsApp (app instalada en Android) llega acá.
  app.post('/compartir', subir.any(), async (req, res) => {
    const file = (req.files || [])[0];
    if (!file) return res.redirect(303, '/?error=' + encodeURIComponent('No llegó ninguna imagen.'));
    try {
      const d = await leerYGuardar(file, 'compartido');
      res.redirect(303, '/?c=' + encodeURIComponent(d.comprobanteId));
    } catch (e) {
      res.redirect(303, '/?error=' + encodeURIComponent(e.message));
    }
  });

  app.post('/api/verificar', envolver(async (req, res) => {
    const comp = req.body || {};
    const monto = parseMonto(comp.monto);
    const fecha = parseFecha(comp.fecha);
    if (!monto || monto <= 0) throw new Error('Poné el monto del comprobante.');
    if (!fecha) throw new Error('Poné la fecha del comprobante.');
    const extractos = await almacen.extractosParaVerificar(monto, fecha);
    const c = await config.actual();
    const { mp } = await config.servicios_();
    const r = await verificar(comp, { misCuentas: c.misCuentas, mp, extractos, consultarUsados: (c) => almacen.consultarUsados(c) });
    let id = comp.comprobanteId;

    // ¿Es el mismo comprobante que ya verificaste y marcaste cobrado? Entonces no es un repetido: es el mismo.
    let previo = id ? await almacen.obtenerComprobante(id).catch(() => null) : null;
    if ((!previo || !previo.cobrado) && comp.nroOperacion) {
      const otro = await almacen.buscarPorOperacion(String(comp.nroOperacion).trim(), id).catch(() => null);
      if (otro && (otro.cobrado || !previo)) previo = otro;
    }
    if (previo && previo.cobrado && r.hallazgos.length && r.hallazgos.every((h) => h.yaUsado)) {
      r.veredicto = 'ya_cobrado';
      r.alertas = r.alertas.filter((a) => !a.includes('comprobante repetido'));
      r.previo = { id: previo.id, cuando: previo.verificado_en || previo.creado, nota: previo.nota || '' };
      id = previo.id;
    }
    const guardar = r.veredicto === 'ya_cobrado' ? {} : { ...aFilas({ ...comp, monto, fecha }), veredicto: r.veredicto, verificado_en: new Date().toISOString(), hallazgo: r.hallazgos[0] || null, alertas: r.alertas };
    const campos = guardar;
    try {
      if (id) { if (Object.keys(campos).length) await almacen.actualizarComprobante(id, campos); }
      else id = await almacen.crearComprobante({ origen: 'manual', ...campos });
    } catch (e) { r.alertas.push(`No pude guardar el comprobante: ${e.message}`); }
    res.json({ ...r, comprobanteId: id });
  }));

  // Marcar un movimiento como cobrado, para detectar si te mandan otra vez el mismo comprobante.
  app.post('/api/marcar', envolver(async (req, res) => {
    const { fuente, id, nota, comprobanteId } = req.body || {};
    if (!fuente || !id) throw new Error('Falta el movimiento.');
    await almacen.marcar(`${fuente}|${id}`, String(nota || '').slice(0, 120), comprobanteId || null);
    res.json({ ok: true });
  }));

  app.get('/api/comprobantes', envolver(async (req, res) => {
    res.json(await almacen.listarComprobantes(Math.min(Number(req.query.limite) || 30, 200)));
  }));

  app.get('/api/comprobantes/:id', envolver(async (req, res) => {
    const c = await almacen.obtenerComprobante(req.params.id);
    if (!c) throw new Error('No encontré ese comprobante.');
    res.json(c);
  }));

  app.get('/api/comprobantes/:id/foto', envolver(async (req, res) => {
    const c = await almacen.obtenerComprobante(req.params.id);
    const url = c && c.foto_path ? await almacen.urlFoto(c.foto_path) : null;
    if (!url) throw new Error('Este comprobante no tiene foto guardada.');
    res.redirect(302, url);
  }));

  return app;
}

/** Datos del formulario o de la lectura -> columnas de la tabla de comprobantes. */
function aFilas(d) {
  const f = {
    monto: parseMonto(d.monto) || null,
    moneda: d.moneda || null,
    fecha: parseFecha(d.fecha) || null,
    hora: d.hora || null,
    nro_operacion: d.nroOperacion || null,
    cbu_destino: d.cbuDestino || null,
    titular_destino: d.titularDestino || null,
    pagador: d.pagador || null,
    cuit_pagador: d.cuitPagador || null,
    banco_origen: d.bancoOrigen || null,
  };
  if (Array.isArray(d.dudas)) f.dudas = d.dudas;
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== null));
}

if (require.main === module) {
  crearApp().listen(PORT, () => {
    console.log(`Verificador de pagos en http://localhost:${PORT}`);
    if (!process.env.APP_PASSWORD) console.warn('Aviso: sin APP_PASSWORD, cualquiera con el link puede entrar.');
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) console.warn('Aviso: sin SUPABASE_URL y SUPABASE_SERVICE_KEY los datos se borran al reiniciar.');
    else crearAlmacen().chequear().then((p) => { if (p) console.warn('Aviso: ' + p); else console.log('Supabase listo.'); }).catch((e) => console.warn('Aviso: no pude conectar con Supabase: ' + e.message));
  });
}

module.exports = { crearApp };
