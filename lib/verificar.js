'use strict';
// Junta todo: cuentas propias, Mercado Pago y extractos bancarios, y da un veredicto.
const { parseMonto, parseFecha, diasEntre, soloDigitos, mismoMonto, plano } = require('./normalize');

const { leerAviso } = require('./avisos');

// Código de banco (primeros 3 números del CBU) → palabras con que suele figurar el banco.
const BANCOS = {
  '007': ['galicia'], '020': ['bancor', 'cordoba'], '011': ['nacion'], '014': ['provincia de buenos aires', 'bapro'],
  '017': ['bbva', 'frances'], '072': ['santander'], '285': ['macro'], '150': ['hsbc'], '191': ['credicoop'],
  '034': ['patagonia'], '044': ['hipotecario'], '029': ['ciudad'], '027': ['supervielle'], '015': ['icbc'], '389': ['columbia'],
};
// ¿La fuente es claramente de otro banco que el del CBU de destino del comprobante?
function otroBanco(cbu, nombreFuente) {
  if (!cbu || cbu.length !== 22) return false;
  const propio = BANCOS[cbu.slice(0, 3)];
  const fuente = plano(nombreFuente);
  if (propio && propio.some((p) => fuente.includes(p))) return false;
  if (cbu.startsWith('000')) return Object.values(BANCOS).some((ps) => ps.some((p) => fuente.includes(p))); // CVU: billetera, no banco
  if (!propio) return false;
  return Object.entries(BANCOS).some(([cod, ps]) => cod !== cbu.slice(0, 3) && ps.some((p) => fuente.includes(p)));
}

const VEREDICTOS = {
  VERIFICADO: 'verificado',   // apareció el dinero en tu cuenta
  REVISAR: 'revisar',         // hay algo parecido, pero no seguro
  NO_ENCONTRADO: 'no_encontrado', // no aparece en ninguna fuente revisada
};

function idMovimiento(m) {
  return [m.banco, m.fecha, m.monto, m.referencia || m.descripcion].join('|');
}

/**
 * @param {object} comp comprobante: {monto, fecha, nroOperacion, cbuDestino, pagador}
 * @param {object} ctx {misCuentas: string[], mp: MercadoPago|null, extractos: Array, usados: object}
 */
async function verificar(comp, ctx) {
  const monto = parseMonto(comp.monto);
  const fecha = parseFecha(comp.fecha);
  if (!monto || monto <= 0) throw new Error('Poné el monto del comprobante.');
  if (!fecha) throw new Error('Poné la fecha del comprobante.');
  const nro = String(comp.nroOperacion || '').trim();
  const nroDig = soloDigitos(nro);
  const pagador = plano(comp.pagador);
  const cuit = soloDigitos(comp.cuitPagador);

  const alertas = [];
  const hallazgos = [];
  const fuentes = [];

  // 1) ¿El comprobante dice que el dinero fue a una cuenta tuya?
  const cbu = soloDigitos(comp.cbuDestino);
  const misCuentas = (ctx.misCuentas || []).map(soloDigitos).filter(Boolean);
  let cuentaAjena = false;
  if (cbu && misCuentas.length) {
    if (!misCuentas.includes(cbu)) {
      cuentaAjena = true;
      alertas.push('El CBU/CVU de destino del comprobante no es ninguna de tus cuentas.');
    }
  } else if (cbu && cbu.length !== 22) {
    alertas.push('El CBU/CVU del comprobante no tiene 22 números.');
  }
  if (diasEntre(fecha, ctx.hoy || new Date().toISOString().slice(0, 10)) < 0) {
    alertas.push('La fecha del comprobante es posterior a hoy.');
  }

  // 2) Mercado Pago
  if (ctx.mp && ctx.mp.configurado) {
    fuentes.push('Mercado Pago');
    try {
      const r = await ctx.mp.buscar({ monto, fecha, nroOperacion: nro });
      alertas.push(...r.avisos);
      if (r.porNumero) {
        const p = r.porNumero;
        if (!p.esMio) {
          alertas.push(`La operación ${p.id} existe en Mercado Pago pero no es un cobro en tu cuenta.`);
        } else if (p.estado !== 'approved') {
          alertas.push(`La operación ${p.id} está en Mercado Pago con estado "${p.estado}", no aprobada.`);
        } else if (!p.montoCoincide) {
          alertas.push(`La operación ${p.id} es de $${p.monto}, no de $${monto}.`);
        } else {
          hallazgos.push({ fuente: 'Mercado Pago', tipo: 'numero', fuerza: 'fuerte', ...p });
        }
      }
      for (const c of r.candidatos) {
        if (hallazgos.some((h) => h.id === c.id)) continue;
        if (c.estado !== 'approved') continue;
        const dia = parseFecha(c.fecha);
        const dif = dia ? Math.abs(diasEntre(fecha, dia)) : 9;
        hallazgos.push({ fuente: 'Mercado Pago', tipo: 'monto_fecha', fuerza: dif === 0 ? 'media' : 'debil', difDias: dif, ...c });
      }
    } catch (e) {
      alertas.push(`No pude consultar Mercado Pago: ${e.message}`);
    }
  }

  // 3) Extractos bancarios cargados
  const extractos = ctx.extractos || [];
  const cubreFecha = (ex) => !ex.hasta || diasEntre(ex.hasta, fecha) <= 0;
  if (extractos.length && !extractos.some(cubreFecha)) {
    const ultimo = extractos.map((e) => e.hasta).sort().pop();
    alertas.push(`Tus extractos llegan hasta el ${ultimo}; subí uno más nuevo para revisar esa fecha.`);
  }
  for (const ex of extractos) {
    fuentes.push(ex.banco);
    if (!cubreFecha(ex)) continue;
    for (const m of ex.movimientos) {
      if (m.monto <= 0 || !mismoMonto(m.monto, monto)) continue;
      const dif = diasEntre(fecha, m.fecha);
      if (dif < 0 || dif > 3) continue; // el dinero entra el mismo día o hasta 3 días después (fines de semana)
      const texto = plano(`${m.descripcion} ${m.referencia}`);
      const nroEnTexto = (nroDig.length >= 4 && soloDigitos(texto).includes(nroDig))
        || (cuit.length === 11 && soloDigitos(texto).includes(cuit));
      const pagadorEnTexto = pagador && pagador.split(/\s+/).filter((p) => p.length > 2).some((p) => texto.includes(p));
      // En un aviso del celular el banco dice quién mandó la plata: si es otra persona, no es este pago.
      const esAviso = /\(avisos\)$/.test(ex.banco);
      const pagoAviso = esAviso ? plano(leerAviso(String(m.descripcion || '').replace(/^Aviso del celular[^:]*:\s*/i, '')).pagador || '') : '';
      const nombreDistinto = Boolean(esAviso && pagador && pagoAviso && !pagadorEnTexto);
      const bancoDistinto = otroBanco(cbu, ex.banco);
      let fuerza = dif === 0 ? 'media' : 'debil';
      if (nombreDistinto || bancoDistinto) fuerza = 'debil';
      else if (nroEnTexto) fuerza = 'fuerte';
      else if (pagadorEnTexto && dif === 0 && /\(avisos\)$/.test(ex.banco)) fuerza = 'fuerte'; // aviso del banco en el celular: mismo monto, mismo día y mismo nombre
      else if (pagadorEnTexto && dif <= 1) fuerza = 'media';
      if (nombreDistinto) alertas.push(`En ${ex.banco} entró $${m.monto} pero lo mandó ${leerAviso(String(m.descripcion || '').replace(/^Aviso del celular[^:]*:\s*/i, '')).pagador}, no quien figura en el comprobante.`);
      if (bancoDistinto) alertas.push(`El comprobante dice que la plata fue a otro banco, pero el $${m.monto} que coincide entró en ${ex.banco}.`);
      hallazgos.push({ fuente: ex.banco, tipo: nroEnTexto ? 'numero' : 'monto_fecha', fuerza, difDias: dif, nombreDistinto, bancoDistinto, fecha: m.fecha, monto: m.monto, descripcion: m.descripcion, referencia: m.referencia, id: idMovimiento(m) });
    }
  }

  // 4) ¿Ese movimiento ya lo usaste para otro comprobante?
  let usados = ctx.usados || {};
  if (ctx.consultarUsados && hallazgos.length) {
    try { usados = await ctx.consultarUsados(hallazgos.map((h) => `${h.fuente}|${h.id}`)); } catch (e) { alertas.push(`No pude revisar los pagos ya marcados: ${e.message}`); }
  }
  for (const h of hallazgos) {
    const clave = `${h.fuente}|${h.id}`;
    if (usados[clave]) {
      h.yaUsado = usados[clave];
    }
  }
  const libres = hallazgos.filter((h) => !h.yaUsado);
  if (hallazgos.length && !libres.length) {
    alertas.push('El dinero que coincide ya lo marcaste como cobrado para otro comprobante. Puede ser un comprobante repetido.');
  }

  // 5) Veredicto
  let veredicto = VEREDICTOS.NO_ENCONTRADO;
  const fuertes = libres.filter((h) => h.fuerza === 'fuerte');
  const medias = libres.filter((h) => h.fuerza === 'media');
  if (fuertes.length) veredicto = VEREDICTOS.VERIFICADO;
  else if (medias.length === 1 && libres.length === 1) veredicto = VEREDICTOS.VERIFICADO;
  else if (libres.length) veredicto = VEREDICTOS.REVISAR;
  if (cuentaAjena && veredicto === VEREDICTOS.VERIFICADO && !fuertes.length) veredicto = VEREDICTOS.REVISAR;

  // Si el pago ya se confirmó seguro, no hace falta avisar que faltan extractos.
  if (veredicto === VEREDICTOS.VERIFICADO) {
    for (let i = alertas.length - 1; i >= 0; i--) if (alertas[i].includes('subí uno más nuevo')) alertas.splice(i, 1);
  }
  if (!fuentes.length) alertas.push('No hay ninguna fuente cargada: configurá Mercado Pago o subí un extracto del banco.');

  const orden = { fuerte: 0, media: 1, debil: 2 };
  hallazgos.sort((a, b) => orden[a.fuerza] - orden[b.fuerza] || (a.difDias || 0) - (b.difDias || 0));
  return { veredicto, monto, fecha, fuentes: [...new Set(fuentes)], hallazgos, alertas };
}

module.exports = { verificar, VEREDICTOS, idMovimiento };
