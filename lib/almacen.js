'use strict';
// Dónde se guardan extractos, movimientos, comprobantes y pagos marcados como cobrados.
// En producción: Supabase (SUPABASE_URL + SUPABASE_SERVICE_KEY). Sin eso: en memoria (se pierde al reiniciar).
const crypto = require('crypto');
const { sumarDias, mismoMonto } = require('./normalize');

const CAMPOS_COMPROBANTE = ['origen', 'foto_path', 'monto', 'moneda', 'fecha', 'hora', 'nro_operacion', 'cbu_destino', 'titular_destino',
  'pagador', 'cuit_pagador', 'banco_origen', 'dudas', 'veredicto', 'verificado_en', 'hallazgo', 'alertas', 'cobrado', 'nota'];
const soloCampos = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k, v]) => CAMPOS_COMPROBANTE.includes(k) && v !== undefined));
const resumenExtracto = ({ movimientos, ...r }) => ({ ...r, cantidad: r.cantidad ?? (movimientos || []).length });

class AlmacenMemoria {
  constructor() { this.extractos = []; this.usados = {}; this.comprobantes = new Map(); this.fotos = new Map(); this.config = {}; this.archivos = new Map(); }
  async leerConfig() { return { ...this.config }; }
  async guardarConfig(c) { for (const [k, v] of Object.entries(c)) { if (v === null) delete this.config[k]; else this.config[k] = v; } }
  async subirArchivo(ruta, buffer, tipo) { this.archivos.set(ruta, { buffer, tipo }); return ruta; }
  async leerArchivo(ruta) { const a = this.archivos.get(ruta); return a ? a.buffer : null; }
  get persistente() { return false; }
  async listarExtractos() { return this.extractos.map(resumenExtracto); }
  async guardarExtracto(ex) {
    this.extractos = this.extractos.filter((e) => e.banco.toLowerCase() !== ex.banco.toLowerCase());
    const nuevo = { id: crypto.randomUUID(), subido: new Date().toISOString(), cantidad: ex.movimientos.length, ...ex };
    this.extractos.push(nuevo);
    return resumenExtracto(nuevo);
  }
  async borrarExtracto(id) { this.extractos = this.extractos.filter((e) => e.id !== id); }
  /** Agrega un movimiento que llegó por aviso del celular. Devuelve false si ya estaba (aviso repetido). */
  async agregarAviso({ banco, fecha, monto, descripcion, referencia }) {
    let ex = this.extractos.find((e) => e.banco.toLowerCase() === banco.toLowerCase());
    if (!ex) { ex = { id: crypto.randomUUID(), banco, archivo: 'Avisos del celular', subido: new Date().toISOString(), desde: fecha, hasta: fecha, cantidad: 0, movimientos: [] }; this.extractos.push(ex); }
    if (ex.movimientos.some((m) => m.referencia === referencia)) return false;
    ex.movimientos.push({ fecha, monto, descripcion, referencia });
    ex.cantidad = ex.movimientos.length;
    if (fecha > ex.hasta) ex.hasta = fecha;
    if (fecha < ex.desde) ex.desde = fecha;
    return true;
  }

  async extractosParaVerificar(monto, fecha) {
    const desde = sumarDias(fecha, -1), hasta = sumarDias(fecha, 4);
    return this.extractos.map((e) => ({ ...resumenExtracto(e),
      movimientos: e.movimientos.filter((m) => mismoMonto(m.monto, monto) && m.fecha >= desde && m.fecha <= hasta) }));
  }
  async consultarUsados(claves) { return Object.fromEntries(claves.filter((c) => this.usados[c]).map((c) => [c, this.usados[c]])); }
  async marcar(clave, nota, comprobanteId) {
    this.usados[clave] = { cuando: new Date().toISOString(), nota };
    if (comprobanteId && this.comprobantes.has(comprobanteId)) Object.assign(this.comprobantes.get(comprobanteId), { cobrado: true, nota });
  }
  async crearComprobante(datos) {
    const id = crypto.randomUUID();
    this.comprobantes.set(id, { id, creado: new Date().toISOString(), cobrado: false, ...soloCampos(datos) });
    return id;
  }
  async actualizarComprobante(id, datos) { if (this.comprobantes.has(id)) Object.assign(this.comprobantes.get(id), soloCampos(datos)); }
  async obtenerComprobante(id) { return this.comprobantes.get(id) || null; }
  async buscarPorOperacion(nro, excluirId) {
    const l = [...this.comprobantes.values()].filter((c) => c.nro_operacion === nro && c.id !== excluirId)
      .sort((a, b) => (b.cobrado - a.cobrado) || b.creado.localeCompare(a.creado));
    return l[0] || null;
  }
  async listarComprobantes(limite = 30) { return [...this.comprobantes.values()].sort((a, b) => b.creado.localeCompare(a.creado)).slice(0, limite); }
  async subirFoto(id, buffer, tipo) { const p = `${id}.${extension(tipo)}`; this.fotos.set(p, { buffer, tipo }); return p; }
  async urlFoto() { return null; }
}

class AlmacenSupabase {
  /** Revisa que el proyecto tenga las tablas y la carpeta de fotos. Devuelve null si está todo, o qué falta. */
  async chequear() {
    const faltan = [];
    for (const t of ['vp_extractos', 'vp_movimientos', 'vp_comprobantes', 'vp_usados', 'vp_config']) {
      const { error } = await this.db.from(t).select('*', { head: true, count: 'exact' }).limit(1);
      if (error) faltan.push(t);
    }
    const b = await this.db.storage.getBucket('comprobantes');
    if (b.error) faltan.push('carpeta comprobantes');
    return faltan.length ? `Falta preparar Supabase (${faltan.join(', ')}): corré supabase/esquema.sql en el SQL Editor.` : null;
  }

  constructor({ url, clave, cliente }) {
    if (cliente) this.db = cliente;
    else {
      const { createClient } = require('@supabase/supabase-js');
      this.db = createClient(url, clave, { auth: { persistSession: false, autoRefreshToken: false } });
    }
  }
  get persistente() { return true; }

  static ok({ data, error }) {
    if (error) throw new Error(`Supabase: ${error.message}`);
    return data;
  }

  async listarExtractos() {
    return AlmacenSupabase.ok(await this.db.from('vp_extractos').select('id,banco,archivo,subido,desde,hasta,cantidad').order('subido'));
  }

  async guardarExtracto(ex) {
    // Un extracto por nombre de banco: el nuevo reemplaza al anterior con el mismo nombre.
    AlmacenSupabase.ok(await this.db.from('vp_extractos').delete().ilike('banco', ex.banco.replace(/[%_]/g, '\\$&')));
    const fila = AlmacenSupabase.ok(await this.db.from('vp_extractos').insert({
      banco: ex.banco, archivo: ex.archivo, desde: ex.desde, hasta: ex.hasta, columnas: ex.columnas || null, cantidad: ex.movimientos.length,
    }).select('id,banco,archivo,subido,desde,hasta,cantidad').single());
    const movs = ex.movimientos.map((m) => ({ extracto_id: fila.id, banco: ex.banco, fecha: m.fecha, monto: m.monto, descripcion: m.descripcion || '', referencia: m.referencia || '' }));
    for (let i = 0; i < movs.length; i += 500) {
      const r = await this.db.from('vp_movimientos').insert(movs.slice(i, i + 500));
      if (r.error) { await this.db.from('vp_extractos').delete().eq('id', fila.id); AlmacenSupabase.ok(r); }
    }
    return fila;
  }

  async borrarExtracto(id) { AlmacenSupabase.ok(await this.db.from('vp_extractos').delete().eq('id', id)); }

  /** Agrega un movimiento que llegó por aviso del celular. Devuelve false si ya estaba (aviso repetido). */
  async agregarAviso({ banco, fecha, monto, descripcion, referencia }) {
    const existentes = AlmacenSupabase.ok(await this.db.from('vp_extractos').select('id,desde,hasta,cantidad').eq('banco', banco).limit(1));
    let ex = existentes[0];
    if (!ex) {
      ex = AlmacenSupabase.ok(await this.db.from('vp_extractos').insert({ banco, archivo: 'Avisos del celular', desde: fecha, hasta: fecha, cantidad: 0 })
        .select('id,desde,hasta,cantidad').single());
    }
    const ya = AlmacenSupabase.ok(await this.db.from('vp_movimientos').select('id').eq('extracto_id', ex.id).eq('referencia', referencia).limit(1));
    if (ya.length) return false;
    AlmacenSupabase.ok(await this.db.from('vp_movimientos').insert({ extracto_id: ex.id, banco, fecha, monto, descripcion, referencia }));
    AlmacenSupabase.ok(await this.db.from('vp_extractos').update({
      cantidad: (ex.cantidad || 0) + 1, hasta: fecha > ex.hasta ? fecha : ex.hasta, desde: fecha < ex.desde ? fecha : ex.desde,
    }).eq('id', ex.id));
    return true;
  }

  async extractosParaVerificar(monto, fecha) {
    const extractos = await this.listarExtractos();
    const abs = Math.abs(monto);
    const movs = AlmacenSupabase.ok(await this.db.from('vp_movimientos').select('extracto_id,banco,fecha,monto,descripcion,referencia')
      .gte('monto', abs - 0.004).lte('monto', abs + 0.004).gte('fecha', sumarDias(fecha, -1)).lte('fecha', sumarDias(fecha, 4)).limit(200));
    return extractos.map((e) => ({ ...e, movimientos: movs.filter((m) => m.extracto_id === e.id).map((m) => ({ ...m, monto: Number(m.monto) })) }));
  }

  async consultarUsados(claves) {
    if (!claves.length) return {};
    const porHash = new Map(claves.map((c) => [hash(c), c]));
    const filas = AlmacenSupabase.ok(await this.db.from('vp_usados').select('clave,cuando,nota').in('clave', [...porHash.keys()]));
    return Object.fromEntries(filas.map((f) => [porHash.get(f.clave), { cuando: f.cuando, nota: f.nota }]));
  }

  async marcar(clave, nota, comprobanteId) {
    AlmacenSupabase.ok(await this.db.from('vp_usados').upsert({ clave: hash(clave), nota, cuando: new Date().toISOString(), comprobante_id: comprobanteId || null }));
    if (comprobanteId) await this.actualizarComprobante(comprobanteId, { cobrado: true, nota });
  }

  async crearComprobante(datos) {
    return AlmacenSupabase.ok(await this.db.from('vp_comprobantes').insert(soloCampos(datos)).select('id').single()).id;
  }

  async actualizarComprobante(id, datos) {
    AlmacenSupabase.ok(await this.db.from('vp_comprobantes').update(soloCampos(datos)).eq('id', id));
  }

  async obtenerComprobante(id) {
    return AlmacenSupabase.ok(await this.db.from('vp_comprobantes').select('*').eq('id', id).maybeSingle());
  }

  async buscarPorOperacion(nro, excluirId) {
    let q = this.db.from('vp_comprobantes').select('*').eq('nro_operacion', nro);
    if (excluirId) q = q.neq('id', excluirId);
    const filas = AlmacenSupabase.ok(await q.order('cobrado', { ascending: false }).order('creado', { ascending: false }).limit(1));
    return filas[0] || null;
  }

  async listarComprobantes(limite = 30) {
    return AlmacenSupabase.ok(await this.db.from('vp_comprobantes')
      .select('id,creado,origen,foto_path,monto,fecha,pagador,nro_operacion,veredicto,cobrado,nota').order('creado', { ascending: false }).limit(limite));
  }

  async subirFoto(id, buffer, tipo) {
    const ruta = `${new Date().toISOString().slice(0, 7)}/${id}.${extension(tipo)}`;
    AlmacenSupabase.ok(await this.db.storage.from('comprobantes').upload(ruta, buffer, { contentType: tipo, upsert: true }));
    return ruta;
  }

  async urlFoto(ruta) {
    const d = AlmacenSupabase.ok(await this.db.storage.from('comprobantes').createSignedUrl(ruta, 300));
    return d.signedUrl;
  }

  // ---- Configuración del negocio (tabla vp_config: una fila por dato) ----
  async leerConfig() {
    const filas = AlmacenSupabase.ok(await this.db.from('vp_config').select('clave,valor'));
    return Object.fromEntries(filas.map((f) => [f.clave, f.valor]));
  }

  async guardarConfig(cambios) {
    const poner = [], sacar = [];
    for (const [clave, valor] of Object.entries(cambios)) (valor === null ? sacar : poner).push({ clave, valor, actualizado: new Date().toISOString() });
    if (poner.length) AlmacenSupabase.ok(await this.db.from('vp_config').upsert(poner));
    if (sacar.length) AlmacenSupabase.ok(await this.db.from('vp_config').delete().in('clave', sacar.map((x) => x.clave)));
  }

  async subirArchivo(ruta, buffer, tipo) {
    AlmacenSupabase.ok(await this.db.storage.from('comprobantes').upload(ruta, buffer, { contentType: tipo, upsert: true }));
    return ruta;
  }

  async leerArchivo(ruta) {
    const { data, error } = await this.db.storage.from('comprobantes').download(ruta);
    if (error) return null;
    return Buffer.from(await data.arrayBuffer());
  }
}

// La clave de un movimiento lleva textos del banco (comas, comillas...): se guarda resumida.
function hash(s) { return crypto.createHash('sha256').update(s).digest('hex'); }

function extension(tipo) {
  return { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'application/pdf': 'pdf' }[tipo] || 'bin';
}

function crearAlmacen() {
  const url = process.env.SUPABASE_URL;
  const clave = process.env.SUPABASE_SERVICE_KEY;
  if (url && clave) return new AlmacenSupabase({ url, clave });
  return new AlmacenMemoria();
}

module.exports = { AlmacenMemoria, AlmacenSupabase, crearAlmacen };
