'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const { leerExtracto } = require('./lib/extractos');
const { MercadoPago } = require('./lib/mercadopago');
const { verificar } = require('./lib/verificar');
const { LectorFotos } = require('./lib/leerFoto');

// ---- Configuración (todo por variables de entorno, nada de claves en el código) ----
const PORT = process.env.PORT || 3000;
const APP_PASSWORD = process.env.APP_PASSWORD || '';
const MIS_CUENTAS = (process.env.MIS_CUENTAS || '').split(/[,;\s]+/).filter(Boolean);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const ARCHIVO = path.join(DATA_DIR, 'datos.json');

function crearApp({ mp, almacen, lector } = {}) {
  mp = mp || new MercadoPago({ token: process.env.MP_ACCESS_TOKEN });
  lector = lector || new LectorFotos();
  almacen = almacen || new AlmacenArchivo(ARCHIVO);
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  // Publicada (Render) y sin contraseña: no muestra nada hasta que la cargues.
  if (!APP_PASSWORD && process.env.RENDER) {
    app.use((req, res) => res.status(503).send('Falta cargar APP_PASSWORD en Render (Environment) para usar la app.'));
  }
  // Contraseña simple para que nadie más vea tus movimientos.
  if (APP_PASSWORD) {
    app.use((req, res, next) => {
      const [tipo, valor] = (req.headers.authorization || '').split(' ');
      const pass = tipo === 'Basic' && valor ? Buffer.from(valor, 'base64').toString().split(':').slice(1).join(':') : '';
      const a = Buffer.from(crypto.createHash('sha256').update(pass).digest('hex'));
      const b = Buffer.from(crypto.createHash('sha256').update(APP_PASSWORD).digest('hex'));
      if (crypto.timingSafeEqual(a, b)) return next();
      res.set('WWW-Authenticate', 'Basic realm="Verificador de pagos"').status(401).send('Necesitás la contraseña.');
    });
  }

  app.use(express.static(path.join(__dirname, 'public')));
  const subir = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

  app.get('/api/estado', (req, res) => {
    const d = almacen.leer();
    res.json({
      mercadoPago: mp.configurado,
      lecturaFotos: lector.configurado,
      misCuentas: MIS_CUENTAS.length,
      conContrasena: Boolean(APP_PASSWORD),
      extractos: d.extractos.map(({ movimientos, ...resto }) => ({ ...resto, cantidad: movimientos.length })),
      marcados: Object.keys(d.usados).length,
    });
  });

  app.post('/api/extractos', subir.single('archivo'), (req, res) => {
    try {
      if (!req.file) throw new Error('Elegí el archivo del extracto.');
      const banco = String(req.body.banco || '').trim().slice(0, 60) || 'Banco';
      const r = leerExtracto(req.file.buffer, banco);
      if (!r.movimientos.length) throw new Error('El archivo no tiene movimientos que pueda leer.');
      const d = almacen.leer();
      // Un extracto por banco: el nuevo reemplaza al anterior de ese banco.
      d.extractos = d.extractos.filter((e) => e.banco.toLowerCase() !== banco.toLowerCase());
      const ex = { id: crypto.randomUUID(), banco, archivo: req.file.originalname, subido: new Date().toISOString(), desde: r.desde, hasta: r.hasta, columnas: r.columnas, movimientos: r.movimientos };
      d.extractos.push(ex);
      almacen.guardar(d);
      res.json({ ok: true, banco, desde: r.desde, hasta: r.hasta, cantidad: r.movimientos.length, columnas: r.columnas });
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // Lee la foto o el PDF del comprobante y devuelve los datos para completar el formulario.
  app.post('/api/leer-comprobante', subir.single('foto'), async (req, res) => {
    try {
      if (!req.file) throw new Error('Elegí la foto del comprobante.');
      const datos = await lector.leer(req.file.buffer, req.file.mimetype);
      res.json(datos);
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  app.delete('/api/extractos/:id', (req, res) => {
    const d = almacen.leer();
    d.extractos = d.extractos.filter((e) => e.id !== req.params.id);
    almacen.guardar(d);
    res.json({ ok: true });
  });

  app.post('/api/verificar', async (req, res) => {
    try {
      const d = almacen.leer();
      const r = await verificar(req.body || {}, { misCuentas: MIS_CUENTAS, mp, extractos: d.extractos, usados: d.usados });
      res.json(r);
    } catch (e) {
      res.status(400).json({ error: e.message });
    }
  });

  // Marcar un movimiento como cobrado, para detectar si te mandan otra vez el mismo comprobante.
  app.post('/api/marcar', (req, res) => {
    const { fuente, id, nota } = req.body || {};
    if (!fuente || !id) return res.status(400).json({ error: 'Falta el movimiento.' });
    const d = almacen.leer();
    d.usados[`${fuente}|${id}`] = { cuando: new Date().toISOString(), nota: String(nota || '').slice(0, 120) };
    almacen.guardar(d);
    res.json({ ok: true });
  });

  return app;
}

class AlmacenArchivo {
  constructor(archivo) { this.archivo = archivo; }
  leer() {
    try { return JSON.parse(fs.readFileSync(this.archivo, 'utf8')); } catch { return { extractos: [], usados: {} }; }
  }
  guardar(d) {
    fs.mkdirSync(path.dirname(this.archivo), { recursive: true });
    fs.writeFileSync(this.archivo + '.tmp', JSON.stringify(d));
    fs.renameSync(this.archivo + '.tmp', this.archivo);
  }
}

class AlmacenMemoria {
  constructor() { this.d = { extractos: [], usados: {} }; }
  leer() { return JSON.parse(JSON.stringify(this.d)); }
  guardar(d) { this.d = JSON.parse(JSON.stringify(d)); }
}

if (require.main === module) {
  crearApp().listen(PORT, () => {
    console.log(`Verificador de pagos en http://localhost:${PORT}`);
    if (!APP_PASSWORD) console.warn('Aviso: sin APP_PASSWORD, cualquiera con el link puede entrar.');
    if (!process.env.MP_ACCESS_TOKEN) console.warn('Aviso: sin MP_ACCESS_TOKEN no se consulta Mercado Pago.');
    if (!process.env.ANTHROPIC_API_KEY) console.warn('Aviso: sin ANTHROPIC_API_KEY no se leen fotos de comprobantes.');
  });
}

module.exports = { crearApp, AlmacenMemoria };
