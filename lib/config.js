'use strict';
// Configuración del negocio: lo que se carga desde la app (pantalla Configuración) gana;
// si no se cargó nada, se usan las variables de entorno de Render.
const { MercadoPago } = require('./mercadopago');
const { LectorFotos } = require('./leerFoto');

const COLOR_DEFECTO = '#1a73e8';
const separarCuentas = (t) => String(t || '').split(/[,;\s]+/).map((x) => x.replace(/\D/g, '')).filter(Boolean);

class Configuracion {
  constructor({ almacen, env = process.env, mp, lector }) {
    this.almacen = almacen;
    this.env = env;
    this.fijos = { mp, lector }; // en las pruebas vienen armados y no se reemplazan
    this.guardado = null;
    this.servicios = null;
    this.huella = null;
  }

  async guardados() {
    if (!this.guardado) this.guardado = await this.almacen.leerConfig().catch(() => ({}));
    return this.guardado;
  }

  async actual() {
    const g = await this.guardados();
    const e = this.env;
    return {
      negocio: g.negocio != null ? g.negocio : String(e.NOMBRE_NEGOCIO || '').trim().slice(0, 60),
      color: g.color || COLOR_DEFECTO,
      logo: g.logo || null,
      misCuentas: Array.isArray(g.misCuentas) ? g.misCuentas : separarCuentas(e.MIS_CUENTAS),
      mpToken: g.mpToken || e.MP_ACCESS_TOKEN || '',
      mpOrigen: g.mpToken ? 'app' : (e.MP_ACCESS_TOKEN ? 'render' : null),
      claveLectura: g.claveLectura || e.ANTHROPIC_API_KEY || '',
      lecturaOrigen: g.claveLectura ? 'app' : (e.ANTHROPIC_API_KEY ? 'render' : null),
      // Se considera configurada cuando ya tiene nombre de negocio o se guardó la configuración alguna vez.
      configurada: Boolean(g.guardadaEn || g.negocio || e.NOMBRE_NEGOCIO),
    };
  }

  /** Mercado Pago y el lector de fotos con las claves vigentes. */
  async servicios_() {
    const c = await this.actual();
    const huella = `${c.mpToken}|${c.claveLectura}`;
    if (!this.servicios || this.huella !== huella) {
      this.servicios = {
        mp: this.fijos.mp || new MercadoPago({ token: c.mpToken }),
        lector: this.fijos.lector || new LectorFotos({ apiKey: c.claveLectura }),
      };
      this.huella = huella;
    }
    return this.servicios;
  }

  /** `interno`: datos que guarda la app sola (clave de avisos, último aviso); no cuentan como configuración hecha. */
  async guardar(cambios, { interno = false } = {}) {
    await this.almacen.guardarConfig(interno ? cambios : { ...cambios, guardadaEn: new Date().toISOString() });
    this.guardado = null;
  }
}

/** Muestra solo el final de una clave, para que se sepa cuál está cargada sin dejarla a la vista. */
const finalDe = (clave) => (clave && clave.length > 8 ? '…' + clave.slice(-4) : clave ? '…' : '');

module.exports = { Configuracion, separarCuentas, finalDe, COLOR_DEFECTO };
