<script lang="ts">
  import {
    provinces,
    municipalitiesForProvince,
    comarcaForMunicipality,
    viaTypes,
    countriesISO,
    normalizeAddress,
    addressToString,
    CAT_PROVINCES,
  } from './lib/address.ts';
  import {
    validarIdentificador,
    validarMail,
    validarTelefon,
    validarCPostal,
  } from './lib/validators.ts';
  import { parseAvailablePayments } from './lib/payments.ts';
  import { buildDatasets } from './lib/datasets.ts';
  import {
    generateFilledPdf,
    verifyFilledPdf,
    extractDatasets,
    parseFormControl,
    downloadBytes,
  } from './lib/pdf.ts';
  import { sendNormalitzarSmart } from './lib/normalitzador.ts';
  import type {
    CertificateFormat,
    CertificateLanguage,
    CertificateRequester,
    DocumentType,
    NormalizedAddress,
    NormalizerResult,
    SubmissionData,
  } from './lib/types.ts';

  interface PersonForm {
    nom: string;
    cognom1: string;
    cognom2: string;
    tipusIdentificador: DocumentType;
    numIdentificador: string;
    paisDocumentCodi: string;
  }

  interface ApplicantForm extends PersonForm {
    email: string;
    mobil: string;
    fix: string;
    avisosEmail: boolean;
    viaCode: string;
    nomVia: string;
    numero: string;
    bloc: string;
    escala: string;
    pis: string;
    porta: string;
    cp: string;
    provCode: string;
    muniIne: string;
  }

  const WS_ENDPOINT = '/ovt/gsitgf/AppJava/services/GestorFormularis';

  const DOC_TYPES: Array<{ value: DocumentType; label: string }> = [
    { value: 'nif', label: 'DNI' },
    { value: 'nie', label: 'NIE' },
    { value: 'passaport', label: 'Pasaporte' },
    { value: 'documentIdentitatEstranger', label: 'Documento de identidad extranjero' },
  ];
  const IDIOMES: Array<{ id: CertificateLanguage; nom: string }> = [
    { id: 'ca_ES', nom: 'Catalán' },
    { id: 'es_ES', nom: 'Castellano' },
    { id: 'an_ES', nom: 'Aranés' },
  ];

  let skeletonXml = $state('');
  let customBase = $state<{ name: string; bytes: Uint8Array } | null>(null);
  let baseError = $state('');
  const paymentsAvailable = $derived(skeletonXml ? parseAvailablePayments(skeletonXml) : []);
  const paymentSelected = $derived(
    paymentsAvailable.length === 1 ? { ...paymentsAvailable[0] } : null
  );
  const formControl = $derived(skeletonXml ? parseFormControl(skeletonXml) : null);
  const controlId = $derived(formControl?.identifier ?? '');
  const controlExpiry = $derived(formControl?.expiry ?? '');

  function todayKey(): string {
    const now = new Date();
    return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
      now.getDate()
    ).padStart(2, '0')}`;
  }

  async function onBaseFile(ev: Event): Promise<void> {
    baseError = '';
    const file = (ev.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const xml = await extractDatasets(bytes);
      const control = parseFormControl(xml);
      if (control.tramitId !== 'JUS007') {
        throw new Error('no parece un formulario JUS007CERT');
      }
      if (control.expiry < todayKey()) {
        throw new Error(`el identificador del formulario caducó el ${control.expiry}`);
      }
      skeletonXml = xml;
      customBase = { name: file.name, bytes };
    } catch (error) {
      baseError = `No se pudo usar ese PDF: ${error instanceof Error ? error.message : String(error)}`;
      customBase = null;
      skeletonXml = '';
    }
  }

  let req = $state<ApplicantForm>({
    nom: '', cognom1: '', cognom2: '',
    tipusIdentificador: 'nif', numIdentificador: '',
    paisDocumentCodi: '', email: '', mobil: '', fix: '',
    avisosEmail: false,
    viaCode: 'CA', nomVia: '', numero: '', bloc: '', escala: '', pis: '', porta: '',
    cp: '', provCode: '08', muniIne: '',
  });
  let notif = $state<{ autoritza: boolean; igualSolicitant: boolean; email: string; mobil: string }>({
    autoritza: true,
    igualSolicitant: true,
    email: '',
    mobil: '',
  });
  let cert = $state<{
    qui: CertificateRequester;
    idiomaId: CertificateLanguage;
    format: CertificateFormat;
  }>({ qui: 'M', idiomaId: 'es_ES', format: 'E' });
  let membre = $state<PersonForm>({
    nom: '', cognom1: '', cognom2: '',
    tipusIdentificador: 'nif', numIdentificador: '', paisDocumentCodi: '',
  });
  let verifying = $state(false);
  let verifyResult = $state<NormalizerResult | null>(null); // last service response
  let verifiedAddress = $state<NormalizedAddress | null>(null); // canonical values returned by Gencat
  let verifiedAddressFingerprint = $state('');
  let lopd = $state(false);
  let touched = $state(false);
  let generating = $state(false);
  let done = $state(false);
  let fatal = $state('');

  const munis = $derived(municipalitiesForProvince(req.provCode));
  const comarca = $derived(
    CAT_PROVINCES.includes(req.provCode) && req.muniIne
      ? comarcaForMunicipality(req.provCode, req.muniIne)
      : null
  );
  const needsPaisDoc = (t: DocumentType): boolean =>
    t === 'passaport' || t === 'documentIdentitatEstranger';
  const adrecaNorm = $derived(
    normalizeAddress({
      viaCode: req.viaCode, nomVia: req.nomVia, numero: req.numero,
      bloc: req.bloc, escala: req.escala, pis: req.pis, porta: req.porta,
      cp: req.cp, provCode: req.provCode, muniIne: req.muniIne,
    })
  );
  const addressFingerprint = $derived(
    [
      req.viaCode,
      req.nomVia.trim(),
      req.numero.trim(),
      req.bloc.trim(),
      req.escala.trim(),
      req.pis.trim(),
      req.porta.trim(),
      req.cp.trim(),
      req.provCode,
      req.muniIne,
    ].join('|')
  );
  const serviceVerified = $derived(
    verifiedAddressFingerprint !== '' && verifiedAddressFingerprint === addressFingerprint
  );
  const adrecaPdf = $derived.by(() => {
    if (!serviceVerified || !verifiedAddress) return adrecaNorm;
    const a = verifiedAddress;
    return {
      pais: a.pais?.code ? a.pais : adrecaNorm.pais,
      provincia: a.provincia?.code ? a.provincia : adrecaNorm.provincia,
      comarca: a.comarca?.code ? a.comarca : adrecaNorm.comarca,
      municipi: a.municipi?.code ? a.municipi : adrecaNorm.municipi,
      codiPostal: a.codiPostal || adrecaNorm.codiPostal,
      tipusVia: a.tipusVia?.code ? a.tipusVia : adrecaNorm.tipusVia,
      nomVia: a.nomVia || adrecaNorm.nomVia,
      numero: a.numero || adrecaNorm.numero,
      // The service deliberately normalizes only the base address.
      bloc: adrecaNorm.bloc,
      escala: adrecaNorm.escala,
      pis: adrecaNorm.pis,
      porta: adrecaNorm.porta,
    };
  });
  const notifEmail = $derived(notif.igualSolicitant ? req.email : notif.email);
  const notifMobil = $derived(notif.igualSolicitant ? req.mobil : notif.mobil);

  function personErrors(p: PersonForm, prefix: string): Record<string, string> {
    const e: Record<string, string> = {};
    if (!p.nom.trim()) e[prefix + 'nom'] = 'Obligatorio';
    if (!p.cognom1.trim()) e[prefix + 'cognom1'] = 'Obligatorio';
    if (!p.numIdentificador.trim()) e[prefix + 'num'] = 'Obligatorio';
    else if (!validarIdentificador(p.tipusIdentificador, p.numIdentificador))
      e[prefix + 'num'] = 'Número de documento no válido (letra de control incorrecta)';
    if (needsPaisDoc(p.tipusIdentificador) && !p.paisDocumentCodi)
      e[prefix + 'pais'] = 'Indica el país del documento';
    return e;
  }

  const errors = $derived.by(() => {
    const e: Record<string, string> = { ...personErrors(req, 'req_') };
    if (req.email && !validarMail(req.email)) e.req_email = 'Correo no válido';
    if (req.mobil && !validarTelefon(req.mobil)) e.req_mobil = 'Deben ser 9 dígitos';
    if (req.fix && !validarTelefon(req.fix)) e.req_fix = 'Deben ser 9 dígitos';
    if (!req.email && !req.mobil && !req.fix)
      e.req_contact = 'Indica al menos un medio de contacto';
    if (req.avisosEmail && !req.email) e.req_email = 'Necesario para recibir avisos por correo';
    if (!req.nomVia.trim()) e.req_nomVia = 'Obligatorio';
    if (!req.numero.trim()) e.req_numero = 'Obligatorio';
    if (!req.cp.trim()) e.req_cp = 'Obligatorio';
    else if (!validarCPostal(req.cp, req.provCode))
      e.req_cp = 'CP no válido o no coincide con la provincia';
    if (!req.muniIne) e.req_muni = 'Obligatorio';

    if (notif.autoritza) {
      if (!notifEmail) e.notif_email = 'Obligatorio';
      else if (!validarMail(notifEmail)) e.notif_email = 'Correo no válido';
      if (!notifMobil) e.notif_mobil = 'Obligatorio';
      else if (!validarTelefon(notifMobil)) e.notif_mobil = 'Deben ser 9 dígitos';
      if (cert.format !== 'E') e.cert_format = 'Con notificación electrónica, el formato debe ser electrónico';
    } else if (cert.format !== 'P') {
      e.cert_format = 'Sin notificación electrónica, el formato debe ser en papel';
    }

    if (cert.qui === 'H') Object.assign(e, personErrors(membre, 'mem_'));

    if (!lopd) e.lopd = 'Debes confirmar la lectura de la información de protección de datos';
    if (!customBase) e.base = 'Carga un formulario oficial recién descargado';
    if (paymentsAvailable.length && !paymentSelected) e.payment = 'Tarifa no seleccionada';
    return e;
  });
  const errorList = $derived(Object.values(errors));

  // esInformat: the original enables verification once these are filled
  const addressReady = $derived(
    !!(req.viaCode && req.nomVia.trim() && req.numero.trim() && req.provCode && req.muniIne &&
       (!req.cp || validarCPostal(req.cp, req.provCode)))
  );

  async function verifyAddress(): Promise<void> {
    verifying = true;
    verifyResult = null;
    try {
      verifyResult = await sendNormalitzarSmart(WS_ENDPOINT, adrecaNorm, {
        log: (m) => console.log(m),
      });
      if (verifyResult.status === 'ok' && verifyResult.normalitzada) applyVerified(verifyResult);
    } catch (e) {
      verifyResult = {
        status: 'unreachable',
        attempts: [{ variant: 'request', error: String(e) }],
      };
    } finally {
      verifying = false;
    }
  }

  function applyVerified(result: NormalizerResult | null = verifyResult): void {
    if (result?.status !== 'ok') return;
    const a = result.adreca;
    if (a.provincia.code) req.provCode = a.provincia.code;
    if (a.municipi.code) req.muniIne = a.municipi.code;
    if (a.tipusVia.code) req.viaCode = a.tipusVia.code;
    if (a.nomVia) req.nomVia = a.nomVia;
    if (a.numero) req.numero = a.numero;
    if (a.codiPostal) req.cp = a.codiPostal;
    req.bloc = a.bloc || req.bloc;
    req.escala = a.escala || req.escala;
    req.pis = a.pis || req.pis;
    req.porta = a.porta || req.porta;
    verifiedAddress = {
      ...a,
      pais: { ...a.pais },
      provincia: { ...a.provincia },
      comarca: { ...a.comarca },
      municipi: { ...a.municipi },
      tipusVia: { ...a.tipusVia },
    };
    verifiedAddressFingerprint = [
      req.viaCode,
      req.nomVia.trim(),
      req.numero.trim(),
      req.bloc.trim(),
      req.escala.trim(),
      req.pis.trim(),
      req.porta.trim(),
      req.cp.trim(),
      req.provCode,
      req.muniIne,
    ].join('|');
  }

  function notificationChanged(): void {
    cert.format = notif.autoritza ? 'E' : 'P';
  }

  function countryName(code: string): string {
    const c = countriesISO.find((x) => x.code === code);
    return c ? c.name : '';
  }

  async function generate(): Promise<void> {
    touched = true;
    done = false;
    fatal = '';
    if (errorList.length) return;
    generating = true;
    try {
      const data: SubmissionData = {
        requeridor: {
          ...req,
          email: req.email, mobil: req.mobil, fix: req.fix,
          paisDocumentNom: countryName(req.paisDocumentCodi),
          adrecaNorm: adrecaPdf,
          serviceVerified,
        },
        notificacio: { autoritza: notif.autoritza, email: notifEmail, mobil: notifMobil },
        certificat: {
          qui: cert.qui,
          idiomaId: cert.idiomaId,
          idiomaNom: IDIOMES.find((i) => i.id === cert.idiomaId)?.nom ?? '',
          format: cert.format,
        },
        membre: { ...membre, paisDocumentNom: countryName(membre.paisDocumentCodi) },
        presencial: false,
        adjuntHereuDescripcio:
          cert.qui === 'H'
            ? 'Documentación acreditativa de la condición de heredero/a del solicitante'
            : '',
        paymentsAvailable,
        paymentSelected,
      };
      const datasets = buildDatasets(skeletonXml, data, { validated: true });
      if (!customBase) throw new Error('Carga primero un formulario oficial recién descargado.');
      const base = customBase.bytes;
      const out = await generateFilledPdf(base, datasets);
      await verifyFilledPdf(base, out, datasets);
      downloadBytes(out, 'JUS007CERT_solicitud.pdf');
      done = true;
    } catch (err) {
      fatal = err instanceof Error ? err.message : String(err);
    } finally {
      generating = false;
    }
  }
</script>

<div class="page">
  <header class="doc">
    <h1>Solicitud de certificación — Registro de parejas estables de Cataluña</h1>
    <p>
      Réplica web del flujo de validación del formulario oficial JUS007CERT. Conserva el PDF
      oficial y añade sus datos XFA en una revisión incremental verificable.
    </p>
  </header>

  <section class="card">
    <h2>0 · Formulario base</h2>
    <p class="hint">
      Cada descarga del formulario lleva un identificador antirrepetición único que la OVT puede
      comprobar al presentar. Si al enviar recibes el error [068], <strong>descarga un formulario
      nuevo desde la misma sesión del trámite</strong> (enlace «Tràmit en línia» → descargar
      formulario) y selecciónalo aquí antes de generar. El repositorio no incluye ningún PDF ni
      identificador de otra persona.
    </p>
    <div class="field c12" style="margin-top: 0.5rem">
      <label for="base-pdf">Formulario oficial recién descargado <span class="req">*</span></label>
      <input id="base-pdf" type="file" accept="application/pdf" onchange={onBaseFile} />
    </div>
    {#if customBase}
      <p class="hint" style="color: var(--ok)">
        Usando <strong>{customBase.name}</strong> — identificador {controlId} — caduca {controlExpiry}
      </p>
    {:else}
      <p class="hint">Debes cargar tu propio formulario antes de generar la solicitud.</p>
    {/if}
    {#if baseError}<div class="errors">{baseError}</div>{/if}
  </section>

  <section class="card">
    <h2>1 · Solicitante</h2>
    <div class="grid">
      <div class="field c4" class:invalid={touched && errors.req_nom}>
        <label for="req-nom">Nombre <span class="req">*</span></label>
        <input id="req-nom" bind:value={req.nom} />
        {#if touched && errors.req_nom}<span class="err">{errors.req_nom}</span>{/if}
      </div>
      <div class="field c4" class:invalid={touched && errors.req_cognom1}>
        <label for="req-cognom1">Primer apellido <span class="req">*</span></label>
        <input id="req-cognom1" bind:value={req.cognom1} />
        {#if touched && errors.req_cognom1}<span class="err">{errors.req_cognom1}</span>{/if}
      </div>
      <div class="field c4">
        <label for="req-cognom2">Segundo apellido</label>
        <input id="req-cognom2" bind:value={req.cognom2} />
      </div>

      <div class="field c4">
        <label for="req-tipus-id">Tipo de documento <span class="req">*</span></label>
        <select id="req-tipus-id" bind:value={req.tipusIdentificador}>
          {#each DOC_TYPES as d}<option value={d.value}>{d.label}</option>{/each}
        </select>
      </div>
      <div class="field c4" class:invalid={touched && errors.req_num}>
        <label for="req-num-id">Número de identificación <span class="req">*</span></label>
        <input id="req-num-id" bind:value={req.numIdentificador} placeholder="DNI, NIE o documento" />
        {#if touched && errors.req_num}<span class="err">{errors.req_num}</span>{/if}
      </div>
      {#if needsPaisDoc(req.tipusIdentificador)}
        <div class="field c4" class:invalid={touched && errors.req_pais}>
          <label for="req-pais-doc">País del documento <span class="req">*</span></label>
          <select id="req-pais-doc" bind:value={req.paisDocumentCodi}>
            <option value="">—</option>
            {#each countriesISO as c}<option value={c.code}>{c.name}</option>{/each}
          </select>
          {#if touched && errors.req_pais}<span class="err">{errors.req_pais}</span>{/if}
        </div>
      {/if}

      <div class="field c4" class:invalid={touched && errors.req_email}>
        <label for="req-email">Correo electrónico</label>
        <input id="req-email" bind:value={req.email} type="email" />
        {#if touched && errors.req_email}<span class="err">{errors.req_email}</span>{/if}
      </div>
      <div class="field c4" class:invalid={touched && errors.req_mobil}>
        <label for="req-mobil">Teléfono móvil</label>
        <input id="req-mobil" bind:value={req.mobil} inputmode="numeric" />
        {#if touched && errors.req_mobil}<span class="err">{errors.req_mobil}</span>{/if}
      </div>
      <div class="field c4" class:invalid={touched && errors.req_fix}>
        <label for="req-fix">Teléfono fijo</label>
        <input id="req-fix" bind:value={req.fix} inputmode="numeric" />
        {#if touched && errors.req_fix}<span class="err">{errors.req_fix}</span>{/if}
      </div>

      <div class="field c12">
        <label class="check-row" style="margin-top: 0.25rem">
          <input type="checkbox" bind:checked={req.avisosEmail} />
          Quiero recibir avisos del estado del trámite por correo electrónico
        </label>
      </div>
    </div>
  </section>

  <section class="card">
    <h2>2 · Dirección del solicitante (España)</h2>
    <p class="hint">
      Usa la denominación oficial de la vía y los códigos internos exigidos por el formulario.
    </p>
    <div class="grid">
      <div class="field c3">
        <label for="req-via">Tipo de vía <span class="req">*</span></label>
        <select id="req-via" bind:value={req.viaCode}>
          {#each viaTypes as v}<option value={v.code}>{v.name}</option>{/each}
        </select>
      </div>
      <div class="field c6" class:invalid={touched && errors.req_nomVia}>
        <label for="req-nom-via">Nombre de la vía <span class="req">*</span></label>
        <input id="req-nom-via" bind:value={req.nomVia} />
        {#if touched && errors.req_nomVia}<span class="err">{errors.req_nomVia}</span>{/if}
      </div>
      <div class="field c3" class:invalid={touched && errors.req_numero}>
        <label for="req-numero">Número <span class="req">*</span></label>
        <input id="req-numero" bind:value={req.numero} />
        {#if touched && errors.req_numero}<span class="err">{errors.req_numero}</span>{/if}
      </div>

      <div class="field c3"><label for="req-bloc">Bloque</label><input id="req-bloc" bind:value={req.bloc} /></div>
      <div class="field c3"><label for="req-escala">Escalera</label><input id="req-escala" bind:value={req.escala} /></div>
      <div class="field c3"><label for="req-pis">Piso</label><input id="req-pis" bind:value={req.pis} /></div>
      <div class="field c3"><label for="req-porta">Puerta</label><input id="req-porta" bind:value={req.porta} /></div>

      <div class="field c3" class:invalid={touched && errors.req_cp}>
        <label for="req-cp">Código postal <span class="req">*</span></label>
        <input id="req-cp" bind:value={req.cp} inputmode="numeric" maxlength="5" />
        {#if touched && errors.req_cp}<span class="err">{errors.req_cp}</span>{/if}
      </div>
      <div class="field c4">
        <label for="req-provincia">Provincia <span class="req">*</span></label>
        <select
          id="req-provincia"
          bind:value={req.provCode}
          onchange={() => { req.muniIne = ''; }}
        >
          {#each provinces as p}<option value={p.code}>{p.name}</option>{/each}
        </select>
      </div>
      <div class="field c5" class:invalid={touched && errors.req_muni}>
        <label for="req-municipi">Población <span class="req">*</span></label>
        <select id="req-municipi" bind:value={req.muniIne}>
          <option value="">—</option>
          {#each munis as m}<option value={m.ine}>{m.name}</option>{/each}
        </select>
        {#if touched && errors.req_muni}<span class="err">{errors.req_muni}</span>{/if}
      </div>

      {#if comarca}
        <div class="field c4">
          <label for="req-comarca">Comarca (automática)</label>
          <input id="req-comarca" value={comarca.name} readonly />
        </div>
      {/if}
    </div>
    {#if req.nomVia && req.numero && req.muniIne}
      <div class="normalized">
        Dirección estructurada: <strong>{addressToString(adrecaNorm)}</strong>
        {#if serviceVerified}<span style="color: var(--ok)"> · verificada por el servicio Gencat ✓</span>{/if}
      </div>
    {/if}

    <div style="margin-top: 0.9rem; display: flex; gap: 0.75rem; align-items: center">
      <button
        type="button"
        class="copybtn"
        style="font-size: 0.85rem; padding: 0.45rem 0.9rem"
        disabled={!addressReady || verifying}
        onclick={verifyAddress}
      >
        {verifying ? 'Verificando…' : 'Verificar dirección (servicio Gencat)'}
      </button>
      {#if !addressReady}
        <span class="hint">Rellena tipo de vía, nombre, número, provincia y población primero.</span>
      {/if}
    </div>

    {#if verifyResult}
      {#if verifyResult.status === 'ok' && verifyResult.normalitzada}
        <div class="normalized" style="margin-top: 0.75rem">
          El servicio ha normalizado la dirección como:
          <strong>
            {verifyResult.adreca.tipusVia.name} {verifyResult.adreca.nomVia},
            {verifyResult.adreca.numero || req.numero}. {verifyResult.adreca.codiPostal || req.cp}
            {verifyResult.adreca.municipi.name} ({verifyResult.adreca.provincia.name})
          </strong>
          {#if verifyResult.triedNomVia && verifyResult.triedNomVia !== req.nomVia}
            <div class="hint">
              Aceptada con el nombre de vía «{verifyResult.triedNomVia}» (ajustado
              automáticamente).
            </div>
          {/if}
          {#if verifyResult.triedTipusViaNom && verifyResult.triedTipusViaNom !== adrecaNorm.tipusVia.name}
            <div class="hint">
              El servicio heredado ha aceptado la denominación catalana del tipo de vía
              «{verifyResult.triedTipusViaNom}» para el código {req.viaCode}.
            </div>
          {/if}
          {#if verifyResult.numeroDropped}
            <div class="hint" style="color: var(--accent)">
              Atención: la vía se ha normalizado pero el número {req.numero} no consta en el
              callejero del servicio. Se conserva tu número; verifica que sea correcto.
            </div>
          {/if}
          <div class="hint" style="margin-top: 0.5rem">
            La respuesta normalizada se ha aplicado y se guardará en el PDF.
          </div>
        </div>
      {:else if verifyResult.status === 'ok'}
        <div class="errors" style="margin-top: 0.75rem">
          El servicio no ha podido normalizar esta dirección tras probar
          {verifyResult.sweep?.length ?? 1} variantes (nombre con/sin artículo y acentos, con/sin
          CP y número, y las dos codificaciones SOAP del formulario original).
          <strong>Esto no bloquea la solicitud:</strong> el formulario oficial nunca exigió la
          normalización para validar — era una ayuda opcional. El PDF se generará con tu
          dirección tal cual (con los códigos oficiales) y con
          <code>normalitzada="false"</code>, igual que hacía el formulario original en este caso.
          {#if verifyResult.avisos?.length}
            <div style="margin-top: 0.5rem"><strong>Detalle del servicio:</strong>
              <ul>
                {#each verifyResult.avisos as a}<li>{a}</li>{/each}
              </ul>
            </div>
          {/if}
          <div class="hint">
            Respuesta completa del servicio en la consola del navegador (F12 →
            «[normalitzador] raw»).
          </div>
        </div>
      {:else if verifyResult.status === 'ko'}
        <div class="errors" style="margin-top: 0.75rem">
          Respuesta del servicio: {verifyResult.missatge || 'error'}
          {#if verifyResult.codiError}(código {verifyResult.codiError}){/if}
          <div class="hint">
            Si el error persiste, la solicitud puede presentarse igualmente con la dirección
            estructurada y sus códigos oficiales.
          </div>
        </div>
      {:else}
        <div class="errors" style="margin-top: 0.75rem">
          No se ha podido contactar con el servicio de normalización (¿estás ejecutando
          <code>npm run dev</code>? El proxy /ovt solo existe en el servidor de desarrollo). Se
          usará la dirección estructurada, que incluye los mismos códigos oficiales.
          <div class="hint">Detalle técnico en la consola del navegador y con npm run test:ws.</div>
        </div>
      {/if}
    {/if}
  </section>

  <section class="card">
    <h2>3 · Notificación electrónica</h2>
    <div class="check-row" style="margin-bottom: 0.75rem">
      <label>
        <input type="checkbox" bind:checked={notif.autoritza} onchange={notificationChanged} />
        Acepto recibir notificación electrónica de los actos administrativos relacionados con esta
        solicitud
      </label>
    </div>
    <div class="check-row" style="margin-bottom: 0.75rem">
      <label>
        <input type="checkbox" bind:checked={notif.igualSolicitant} />
        Usar el correo y móvil del solicitante
      </label>
    </div>
    {#if !notif.igualSolicitant}
      <div class="grid">
        <div class="field c6" class:invalid={touched && errors.notif_email}>
          <label for="notif-email">Correo electrónico <span class="req">*</span></label>
          <input id="notif-email" bind:value={notif.email} type="email" />
          {#if touched && errors.notif_email}<span class="err">{errors.notif_email}</span>{/if}
        </div>
        <div class="field c6" class:invalid={touched && errors.notif_mobil}>
          <label for="notif-mobil">Teléfono móvil <span class="req">*</span></label>
          <input id="notif-mobil" bind:value={notif.mobil} inputmode="numeric" />
          {#if touched && errors.notif_mobil}<span class="err">{errors.notif_mobil}</span>{/if}
        </div>
      </div>
    {:else if touched && (errors.notif_email || errors.notif_mobil)}
      <div class="errors">
        Para la notificación electrónica hacen falta correo y móvil válidos del solicitante
        (sección 1).
      </div>
    {/if}
  </section>

  <section class="card">
    <h2>4 · Certificación solicitada</h2>
    <div class="radio-row" style="margin-bottom: 1rem">
      <label>
        <input type="radio" bind:group={cert.qui} value="M" />
        Soy miembro de la pareja sobre la que solicito la certificación
      </label>
      <label>
        <input type="radio" bind:group={cert.qui} value="H" />
        Soy heredero/a legal de una de las personas miembros
      </label>
    </div>
    {#if cert.qui === 'H'}
      <p class="hint">
        Como heredero/a deberás aportar la documentación acreditativa de tu condición junto con la
        solicitud.
      </p>
      <h2 style="margin-top: 1rem">Persona miembro de la pareja</h2>
      <div class="grid">
        <div class="field c4" class:invalid={touched && errors.mem_nom}>
          <label for="mem-nom">Nombre <span class="req">*</span></label>
          <input id="mem-nom" bind:value={membre.nom} />
          {#if touched && errors.mem_nom}<span class="err">{errors.mem_nom}</span>{/if}
        </div>
        <div class="field c4" class:invalid={touched && errors.mem_cognom1}>
          <label for="mem-cognom1">Primer apellido <span class="req">*</span></label>
          <input id="mem-cognom1" bind:value={membre.cognom1} />
          {#if touched && errors.mem_cognom1}<span class="err">{errors.mem_cognom1}</span>{/if}
        </div>
        <div class="field c4">
          <label for="mem-cognom2">Segundo apellido</label>
          <input id="mem-cognom2" bind:value={membre.cognom2} />
        </div>
        <div class="field c4">
          <label for="mem-tipus-id">Tipo de documento <span class="req">*</span></label>
          <select id="mem-tipus-id" bind:value={membre.tipusIdentificador}>
            {#each DOC_TYPES as d}<option value={d.value}>{d.label}</option>{/each}
          </select>
        </div>
        <div class="field c4" class:invalid={touched && errors.mem_num}>
          <label for="mem-num-id">Número de identificación <span class="req">*</span></label>
          <input id="mem-num-id" bind:value={membre.numIdentificador} />
          {#if touched && errors.mem_num}<span class="err">{errors.mem_num}</span>{/if}
        </div>
        {#if needsPaisDoc(membre.tipusIdentificador)}
          <div class="field c4" class:invalid={touched && errors.mem_pais}>
            <label for="mem-pais-doc">País del documento <span class="req">*</span></label>
            <select id="mem-pais-doc" bind:value={membre.paisDocumentCodi}>
              <option value="">—</option>
              {#each countriesISO as c}<option value={c.code}>{c.name}</option>{/each}
            </select>
            {#if touched && errors.mem_pais}<span class="err">{errors.mem_pais}</span>{/if}
          </div>
        {/if}
      </div>
    {/if}

    <div class="grid" style="margin-top: 1rem">
      <div class="field c4">
        <label for="cert-idioma">Idioma del certificado <span class="req">*</span></label>
        <select id="cert-idioma" bind:value={cert.idiomaId}>
          {#each IDIOMES as i}<option value={i.id}>{i.nom}</option>{/each}
        </select>
      </div>
      <div class="field c8">
        <div id="cert-format-label" class="group-label">Formato <span class="req">*</span></div>
        <div class="radio-row" style="padding-top: 0.4rem" role="group" aria-labelledby="cert-format-label">
          <label>
            <input type="radio" bind:group={cert.format} value="P" disabled={notif.autoritza} />
            En papel
          </label>
          <label>
            <input type="radio" bind:group={cert.format} value="E" disabled={!notif.autoritza} />
            En formato electrónico
          </label>
        </div>
      </div>
    </div>
  </section>

  <section class="card">
    <h2>5 · Tasa</h2>
    {#if !customBase}
      <p class="hint">Carga el formulario oficial para leer la tarifa vigente.</p>
    {:else if paymentsAvailable.length === 0}
      <p class="hint">Este trámite no lleva tasa asociada.</p>
    {:else}
      <div class="payment-box">
        {#each paymentsAvailable as p}
          <div>
            <strong>{p.tipus}</strong> — {p.import} €
            {#if paymentsAvailable.length === 1}<span class="hint">
              (única tarifa: seleccionada automáticamente, igual que hace el formulario oficial)
            </span>{/if}
          </div>
        {/each}
      </div>
      <p class="hint" style="margin-bottom: 0">
        El pago se realiza <em>después</em> de presentar la solicitud: la OVT genera la carta de
        pago con la referencia (RIN) y el código de barras. Ese campo lo rellena el servidor, no la
        solicitud.
      </p>
    {/if}
  </section>

  <section class="card">
    <h2>6 · Protección de datos y validación</h2>
    <div class="check-row">
      <label class:invalid={touched && errors.lopd}>
        <input type="checkbox" bind:checked={lopd} />
        He leído la información básica sobre protección de datos personales incluida en el
        formulario <span class="req">*</span>
      </label>
    </div>
    {#if touched && errors.lopd}<div class="err" style="color: var(--accent); font-size: 0.75rem">
        {errors.lopd}
      </div>{/if}
    <p class="hint">
      El PDF se genera siempre con el estado validado y bloqueado que establece el botón
      «Validar» del formulario oficial. En el flujo en línea, la firma y la fecha se incorporan al
      identificarse y presentar la solicitud, no en los campos de firma manual.
    </p>
  </section>

  {#if touched && errorList.length}
    <div class="errors">
      <strong>Revisa estos puntos ({errorList.length}):</strong>
      <ul>
        {#each errorList as e}<li>{e}</li>{/each}
      </ul>
    </div>
  {/if}
  {#if fatal}
    <div class="errors"><strong>Error generando el PDF:</strong> {fatal}</div>
  {/if}
  {#if done}
    <div class="success">
      PDF generado y descargado (<code>JUS007CERT_solicitud.pdf</code>). Revísalo y preséntalo en el
      trámite en línea de la OVT.
    </div>
  {/if}

  <div class="actions">
    <button class="primary" onclick={generate} disabled={generating || !customBase}>
      {generating ? 'Generando…' : 'Generar PDF de la solicitud'}
    </button>
    <span class="hint">Todo se procesa en tu navegador; no se envía nada a ningún servidor.</span>
  </div>
</div>
