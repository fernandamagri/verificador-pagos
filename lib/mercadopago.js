'use strict';
// Consulta cobros en la cuenta de Mercado Pago con la API oficial.
// El token se lee de la variable de entorno MP_ACCESS_TOKEN: nunca se escribe en el código.
const { sumarDias, mismoMonto, soloDigitos } = require('./normalize');

const API = 'https://api.mercadopago.com';

class MercadoPago {
  constructor({ token, fetchImpl, zona = '-03:00' } = {}) {
    this.token = token;
    this.fetch = fetchImpl || globalThis.fetch;
    this.zona = zona;
    this._miId = null;
  }

  get configurado() { return Boolean(this.token); }

  async _get(ruta) {
    const r = await this.fetch(API + ruta, { headers: { Authorization: `Bearer ${this.token}` } });
    if (r.status === 404) return null;
    if (r.status === 401 || r.status === 403) throw new Error('Mercado Pago rechazó el token. Revisá MP_ACCESS_TOKEN.');
    if (!r.ok) throw new Error(`Mercado Pago respondió ${r.status}`);
    return r.json();
  }

  async miId() {
    if (this._miId === null) {
      const yo = await this._get('/users/me');
      this._miId = yo ? yo.id : undefined;
    }
    return this._miId;
  }

  static resumir(p) {
    return {
      id: String(p.id),
      estado: p.status,
      monto: p.transaction_amount,
      fecha: p.date_approved || p.date_created,
      medio: [p.payment_type_id, p.payment_method_id].filter(Boolean).join(' / '),
      pagador: p.payer ? [p.payer.first_name, p.payer.last_name, p.payer.email].filter(Boolean).join(' ') : '',
      descripcion: p.description || '',
    };
  }

  /**
   * Busca cobros aprobados que coincidan con el comprobante.
   * @returns {Promise<{porNumero: object|null, candidatos: object[], avisos: string[]}>}
   */
  async buscar({ monto, fecha, nroOperacion, dias = 2 }) {
    const avisos = [];
    const miId = await this.miId();
    let porNumero = null;
    const nro = soloDigitos(nroOperacion);
    if (nro && nro.length >= 6 && nro.length <= 15) {
      const p = await this._get(`/v1/payments/${nro}`);
      if (p) {
        const r = MercadoPago.resumir(p);
        const esMio = miId === undefined || String(p.collector_id) === String(miId);
        porNumero = { ...r, esMio, montoCoincide: mismoMonto(p.transaction_amount, monto) };
      }
    }

    const desde = `${sumarDias(fecha, -dias)}T00:00:00.000${this.zona}`;
    const hasta = `${sumarDias(fecha, dias)}T23:59:59.999${this.zona}`;
    const candidatos = [];
    for (let offset = 0; offset < 1000; offset += 100) {
      const q = new URLSearchParams({
        sort: 'date_created', criteria: 'desc', range: 'date_created',
        begin_date: desde, end_date: hasta, limit: '100', offset: String(offset),
      });
      const res = await this._get(`/v1/payments/search?${q}`);
      const lista = (res && res.results) || [];
      for (const p of lista) {
        if (miId !== undefined && p.collector_id !== undefined && String(p.collector_id) !== String(miId)) continue;
        if (!mismoMonto(p.transaction_amount, monto)) continue;
        candidatos.push(MercadoPago.resumir(p));
      }
      const total = res && res.paging ? res.paging.total : 0;
      if (offset + 100 >= total) break;
      if (offset + 100 >= 1000) avisos.push('Hay muchos cobros en esas fechas; revisé los primeros 1000.');
    }
    return { porNumero, candidatos, avisos };
  }
}

module.exports = { MercadoPago };
