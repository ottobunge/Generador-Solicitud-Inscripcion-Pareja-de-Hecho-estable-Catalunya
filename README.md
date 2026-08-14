# JUS007CERT web filler

Generador web no oficial para la solicitud de certificación del Registro de parejas
estables de Cataluña. El formulario oficial es un PDF XFA/LiveCycle que muchos visores
actuales no ejecutan correctamente. Esta aplicación reproduce su flujo de rellenado y
validación en un navegador moderno.

## Privacidad y formulario base

El repositorio no contiene formularios oficiales, identificadores de sesión ni datos
personales. Cada persona debe descargar un formulario nuevo desde el trámite oficial y
cargarlo en la sección 0. La aplicación extrae de ese archivo su identificador
antirrepetición, caducidad, tarifa y paquete XFA `datasets`.

El PDF cargado y el resultado se procesan localmente en el navegador; no se suben a este
proyecto. Solo al pulsar «Verificar dirección» se envían los campos de la dirección al
servicio oficial de normalización de la Generalitat mediante el proxy de desarrollo.

## Cómo funciona

- Aplica las listas y reglas del XFA original para documentos, direcciones, contacto,
  notificación, certificación y pago.
- Construye el paquete XFA `datasets` en el orden y estado que deja el botón «Validar»,
  incluido `EsBloquejat=true`.
- Añade los datos como una actualización PDF incremental. Los bytes originales y el
  diccionario `/Perms` de Reader Extensions permanecen intactos.
- Reproduce el perfil de tabla xref observado en el escritor oficial: `W=[1 3 1]`,
  predictor PNG 12 y compresión Flate.
- Reabre el resultado antes de descargarlo y verifica el prefijo original, el XFA activo
  y el perfil incremental.

La normalización remota de direcciones es una ayuda opcional del formulario. Una
dirección no reconocida se conserva con `normalitzada="false"` y sus códigos oficiales.
El esquema de dirección usa el código heredado `108` para España; los países del
documento de identidad usan códigos ISO alfabéticos como `ES`.

## Desarrollo

```bash
npm ci
npm run dev
```

Abre `http://localhost:5173`, carga un formulario oficial recién descargado, rellena los
datos y genera el PDF. Para reducir el riesgo de un error `[068]`, usa un formulario
nuevo de la misma sesión en la que se presentará la solicitud. La referencia de pago
(RIN) la asigna la OVT después de la presentación y no se inventa en el PDF.

## Verificación

```bash
npm run check
npm run build
npm run test:pdf -- /ruta/a/un/formulario-oficial-nuevo.pdf
npm run validate:pdf -- /ruta/al/JUS007CERT_solicitud.pdf
```

`test:pdf` genera un artefacto ignorado por Git con identidad sintética y una dirección
de ejemplo. No debe presentarse. `validate:pdf` audita el contenedor, Reader Extensions,
revisiones incrementales, xref, identificador antirrepetición, XML, descripción de
datos, estado validado, dirección, notificación, contacto y tarifa. No puede comprobar
si la OVT ya consumió el identificador o lo asocia a una sesión concreta.

## Estructura

- `docs/reverse-engineering.md` — disección del contenedor PDF, XFA, scripts y flujo.
- `src/lib/data/lookups.json` — tablas públicas extraídas del formulario.
- `src/lib/validators.ts` — validadores portados del XFA.
- `src/lib/address.ts` — estructuración de direcciones y códigos.
- `src/lib/normalitzador.ts` — cliente del normalizador SOAP heredado.
- `src/lib/datasets.ts` — construcción del estado XFA validado.
- `src/lib/pdf.ts` — lectura, actualización incremental y verificación del PDF.
- `scripts/extract-xfa.ts` — extracción local de paquetes y scripts para auditoría.
- `scripts/validate-pdf.ts` — prevalidación offline de un PDF final.

## Aviso

Este proyecto no está afiliado a la Generalitat de Catalunya. Revisa el PDF generado y
las condiciones del trámite oficial antes de presentar documentación real.
