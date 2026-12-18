# Verificador de pagos

Le sacás una foto al comprobante que te manda un cliente (o subís el PDF). La app lee sola el monto, la fecha, el número de operación y el CBU/CVU de destino, y te dice si el dinero entró de verdad:

- ✅ **El pago entró**: lo encontró en Mercado Pago o en los movimientos de tu banco.
- ⚠️ **Revisalo**: hay algo parecido (mismo monto, otro día, o dos pagos iguales).
- ❌ **No lo encontré**: no aparece en ninguna cuenta. No entregues la mercadería todavía.

También avisa si el comprobante dice que el dinero fue a una cuenta que no es tuya, si la operación de Mercado Pago está pendiente o es de otra persona, y si te mandan **otra vez un comprobante que ya usaste** (después de cada venta tocás "Marcar como cobrado").

## De dónde saca los datos

1. **Mercado Pago**: consulta la API oficial con tu token. Solo lee cobros, no puede mover plata.
2. **Bancos**: los bancos no dan una API para esto, así que bajás los movimientos del homebanking (Excel o CSV) y los subís en la app. Uno por banco; el nuevo reemplaza al anterior.

## Configuración (variables de entorno)

| Variable | Para qué |
|---|---|
| `APP_PASSWORD` | Contraseña para entrar a la app. Ponela siempre. |
| `MP_ACCESS_TOKEN` | Token de producción de Mercado Pago (ver abajo). |
| `ANTHROPIC_API_KEY` | Clave de la API de Claude, para leer las fotos de los comprobantes. Cada foto cuesta unos centavos de dólar. |
| `MIS_CUENTAS` | Tus CBU/CVU separados por coma, para detectar comprobantes a cuentas ajenas. |
| `DATA_DIR` | Carpeta donde guarda los extractos y lo marcado como cobrado (opcional). |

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
Ojo: en el plan gratis de Render el disco se borra cuando se reinicia, así que los extractos y lo marcado como cobrado se pierden. Para guardarlo siempre se puede pasar a tu Supabase.
