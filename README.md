# Verificador de pagos

Le sacás una foto al comprobante que te manda un cliente (o subís el PDF). La app lee sola el monto, la fecha, el número de operación y el CBU/CVU de destino, y te dice si el dinero entró de verdad:

- ✅ **El pago entró**: lo encontró en Mercado Pago o en los movimientos de tu banco.
- ⚠️ **Revisalo**: hay algo parecido (mismo monto, otro día, o dos pagos iguales).
- ❌ **No lo encontré**: no aparece en ninguna cuenta. No entregues la mercadería todavía.

También avisa si el comprobante dice que el dinero fue a una cuenta que no es tuya, si la operación de Mercado Pago está pendiente o es de otra persona, y si te mandan **otra vez un comprobante que ya usaste** (después de cada venta tocás "Marcar como cobrado").

## De dónde saca los datos

1. **Mercado Pago**: consulta la API oficial con tu token. Solo lee cobros, no puede mover plata.
2. **Bancos**: los bancos no dan una API para esto, así que subís el resumen o los movimientos (PDF, Excel o CSV). Uno por nombre; el nuevo reemplaza al anterior con el mismo nombre. Los PDF los lee la API de Claude.

## Instalarla para un cliente

Seguí [INSTALAR-CLIENTE.md](INSTALAR-CLIENTE.md): cada cliente tiene su copia, con su propio Supabase, Mercado Pago y Anthropic. Las tablas se crean con [supabase/esquema.sql](supabase/esquema.sql).

## Base de datos de comprobantes

Cada comprobante que revisás queda guardado en Supabase (tabla `vp_comprobantes`, foto en el bucket privado `comprobantes`) con lo leído, el resultado y si lo marcaste como cobrado. En la app, **Historial** muestra los últimos.

Formas de cargar un comprobante:
- Tocar el cuadro de la foto (en el celular abre la cámara o la galería).
- Arrastrar la imagen desde WhatsApp Web, o copiarla y pegarla con Ctrl+V.
- En Android: instalar la app (menú de Chrome → Instalar app) y desde WhatsApp tocar **Compartir** → Verificador.

## Configuración

Al entrar por primera vez se abre **⚙️ Configuración**: nombre del negocio, logo, color, CBU/CVU, token de Mercado Pago y clave de lectura. Lo que se guarda ahí tiene prioridad sobre las variables de entorno. Las únicas obligatorias en Render son `APP_PASSWORD`, `SUPABASE_URL` y `SUPABASE_SERVICE_KEY`.

### Variables de entorno

| Variable | Para qué |
|---|---|
| `APP_PASSWORD` | Contraseña para entrar a la app. Ponela siempre. |
| `MP_ACCESS_TOKEN` | Token de producción de Mercado Pago (ver abajo). |
| `ANTHROPIC_API_KEY` | Clave de la API de Claude, para leer las fotos de los comprobantes. Cada foto cuesta unos centavos de dólar. |
| `NOMBRE_NEGOCIO` | Opcional: nombre del negocio, aparece arriba en la app. |
| `MIS_CUENTAS` | Tus CBU/CVU separados por coma, para detectar comprobantes a cuentas ajenas. |
| `SUPABASE_URL` | Dirección del proyecto de Supabase (Project Settings → API Keys → Project URL). |
| `SUPABASE_SERVICE_KEY` | Clave secreta de Supabase (Project Settings → API keys → Secret key). Con esto los extractos, los comprobantes y lo cobrado quedan guardados. |

Las claves **nunca** van en el código ni en el chat: se cargan solo como variables de entorno en Render.

### Cómo sacar el token de Mercado Pago

1. Entrá a https://www.mercadopago.com.ar/developers/panel/app con tu cuenta.
2. Creá una aplicación (por ejemplo "Verificador de pagos").
3. En **Credenciales de producción**, copiá el **Access Token**.
4. Pegalo vos misma en Render, en *Environment* → `MP_ACCESS_TOKEN`.

### Cómo sacar la clave para leer fotos

1. Entrá a https://platform.claude.com con tu cuenta y cargá un poco de crédito.
2. En **API keys**, creá una clave.
3. Pegala vos misma en Render, en *Environment* → `ANTHROPIC_API_KEY`.

Sin esta clave la app funciona igual, pero los datos se cargan a mano.

## Probarlo en tu compu

```bash
npm install
npm test
APP_PASSWORD=algo npm start
```

y abrí http://localhost:3000. En `test/ejemplos/` hay un extracto de ejemplo para probar la subida.

## Publicarlo en Render

Web Service con Node, plan gratis, comando de build `npm install`, comando de inicio `npm start`, y las variables de arriba.
Mientras no cargues `APP_PASSWORD`, la app publicada no muestra nada.
Sin las variables de Supabase la app funciona igual, pero todo se borra cada vez que se reinicia.
