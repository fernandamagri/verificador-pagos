# Instalar el Verificador de pagos para un cliente

Cada cliente tiene su propia copia: su link, su contraseña, sus datos y sus claves. Nadie ve los cobros de otro.

**Cómo queda armado**

| Parte | De quién es la cuenta | Para qué |
|---|---|---|
| Supabase | Del cliente (con su mail) | Guarda sus extractos, comprobantes y fotos |
| Mercado Pago | Del cliente | Consultar sus cobros (solo lectura) |
| Anthropic (Claude) | Del cliente, con saldo cargado | Leer fotos y resúmenes en PDF |
| Render | Tuya (Planet.com) | Donde corre la app: un servicio por cliente |

El código queda en tu repositorio privado `verificador-pagos`. Cuando mejorás la app, se actualiza en todos los clientes.

---

## 1. Lo que le pedís al cliente

Copiá esta lista y mandásela:

- Nombre del negocio, como quiere que aparezca en la app.
- Sus CBU y CVU donde recibe pagos (todos), para que la app avise si un comprobante fue a otra cuenta.
- Que esté con vos, o con la compu a mano, para crear sus cuentas de Supabase, Mercado Pago Developers y Anthropic. Cada clave la pega él o vos en Render, nunca por WhatsApp ni por mail.

## 2. Supabase del cliente (5 minutos)

1. Entrá a https://supabase.com con el mail del cliente y creá una cuenta.
2. **New project**: nombre `verificador-pagos`, región **East US (North Virginia)** (la misma que Render), contraseña de base de datos larga (la guarda el cliente, la app no la usa).
3. Cuando termine de crearse, andá a **SQL Editor → New query**, pegá entero el archivo `supabase/esquema.sql` de este repositorio y tocá **Run**. Tiene que decir *Success*.
4. En **Project Settings → API Keys** copiá:
   - la **Project URL** → va en `SUPABASE_URL`
   - la **Secret key** → va en `SUPABASE_SERVICE_KEY`

Ojo: el plan gratis de Supabase permite **2 proyectos activos por cuenta**, por eso cada cliente usa la suya. Si pasa **una semana sin usarse**, Supabase lo pausa; se reactiva desde el panel con *Restore*.

## 3. Mercado Pago del cliente

1. Con la cuenta de Mercado Pago del cliente, entrá a https://www.mercadopago.com.ar/developers/panel/app
2. **Crear aplicación** → nombre "Verificador de pagos". Si pregunta qué tipo de pago integra, elegí la opción de pagos online / Checkout; la app solo lee cobros.
3. En **Credenciales de producción** copiá el **Access Token**. Lo pegás en la app, en **⚙️ Configuración → Mercado Pago** (paso 6). La app lo prueba antes de guardarlo.

## 4. Anthropic del cliente

1. Entrá a https://platform.claude.com con el mail del cliente, creá la cuenta y cargá crédito (**Billing**).
2. **API keys → Create key**. La pegás en la app, en **⚙️ Configuración → Lectura de fotos** (paso 6).

Cada foto o PDF que lee la app se descuenta de ese saldo. Sin esta clave la app funciona, pero los datos del comprobante se cargan a mano.

## 5. El servicio en tu Render

1. En https://dashboard.render.com tocá **New → Web Service** y elegí el repositorio `verificador-pagos`.
2. Completá:
   - **Name**: `verificador-` + nombre corto del cliente (por ejemplo `verificador-kiosco-luna`). Ese nombre forma el link.
   - **Region**: Virginia (US East)
   - **Branch**: `main`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Instance Type**: **Free**
3. En **Environment Variables** cargá solo estas tres:

| Variable | Valor |
|---|---|
| `APP_PASSWORD` | Una contraseña nueva para este cliente (no la tuya) |
| `SUPABASE_URL` | Del paso 2 |
| `SUPABASE_SERVICE_KEY` | Del paso 2 |

   El resto (nombre, logo, color, cuentas, Mercado Pago y lectura de fotos) se carga desde la app. Si preferís, también se pueden poner como variables: `NOMBRE_NEGOCIO`, `MIS_CUENTAS`, `MP_ACCESS_TOKEN` y `ANTHROPIC_API_KEY`; lo que se guarde en la app tiene prioridad.

4. **Deploy Web Service**. Cuando termine, en **Logs** tiene que aparecer `Supabase listo.` y ningún `Aviso:`.

Sobre el plan gratis de Render: cada servicio se duerme si pasan 15 minutos sin uso y tarda alrededor de un minuto en despertar. Todos los servicios gratis de tu cuenta comparten 750 horas por mes, y solo gastan horas mientras están despiertos. Si se te acaban o un cliente quiere que abra al instante, pasá ese servicio a un plan pago de Render y cobráselo al cliente.

## 6. Configurar y probar antes de entregar

1. Abrí el link: aparece la pantalla de ingreso. Poné la contraseña (`APP_PASSWORD`).
2. La primera vez se abre **Configuración** sola. Completá:
   - nombre del negocio, logo (PNG, JPG o WEBP, hasta 1 MB) y color de su marca,
   - sus CBU/CVU, uno por línea,
   - el token de Mercado Pago (paso 3) y la clave de Anthropic (paso 4).
   Las claves no se vuelven a mostrar completas: solo los últimos 4 caracteres.
3. Arriba tienen que estar en verde: Mercado Pago, Lectura de fotos, Mis cuentas y Datos guardados. Si dice **Supabase sin preparar**, falta correr el paso 2.3.
4. Subí un extracto del banco del cliente (últimos movimientos en PDF o Excel).
5. Probá con un comprobante real que sepas que entró.

## 7. Avisos del celular (cobros al instante)

Así el cliente no depende del resumen del banco: cada aviso de transferencia que la app del banco muestra en su celular llega al verificador en segundos.

Hace falta un **Android** que quede prendido, con la app del banco y sus avisos activados (con iPhone no se puede).

1. En el verificador: **⚙️ Configuración → Avisos del celular**. Escribí el banco (por ejemplo Galicia) y tocá **Copiar**.
2. En el celular instalá **MacroDroid** (Play Store).
3. **Agregar macro → Disparadores → Notificación → Notificación recibida**, elegí la app del banco y **Cualquier contenido**. Dale el acceso a notificaciones que pide.
4. **Acciones → Solicitud HTTP**: método **POST**, pegá la dirección copiada, y en el cuerpo agregá con **…** el título y el texto de la notificación.
5. Guardá la macro y sacá a MacroDroid del ahorro de batería del celular.
6. Probá la acción: en Configuración tiene que aparecer **Último aviso**.

Una macro por banco. La dirección tiene una clave propia: no la compartas; si se filtra, **Cambiar clave** y actualizala en MacroDroid. La app solo guarda los avisos de plata que entra (monto, quién pagó y el texto del aviso) y descarta el resto.

## 8. Entregarla

- Pasale al cliente el link y la contraseña en persona o por un medio privado. La sesión queda abierta 30 días en ese dispositivo; **Salir** la cierra.
- Si hay muchos intentos con contraseña equivocada, la app frena el ingreso unos minutos.
- En el celular (Android, Chrome): abrir el link → menú ⋮ → **Instalar app**. Así aparece **Verificador** cuando comparte una foto desde WhatsApp.
- Explicale la rutina: con los avisos del celular, los cobros por transferencia se confirman solos; si algún banco no avisa, bajar los **últimos movimientos** una vez por día y subirlos. Después de cada venta, tocar **Marcar como cobrado**.
- Lo que la app no hace: no entra a los bancos ni mueve plata. Mercado Pago lo consulta al momento; los bancos, por los avisos del celular o por los movimientos que se suben.

## Si algo falla

| Lo que ves | Qué hacer |
|---|---|
| La página tarda en abrir | Se estaba despertando; esperá un minuto |
| "Supabase sin preparar" | Correr `supabase/esquema.sql` en el SQL Editor del cliente |
| Mercado Pago en gris | Falta el token: cargalo en ⚙️ Configuración |
| No lee las fotos | Falta la clave de lectura en ⚙️ Configuración, o el cliente se quedó sin saldo en Anthropic |
| Olvidó la contraseña | Cambiá `APP_PASSWORD` en Render; las sesiones abiertas se cierran solas |
| Dejó de guardar después de días sin usar | Supabase pausó el proyecto: entrar al panel y tocar *Restore* |
