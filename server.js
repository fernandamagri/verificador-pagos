'use strict';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { leerExtracto } = require('./lib/extractos');
const { MercadoPago } = require('./lib/mercadopago');
const { verificar } = require('./lib/verificar');
const { LectorFotos } = require('./lib/leerFoto');
const { crearAlmacen } = require('./lib/almacen');
const { parseMonto, parseFecha } = require('./lib/normalize');

// ---- Configuración (todo por variables de entorno, nada de claves en el código) ----
const PORT = process.env.PORT || 3000;
const MIS_CUENTAS = (process.env.MIS_CUENTAS || '').split(/[,;\s]+/).filter(Boolean);
// Archivos que el navegador pide sin contraseña para poder instalar la app (no muestran datos).
const PUBLICOS = new Set(['/manifest.webmanifest', '/sw.js', '/icono-192.png', '/icono-512.png']);

function crearApp({ mp, almacen, lector, password = process.env.APP_PASSWORD || '', enRender = Boolean(process.env.RENDER) } = {}) {
  mp = mp || new MercadoPago({ token: process.env.MP_ACCESS_TOKEN });
  lector = lector || new LectorFotos();
  almacen = almacen || crearAlmacen();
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
  app.use(express.json({ limit: '200kb' }));

  app.use((req, res, next) => {
    if (PUBLICOS.has(req.path)) return next();
    if (!password) {
      if (enRender) return res.status(503).send('Falta cargar APP_PASSWORD en Render (Environment) para usar la app.');
      return next();
    }
    const [tipo, valor] = (req.headers.authorization || '').split(' ');
    const pass = tipo === 'Basic' && valor ? Buffer.from(valor, 'base64').toString().split(':').slice(1).join(':') : '';
    const a = crypto.createHash('sha256').update(pass).digest();
    const b = crypto.createHash('sha256').update(password).digest();
    if (crypto.timingSafeEqual(a, b)) return next();
    res.set('WWW-Authenticate', 'Basic realm="Verificador de pagos"').status(401).send('Necesitás la contraseña.');
  });

  app.use(express.static(path.join(__dirname, 'public')));
  const subir = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
  const envolver = (fn) => (req, res) => fn(req, res).catch((e) => res.status(400).json({ error: e.message }));

  app.get('/api/estado', envolver(async (req, res) => {
    res.json({
      mercadoPago: mp.configurado,
      lecturaFotos: lector.configurado,
      misCuentas: MIS_CUENTAS.length,
      conContrasena: Boolean(password),
      guardado: almacen.persistente,
      problemaGuardado: await chequearGuardado(),
      negocio: (process.env.NOMBRE_NEGOCIO || '').trim().slice(0, 60),
      extractos: await almacen.listarExtractos(),
    });
  }));

  app.post('/api/extractos', subir.single('archivo'), envolver(async (req, res) => {
    if (!req.file) throw new Error('Elegí el archivo del extracto.');
    const banco = String(req.body.banco || '').trim().slice(0, 60) || 'Banco';
    const esPdf = req.file.mimetype === 'application/pdf' || /\.pdf$/i.test(req.file.originalname);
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
    const r = await verificar(comp, { misCuentas: MIS_CUENTAS, mp, extractos, consultarUsados: (c) => almacen.consultarUsados(c) });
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
    if (!process.env.MP_ACCESS_TOKEN) console.warn('Aviso: sin MP_ACCESS_TOKEN no se consulta Mercado Pago.');
    if (!process.env.ANTHROPIC_API_KEY) console.warn('Aviso: sin ANTHROPIC_API_KEY no se leen fotos ni PDF.');
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) console.warn('Aviso: sin SUPABASE_URL y SUPABASE_SERVICE_KEY los datos se borran al reiniciar.');
    else crearAlmacen().chequear().then((p) => { if (p) console.warn('Aviso: ' + p); else console.log('Supabase listo.'); }).catch((e) => console.warn('Aviso: no pude conectar con Supabase: ' + e.message));
  });
}

module.exports = { crearApp };
