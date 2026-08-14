// Client for the real Gencat address-normalization service used by the original
// form: GestorFormularis.invocarServei("normalitzarAdreca") at ovt.gencat.cat.
// Ported from scoGSITNormalitzador.generaXML + scoGSITExt.invocarServeiNegoci.
//
// The original called it via Acrobat's Net.SOAP (Axis-era WSDL, no longer served),
// so the exact wire encoding must be probed: sendNormalitzar() tries the plausible
// encodings in order and returns the first response that parses as a
// ServeiNegociResposta. Run `npm run test:ws` to see which variant your network
// gets an answer from.

import { viaNameForCodeCatalan } from './address.ts';
import type {
  NormalizedAddress,
  NormalizerAttempt,
  NormalizerOptions,
  NormalizerResult,
  ParsedNormalizerResponse,
  XmlDocumentLike,
  XmlDomParserConstructor,
} from './types.ts';

const NS_SN = 'http://gencat.net/scsp/esquemes/productes/gf/serveinegoci';

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
function tagIf(name: string, v: unknown): string {
  return v === undefined || v === null || v === '' ? '' : `<${name}>${v}</${name}>`;
}
function txtIf(name: string, v: unknown): string {
  return v === undefined || v === null || v === '' ? '' : `<${name}>${esc(v)}</${name}>`;
}

// Exactly scoGSITNormalitzador.generaXML (empty parts skipped, same order).
export function buildPeticio(
  n: NormalizedAddress,
  { idioma = 'es_ES', versio = '2016' }: { idioma?: string; versio?: string } = {}
): string {
  const capcalera = tagIf(
    'Capcalera',
    txtIf('NomServei', 'normalitzarAdreca') +
      txtIf('IdPeticio', `GSITGF-JUS007-CERT-${versio}`) +
      txtIf('CodiTramit', 'JUS007') +
      txtIf('CodiModalitat', 'CERT') +
      txtIf('VersioFormulari', versio) +
      txtIf('Idioma', idioma)
  );
  let cos = '';
  if (n.pais?.code) cos += tagIf('Pais', txtIf('CodiINE', n.pais.code) + txtIf('Nom', n.pais.name));
  if (n.provincia?.code)
    cos += tagIf('Provincia', txtIf('CodiINE', n.provincia.code) + txtIf('Nom', n.provincia.name));
  if (n.comarca?.code)
    cos += tagIf('Comarca', txtIf('CodiINE', n.comarca.code) + txtIf('Nom', n.comarca.name));
  if (n.municipi?.code)
    cos += tagIf('Municipi', txtIf('CodiINE', n.municipi.code) + txtIf('Nom', n.municipi.name));
  if (n.codiPostal) cos += txtIf('CodiPostal', n.codiPostal);
  if (n.tipusVia?.code)
    cos += tagIf('TipusVia', txtIf('CodiArvato', n.tipusVia.code) + txtIf('Nom', n.tipusVia.name));
  cos += txtIf('NomVia', n.nomVia);
  cos += txtIf('Numero', n.numero);
  cos += txtIf('Bloc', n.bloc);
  cos += txtIf('Escala', n.escala);
  cos += txtIf('Pis', n.pis);
  cos += txtIf('Porta', n.porta);
  return tagIf('ServeiNegociPeticio', capcalera + tagIf('Cos', tagIf('Adreca', cos)));
}

const SOAP_OPEN =
  '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" ' +
  'xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
  '<soapenv:Body>';
const SOAP_CLOSE = '</soapenv:Body></soapenv:Envelope>';

interface WireVariant {
  name: string;
  contentType: string;
  soapAction: string | null;
  body: string;
}

export function wireVariants(peticio: string): WireVariant[] {
  const peticioNS = peticio.replace(
    '<ServeiNegociPeticio>',
    `<ServeiNegociPeticio xmlns="${NS_SN}">`
  );
  return [
    {
      name: 'doc-literal (petition in serveinegoci ns)',
      contentType: 'text/xml; charset=utf-8',
      soapAction: '""',
      body: SOAP_OPEN + peticioNS + SOAP_CLOSE,
    },
    {
      name: 'doc-literal (unqualified petition)',
      contentType: 'text/xml; charset=utf-8',
      soapAction: '""',
      body: SOAP_OPEN + peticio + SOAP_CLOSE,
    },
    {
      name: 'rpc invocarServei(string)',
      contentType: 'text/xml; charset=utf-8',
      soapAction: '"invocarServei"',
      body:
        SOAP_OPEN +
        `<invocarServei xmlns="${NS_SN}"><in0 xsi:type="xsd:string">${esc(peticio)}</in0></invocarServei>` +
        SOAP_CLOSE,
    },
    {
      name: 'plain XML POST (no SOAP)',
      contentType: 'text/xml; charset=utf-8',
      soapAction: null,
      body: peticio,
    },
  ];
}

function textOf(doc: XmlDocumentLike, localName: string): string {
  const els = [
    ...Array.from(doc.getElementsByTagNameNS('*', localName)),
    ...Array.from(doc.getElementsByTagName(localName)),
  ];
  return els.length ? (els[0].textContent ?? '').trim() : '';
}

// Parses a raw HTTP response body into {status:'ok'|'ko'|'unparseable', ...}
export function parseResposta(
  bodyText: string,
  DOMParserImpl?: XmlDomParserConstructor
): ParsedNormalizerResponse {
  const P: XmlDomParserConstructor = DOMParserImpl ?? DOMParser;
  let doc: XmlDocumentLike;
  try {
    doc = new P().parseFromString(bodyText, 'text/xml');
  } catch {
    return { status: 'unparseable' };
  }
  if (!doc || !doc.documentElement) return { status: 'unparseable' };
  try {
    if (doc.getElementsByTagName('parsererror').length) return { status: 'unparseable' };
  } catch {
    /* xmldom has no parsererror elements */
  }
  const codi = textOf(doc, 'CodiResposta');
  if (!codi) return { status: 'unparseable' };
  if (codi !== 'OK') {
    return {
      status: 'ko',
      codiError: textOf(doc, 'CodiError'),
      missatge: textOf(doc, 'MissatgeError'),
    };
  }
  // Cos may be an escaped XML string (the original does XMLData.parse(result.Cos))
  let cosText = textOf(doc, 'Cos');
  let inner: XmlDocumentLike | null;
  try {
    inner = new P().parseFromString(cosText, 'text/xml');
    if (inner.getElementsByTagName('parsererror').length) inner = null;
  } catch {
    inner = null;
  }
  const src = inner ?? doc;
  const get = (n: string): string => textOf(src, n);
  const normalitzada = get('Normalitzada').toUpperCase() === 'TRUE';
  // Collect any service-side warnings/diagnostics (PicaAvis / error blocks) from
  // both the envelope and the inner Cos document, so the UI can show WHY an
  // address failed to normalize instead of a generic message.
  const collect = (d: XmlDocumentLike, names: string[]): string[] => {
    const out: string[] = [];
    for (const n of names) {
      const els = [
        ...Array.from(d.getElementsByTagNameNS('*', n)),
        ...Array.from(d.getElementsByTagName(n)),
      ];
      for (const e of els) {
        const t = (e.textContent ?? '').trim();
        if (t && !out.includes(t)) out.push(t);
      }
    }
    return out;
  };
  const avisos: string[] = [
    ...collect(doc, ['Avis', 'Descripcio', 'Causa', 'MissatgeError', 'MissatgeAvis']),
    ...(inner ? collect(inner, ['Avis', 'Descripcio', 'Causa', 'MissatgeError', 'MissatgeAvis']) : []),
  ].filter((t, i, a) => a.indexOf(t) === i);
  // generaAdrecaNorm field map
  const pick = (parent: string, child: string): string => {
    const els = [
      ...Array.from(src.getElementsByTagNameNS('*', parent)),
      ...Array.from(src.getElementsByTagName(parent)),
    ];
    if (!els.length) return '';
    // namespace-aware child lookup: the service answers with prefixed elements
    // (normalitzador:CodiINE), which plain getElementsByTagName misses
    let c = els[0].getElementsByTagNameNS('*', child);
    if (!c.length) c = els[0].getElementsByTagName(child);
    return c.length ? (c[0].textContent ?? '').trim() : '';
  };
  return {
    status: 'ok',
    normalitzada,
    avisos,
    adreca: {
      pais: { code: pick('Pais', 'CodiINE'), name: pick('Pais', 'Nom') },
      provincia: { code: pick('Provincia', 'CodiINE'), name: pick('Provincia', 'Nom') },
      comarca: { code: pick('Comarca', 'CodiINE'), name: pick('Comarca', 'Nom') },
      municipi: { code: pick('Municipi', 'CodiINE'), name: pick('Municipi', 'Nom') },
      codiPostal: get('CodiPostal'),
      tipusVia: { code: pick('TipusVia', 'CodiArvato'), name: pick('TipusVia', 'Nom') },
      nomVia: get('NomVia'),
      numero: get('Numero'),
      bloc: get('Bloc'),
      escala: get('Escala'),
      pis: get('Pis'),
      porta: get('Porta'),
    },
  };
}

// Tries each wire variant until one yields a parseable ServeiNegociResposta.
// endpoint: in the browser use '/ovt/gsitgf/AppJava/services/GestorFormularis'
// (vite dev proxy); in node use the full https URL.
export async function sendNormalitzar(
  endpoint: string,
  adreca: NormalizedAddress,
  { fetchImpl, DOMParserImpl, log, onlyVariant }: NormalizerOptions = {}
): Promise<NormalizerResult> {
  const f = fetchImpl ?? fetch;
  const peticio = buildPeticio(adreca);
  const attempts: NormalizerAttempt[] = [];
  let variants = wireVariants(peticio);
  if (onlyVariant !== undefined) variants = variants.filter((_, i) => i === onlyVariant);
  for (const v of variants) {
    try {
      const headers: Record<string, string> = { 'Content-Type': v.contentType };
      if (v.soapAction !== null) headers.SOAPAction = v.soapAction;
      const res = await f(endpoint, { method: 'POST', headers, body: v.body });
      const text = await res.text();
      log?.(`[normalitzador] ${v.name}: HTTP ${res.status}, ${text.length} bytes`);
      log?.(`[normalitzador] raw (${v.name}): ${text.slice(0, 2000)}`);
      const parsed = parseResposta(text, DOMParserImpl);
      attempts.push({ variant: v.name, http: res.status, parsed, raw: text.slice(0, 1200) });
      if (parsed.status === 'ok') return { ...parsed, variant: v.name, attempts };
      // A business KO still proves the variant reached the service; keep it as the
      // best candidate but keep trying in case another encoding gets an OK.
    } catch (e) {
      attempts.push({ variant: v.name, error: String(e) });
      log?.(`[normalitzador] ${v.name}: ${e}`);
    }
  }
  const ko = attempts.find((a) => a.parsed?.status === 'ko');
  if (ko?.parsed?.status === 'ko') return { ...ko.parsed, variant: ko.variant, attempts };
  return { status: 'unreachable', attempts };
}

// ---- Smart retry: sweep street-name spellings the gazetteer might expect ----
const ARTICLE_RE = /^(de\s+la|de\s+les|de\s+los|de\s+las|del|de|d'|la|el|les|los|las)\s+/i;

function stripAccents(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '');
}
function titleCase(s: string): string {
  return s.replace(/\S+/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
}

export function nomViaCandidates(nomVia: string): string[] {
  const base = String(nomVia ?? '').trim().replace(/\s+/g, ' ');
  const noArticle = base.replace(ARTICLE_RE, '');
  const cands = [
    base,
    noArticle,
    titleCase(noArticle),
    stripAccents(noArticle),
    stripAccents(base),
    noArticle.toUpperCase(),
  ];
  return [...new Set(cands.filter(Boolean))];
}

// Tries the address as given; if the service answers OK/normalitzada=false,
// first retries the same Arvato code with its Catalan description. The legacy
// service rejects AV/Avenida but accepts AV/Avinguda even with idioma=es_ES.
// It then tries alternate street spellings (and without CP as a last resort).
// Returns the first success, annotated with what worked; else the first response.
export async function sendNormalitzarSmart(
  endpoint: string,
  adreca: NormalizedAddress,
  opts: NormalizerOptions = {}
): Promise<NormalizerResult> {
  const tried: string[] = [];
  let first: NormalizerResult | null = null;
  // The service ignores Bloc/Escala/Pis/Porta (it echoes them back empty), so
  // verify with the base address only; the PDF keeps the user's full detail.
  const base = { ...adreca, bloc: '', escala: '', pis: '', porta: '' };
  const viaNames: string[] = [
    base.tipusVia?.name,
    viaNameForCodeCatalan(base.tipusVia?.code),
  ].filter((v, i, a) => v && a.indexOf(v) === i);
  const queued: Array<{
    key: string;
    viaName: string;
    nomVia: string;
    cp: string;
    numero: string;
  }> = [];
  const queue = (viaName: string, nomVia: string, cp: string, numero: string): void => {
    const key = `${base.tipusVia?.code}|${viaName}|${nomVia}|${cp}|${numero}`;
    if (!queued.some((q) => q.key === key)) queued.push({ key, viaName, nomVia, cp, numero });
  };

  // Preserve the exact request first, then immediately try only the known
  // service-language correction before doing the more expensive spelling sweep.
  for (const viaName of viaNames) queue(viaName, base.nomVia, base.codiPostal, base.numero);
  for (const viaName of viaNames) {
    for (const numero of [base.numero, '']) {
      for (const nomVia of nomViaCandidates(base.nomVia)) {
        for (const cp of [base.codiPostal, '']) queue(viaName, nomVia, cp, numero);
      }
    }
  }

  for (const candidate of queued.slice(0, 24)) {
    const { key, viaName, nomVia, cp, numero } = candidate;
    tried.push(key);
    const attempt = {
      ...base,
      tipusVia: { ...base.tipusVia, name: viaName },
      nomVia,
      codiPostal: cp,
      numero,
    };
    const res = await sendNormalitzar(endpoint, attempt, opts);
    first ??= res;
    opts.log?.(
      `[normalitzador] tried tipusVia="${viaName}" nomVia="${nomVia}" cp="${cp}" num="${numero}" -> ${res.status}${
        res.status === 'ok' ? ' normalitzada=' + res.normalitzada : ''
      }`
    );
    if (res.status === 'ok' && res.normalitzada) {
      return {
        ...res,
        triedTipusViaNom: viaName,
        triedNomVia: nomVia,
        triedCp: cp,
        triedNumero: numero,
        numeroDropped: numero === '' && base.numero !== '',
        sweep: tried,
      };
    }
    if (res.status === 'unreachable') return { ...res, sweep: tried };
  }
  // Last resort: replay the original address through the OTHER wire encodings
  // (the 2016 form used RPC invocarServei(string); the server may route that to
  // a different, real normalizer branch than the document-style request).
  for (const onlyVariant of [2, 3]) {
    const res = await sendNormalitzar(endpoint, base, { ...opts, onlyVariant });
    tried.push(`wire-variant-${onlyVariant}`);
    opts.log?.(`[normalitzador] forced wire variant ${onlyVariant} -> ${res.status}${res.status === 'ok' ? ' normalitzada=' + res.normalitzada : ''}`);
    if (res.status === 'ok' && res.normalitzada) {
      return {
        ...res,
        triedTipusViaNom: base.tipusVia?.name,
        triedNomVia: base.nomVia,
        triedCp: base.codiPostal,
        sweep: tried,
      };
    }
  }
  return first ? { ...first, sweep: tried } : { status: 'unreachable', attempts: [], sweep: tried };
}
