// Builds the XFA datasets packet exactly as Acrobat would after filling + validating
// the original JUS007CERT form. Structure, element order, namespaces and attributes
// follow the dd:dataDescription embedded in the PDF (the authoritative schema the
// OVT server validates against):
//   - tipusUsuari / tipusDocument / normalitzada / esSignatari are ATTRIBUTES
//   - Cos child order: Requeridor, Contingut, [Pagament], Notificacio
//   - person/address elements live in the gr/comuns namespace
//   - empty optional elements are pruned (dd:nullType="exclude"), like Acrobat does
//   - Cos.Pagament carries the two hidden defaults from the XFA template; its
//     optional Concepte/RIN is absent until the OVT returns a payment letter.
import { validatePaymentSelection } from './payments.ts';
import type {
  ApplicantData,
  NormalizedAddress,
  PersonDocumentData,
  SubmissionData,
} from './types.ts';

const NS_COMUNS = 'http://gencat.net/scsp/esquemes/productes/gr/comuns';

interface ElementOptions {
  attrs?: Record<string, unknown>;
  required?: boolean;
  ns?: string | null;
}

interface DocumentOptions {
  ns?: string | null;
  autoSpain?: boolean;
}

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// element helper: returns '' when content is empty and the element is optional
function el(
  name: string,
  content: string | null | undefined,
  { attrs = {}, required = false, ns = null }: ElementOptions = {}
): string {
  const inner = content ?? '';
  if (!required && inner === '') return '';
  let a = ns ? ` xmlns="${ns}"` : '';
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined && v !== null && v !== '') a += ` ${k}="${esc(v)}"`;
  }
  return inner === '' ? `<${name}${a}/>` : `<${name}${a}>${inner}</${name}>`;
}
const txt = (name: string, value: unknown, opts: ElementOptions = {}): string =>
  el(name, esc(value ?? ''), opts);

function codiNom(
  name: string,
  code: unknown,
  nom: unknown,
  { required = false, ns = null }: ElementOptions = {}
): string {
  const inner = txt('CodiINE', code) + txt('Nom', nom, { required });
  if (!required && inner === '') return '';
  return el(name, inner, { required: true, ns });
}

// <Document tipusDocument="..."><PaisDocument>...</PaisDocument><Identificador/></Document>
// autoSpain: assignarValorsDocumentPaisBuit fills ES/España for empty-country NIF docs
function documentEl(
  d: Partial<PersonDocumentData>,
  { ns = null, autoSpain = false }: DocumentOptions = {}
): string {
  let code = d.paisDocumentCodi, nom = d.paisDocumentNom;
  if (autoSpain && d.tipusIdentificador === 'nif' && !code) {
    code = 'ES';
    nom = 'España';
  }
  const pais =
    code || nom
      ? el('PaisDocument', txt('CodiINE', code) + txt('Nom', nom, { required: true }), { required: true })
      : '';
  return el('Document', pais + txt('Identificador', d.numIdentificador, { required: true }), {
    required: true,
    ns,
    attrs: { tipusDocument: d.tipusIdentificador },
  });
}

function adrecaEl(n: NormalizedAddress, serviceVerified: boolean): string {
  const inner =
    codiNom('Pais', n.pais.code, n.pais.name, { required: true }) +
    codiNom('Provincia', n.provincia.code, n.provincia.name) +
    codiNom('Comarca', n.comarca.code, n.comarca.name) +
    codiNom('Municipi', n.municipi.code, n.municipi.name, { required: true }) +
    txt('CodiPostal', n.codiPostal) +
    (n.tipusVia.code || n.tipusVia.name
      ? el('TipusVia', txt('CodiArvato', n.tipusVia.code) + txt('Descripcio', n.tipusVia.name), { required: true })
      : '') +
    txt('NomVia', n.nomVia, { required: true }) +
    txt('Numero', n.numero) +
    txt('Bloc', n.bloc) +
    txt('Escala', n.escala) +
    txt('Pis', n.pis) +
    txt('Porta', n.porta);
  // validarFormulari() calls assignarValorsAdreces(), which always materializes
  // this attribute. It is true only after accepting a successful service result.
  return el('Adreca', inner, {
    required: true,
    attrs: { normalitzada: serviceVerified ? 'true' : 'false' },
  });
}

function assertSubmissionData(data: SubmissionData): void {
  const r = data.requeridor;
  if (r.adrecaNorm?.pais?.code !== '108') {
    throw new Error('La dirección española debe usar el código INE 108.');
  }
  if (data.certificat.qui !== 'M' && data.certificat.qui !== 'H') {
    throw new Error('La certificación debe solicitarse como miembro (M) o heredero/a (H).');
  }
  if (data.notificacio.autoritza && data.certificat.format !== 'E') {
    throw new Error('Con notificación electrónica, el formato del certificado debe ser electrónico.');
  }
  if (!data.notificacio.autoritza && data.certificat.format !== 'P') {
    throw new Error('Sin notificación electrónica, el formato del certificado debe ser en papel.');
  }
  if (data.notificacio.autoritza && (!data.notificacio.email || !data.notificacio.mobil)) {
    throw new Error('La notificación electrónica requiere correo y teléfono móvil.');
  }
  if (data.certificat.qui === 'H') {
    const p = data.membre;
    if (!p?.nom || !p?.cognom1 || !p?.tipusIdentificador || !p?.numIdentificador) {
      throw new Error('La solicitud como heredero/a requiere identificar a la persona miembro.');
    }
  }
}

export function buildCos(data: SubmissionData): string {
  const r = data.requeridor;

  const particularEl = ({ includeRebreAvisos }: { includeRebreAvisos: boolean }): string =>
    el(
      'Particular',
      txt('Nom', r.nom, { required: true }) +
        txt('Cognom1', r.cognom1, { required: true }) +
        documentEl(r, { autoSpain: true }) +
        txt('Cognom2', r.cognom2) +
        adrecaEl(r.adrecaNorm, r.serviceVerified) +
        txt('Telefon1', r.fix) +
        txt('Telefon2', r.mobil) +
        txt('AdrecaElectronica', r.email) +
        txt('RolAcreditacio', '1') +
        (includeRebreAvisos
          ? txt('RebreAvisos', r.avisosEmail && r.email ? 'adrecaElectronica' : '')
          : ''),
      // assignarEsSignatari: first pass sets Requeridor and DadesContacte to
      // false; the true pass only runs for forms with mandatory signature.
      { required: true, ns: NS_COMUNS, attrs: { esSignatari: 'false' } }
    );

  const particular = particularEl({ includeRebreAvisos: true });

  const requeridor = el('Requeridor', particular, {
    required: true,
    // assignarValorsRepresenta() writes false because this form has no
    // representation flow.
    attrs: { tipusUsuari: 'particular', validarRepresentacio: 'false' },
  });

  // SUB_PERSONA_MEMBRE is shown only for the heir flow. When the applicant is
  // a member, Acrobat hides and clears it instead of copying the applicant.
  const p = data.membre;
  const dadesPersona =
    data.certificat.qui === 'H'
      ? el(
          'DadesPersona',
          txt('Nom', p.nom, { required: true, ns: NS_COMUNS }) +
            txt('Cognom1', p.cognom1, { required: true, ns: NS_COMUNS }) +
            documentEl(p, { ns: NS_COMUNS }) +
            txt('Cognom2', p.cognom2, { ns: NS_COMUNS }),
          { required: true }
        )
      : '';

  const certificacio = el(
    'Certificacio',
    el(
      'IdiomaCertificat',
      txt('Id', data.certificat.idiomaId, { required: true }) +
        txt('Nom', data.certificat.idiomaNom, { required: true }),
      { required: true }
    ) +
      txt('FormatCertificat', data.certificat.format, { required: true }) +
      txt('BtnSollicita', data.certificat.qui, { required: true }) +
      dadesPersona,
    { required: true }
  );

  // Only meaningful for the heir flow; all four children are required by the schema.
  const adjuntsPresencial =
    data.presencial && data.certificat.qui === 'H'
      ? el(
          'AdjuntsPresencial',
          el(
            'Adjunt',
            txt('CheckMarcat', '0', { required: true }) +
              txt('Rol', 'HEREU', { required: true }) +
              txt('Descripcio', data.adjuntHereuDescripcio, { required: true }) +
              txt('Presencia', 'true', { required: true }),
            { required: true }
          ),
          { required: true }
        )
      : '';

  // LocalitatData is required by the embedded data description. Its fields are
  // hidden and empty in the online modality; they are populated only in the
  // separate presencial flow.
  const localitatData = el(
    'LocalitatData',
    txt('Localitat', data.presencial ? data.signatura?.localitat : '', { required: true }) +
      txt('Data', data.presencial ? data.signatura?.dataISO : '', { required: true }),
    { required: true }
  );

  const contingut = el(
    'Contingut',
    el('DadesParticulars', certificacio + adjuntsPresencial + localitatData, { required: true }),
    { required: true }
  );

  // Hidden template defaults under PAGAMENTS.VALORS_CFG.
  const pagament = '<Pagament tipusMitja="03" realitzaPagament="false"/>';

  const notificacio = el(
    'Notificacio',
    txt('AutoritzaNotificacio', data.notificacio.autoritza ? '1' : '0', {
      required: true,
      ns: NS_COMUNS,
    }) +
      txt('AdrecaElectronica', data.notificacio.autoritza ? data.notificacio.email : '', {
        ns: NS_COMUNS,
      }) +
      txt('TelefonMobil', data.notificacio.autoritza ? data.notificacio.mobil : '', {
        ns: NS_COMUNS,
      }),
    { required: true }
  );

  // BTN_VALIDAR first calls assignarValorsContacte(oPanellRequeridor). It sets
  // DadesContacte.tipusUsuari, removes any old person variant, deep-clones the
  // requester's active person node, and clears only the clone's RebreAvisos.
  // This happens before the generic validation pipeline and is portal-visible
  // business data, not merely XFA runtime state.
  const infoServei =
    '<InfoServei volRebreAvis="0">' +
    `<comuns:DadesContacte tipusUsuari="particular" xmlns:comuns="${NS_COMUNS}">` +
    particularEl({ includeRebreAvisos: false }) +
    '</comuns:DadesContacte>' +
    '</InfoServei>';

  return el('Cos', requeridor + contingut + pagament + notificacio + infoServei, {
    required: true,
  });
}

// ---- Capcalera / DadesTramit enrichment written by carregaDades() on Validar ----
// Constants come from scoGSITPar in the production PDF (shared GSIT fragment values).
const CAP_DESTI =
  `<Desti><IdentificadorDesti xmlns="${NS_COMUNS}">Desti12</IdentificadorDesti>` +
  `<SubIdentificador xmlns="${NS_COMUNS}" tipusSubIdentificador="SubId0"/>` +
  `<CodiINE10 xmlns="${NS_COMUNS}">0987654227</CodiINE10>` +
  `<UnitatRegistre xmlns="${NS_COMUNS}">Unitat2</UnitatRegistre>` +
  `<OficinaRegistre xmlns="${NS_COMUNS}">1111</OficinaRegistre></Desti>`;

const CAP_CLASSIFICACIO =
  `<ClassificacioFuncional xmlns="${NS_COMUNS}">` +
  '<NomProcediment>PROC_A</NomProcediment><TipusDocument>aco</TipusDocument>' +
  '<Seguretat><SensibilitatDadesLOPD>basic</SensibilitatDadesLOPD>' +
  '<NivellClassificacioEvidencial>1</NivellClassificacioEvidencial>' +
  '<NivellSeguretat>public</NivellSeguretat></Seguretat></ClassificacioFuncional>';

const DADES_AVISOS = (() => {
  const grp = (n: string): string =>
    `<${n}><AdrecaElectronica>0</AdrecaElectronica><AdrecaPostal>0</AdrecaPostal>` +
    `<Telefon>0</Telefon><Fax>0</Fax><SMS>0</SMS></${n}>`;
  return '<Avisos>' + grp('CanviEstat') + grp('Resolt') + grp('Rebut') + '</Avisos>';
})();

function capRequeridor(r: ApplicantData): string {
  // carregarDadesCapçaleraRequeridor copies the applicant's document data
  // (after assignarPaisDocumentPersones has filled ES/España for NIF)
  let code = r.paisDocumentCodi, nom = r.paisDocumentNom;
  if (r.tipusIdentificador === 'nif' && !code) {
    code = 'ES';
    nom = 'España';
  }
  const pais =
    code || nom
      ? `<PaisDocument><CodiINE>${esc(code)}</CodiINE><Nom>${esc(nom)}</Nom></PaisDocument>`
      : '';
  return (
    '<Requeridor tipusUsuari="particular">' +
    `<Identificador xmlns="${NS_COMUNS}" tipusDocument="${esc(r.tipusIdentificador)}">` +
    pais +
    `<Identificador>${esc(r.numIdentificador)}</Identificador></Identificador></Requeridor>`
  );
}

// ---- Full datasets from the embedded skeleton ------------------------------
export function buildDatasets(
  skeletonXml: string,
  data: SubmissionData,
  { validated = true }: { validated?: boolean } = {}
): string {
  assertSubmissionData(data);
  // Operate only on the <xfa:data> region; the dd:dataDescription that follows it
  // also contains DadesTramit/Cos element names and must stay untouched.
  const dataEnd = skeletonXml.indexOf('</xfa:data>');
  if (dataEnd === -1) throw new Error('xfa:data section not found in skeleton');
  let head = skeletonXml.slice(0, dataEnd);
  const tail = skeletonXml.slice(dataEnd);

  if (/<Cos[\s>]/.test(head)) throw new Error('skeleton data already contains <Cos>');

  // 1) payment: fill ImportEscollit exactly like defPagamentUnic does
  const payErrors = validatePaymentSelection(data.paymentsAvailable, data.paymentSelected);
  if (payErrors.length) throw new Error(payErrors.join(' '));
  if (data.paymentSelected) {
    head = head.replace(
      /<ImportEscollit>[\s\S]*?<\/ImportEscollit>/,
      `<ImportEscollit><TipusPagament>${esc(data.paymentSelected.tipus)}</TipusPagament><Import>${esc(
        data.paymentSelected.import
      )}</Import></ImportEscollit>`
    );
  }

  // 2) Everything Validar writes on success (carregaDades + defValorsAvisos +
  //    defFormulariValidat), in schema order:
  if (validated) {
    // DadesTramit.Avisos (all "0"), schema position: before Locale
    if (!/<Locale>/.test(head)) throw new Error('<Locale> anchor not found');
    head = head.replace('<Locale>', DADES_AVISOS + '<Locale>');
    // VersioFormulari + EsBloquejat: between Versio and Pla
    if (!/<Pla>/.test(head)) throw new Error('<Pla> anchor not found in DadesTramit');
    head = head.replace(
      '<Pla>',
      '<VersioFormulari>2016</VersioFormulari><EsBloquejat>true</EsBloquejat><Pla>'
    );
    // Capcalera: Requeridor + Desti after Idioma
    if (!/<\/Idioma>/.test(head)) throw new Error('</Idioma> anchor not found in Capcalera');
    head = head.replace('</Idioma>', '</Idioma>' + capRequeridor(data.requeridor) + CAP_DESTI);
    // Capcalera.Objecte: ClassificacioFuncional after VersioNegoci
    if (!/<\/Objecte>/.test(head)) throw new Error('</Objecte> anchor not found in Capcalera');
    head = head.replace('</Objecte>', CAP_CLASSIFICACIO + '</Objecte>');
  }

  // 3) user data: Cos goes after Capcalera, right before the root close
  const rootClose = '</GSIT_PICA_GRO_SOLLICITUD>';
  const idx = head.lastIndexOf(rootClose);
  if (idx === -1) throw new Error('root element close not found in skeleton data');
  head = head.slice(0, idx) + buildCos(data) + head.slice(idx);

  return head + tail;
}
