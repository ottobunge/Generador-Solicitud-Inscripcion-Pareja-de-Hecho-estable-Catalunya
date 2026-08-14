// Offline preflight for a generated JUS007CERT PDF. It intentionally reports
// structural facts only and does not print the applicant's personal data.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import type { Element, Node } from '@xmldom/xmldom';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
  decodePDFRawStream,
} from 'pdf-lib';
import { extractDatasets, parseFormControl } from '../src/lib/pdf.ts';
import { parseAvailablePayments, validatePaymentSelection } from '../src/lib/payments.ts';
import {
  validarCPostal,
  validarIdentificador,
  validarMail,
  validarTelefon,
} from '../src/lib/validators.ts';
import type { DocumentType } from '../src/lib/types.ts';

const XFA_DATA = 'http://www.xfa.org/schema/xfa-data/1.0/';
const DD = 'http://ns.adobe.com/data-description/';
const NS_COMUNS = 'http://gencat.net/scsp/esquemes/productes/gr/comuns';

const input = process.argv[2];
if (!input) {
  console.error('Usage: npm run validate:pdf -- path/to/JUS007CERT.pdf');
  process.exit(2);
}

const path = resolve(input);
const bytes = new Uint8Array(readFileSync(path));
const latin1 = new TextDecoder('latin1').decode(bytes);
interface Check {
  level: 'PASS' | 'WARN' | 'FAIL';
  name: string;
  detail: string;
}

interface CanonicalNode {
  namespace: string;
  name: string;
  attrs: Array<[string, string, string]>;
  children: CanonicalNode[];
  text: string;
}

const checks: Check[] = [];
const pass = (name: string, detail = ''): number => checks.push({ level: 'PASS', name, detail });
const warn = (name: string, detail = ''): number => checks.push({ level: 'WARN', name, detail });
const fail = (name: string, detail = ''): number => checks.push({ level: 'FAIL', name, detail });

function elements(node: Node | null | undefined): Element[] {
  const out: Element[] = [];
  for (let child = node?.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) out.push(child as Element);
  }
  return out;
}

function local(node: Node | null | undefined): string {
  return node?.localName || node?.nodeName?.replace(/^.*:/, '') || '';
}

function direct(
  node: Node | null | undefined,
  name: string,
  namespace: string | null = null
): Element | undefined {
  return elements(node).find(
    (child) => local(child) === name && (namespace === null || child.namespaceURI === namespace)
  );
}

function at(node: Node | null | undefined, ...names: string[]): Element | undefined {
  let current: Node | null | undefined = node;
  let result: Element | undefined;
  for (const name of names) {
    result = direct(current, name);
    if (!result) return undefined;
    current = result;
  }
  return result;
}

function value(node: Node | null | undefined): string {
  return String(node?.textContent ?? '').trim();
}

function canonical(
  node: Element | null | undefined,
  ignored: Set<string> = new Set()
): CanonicalNode | null {
  if (!node || ignored.has(local(node))) return null;
  const attrs: Array<[string, string, string]> = [];
  for (let i = 0; i < node.attributes.length; i++) {
    const attr = node.attributes.item(i);
    if (!attr || attr.name === 'xmlns' || attr.name.startsWith('xmlns:')) continue;
    attrs.push([attr.namespaceURI || '', local(attr), attr.value]);
  }
  attrs.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const children: CanonicalNode[] = elements(node)
    .map((child) => canonical(child, ignored))
    .filter((child): child is CanonicalNode => child !== null);
  return {
    namespace: node.namespaceURI || '',
    name: local(node),
    attrs,
    children,
    text: children.length ? '' : value(node),
  };
}

function flattenedSchemaChildren(node: Element): Element[] {
  const out: Element[] = [];
  for (const child of elements(node)) {
    if (child.namespaceURI === DD && local(child) === 'group') {
      out.push(...flattenedSchemaChildren(child));
    } else {
      out.push(child);
    }
  }
  return out;
}

function validateDescription(
  actual: Element,
  schema: Element,
  issues: string[],
  state: { elements: number }
): void {
  state.elements++;
  if (local(actual) !== local(schema) || actual.namespaceURI !== schema.namespaceURI) {
    issues.push(`namespace/name mismatch at ${local(actual)}`);
    return;
  }

  const requiredAttrs = (schema.getAttributeNS(DD, 'reqAttrs') || '')
    .split(/\s+/)
    .filter(Boolean);
  for (const name of requiredAttrs) {
    if (!actual.hasAttribute(name)) issues.push(`${local(actual)} missing required @${name}`);
  }

  const schemaChildren = flattenedSchemaChildren(schema);
  let cursor = 0;
  for (const child of elements(actual)) {
    let match = -1;
    for (let i = cursor; i < schemaChildren.length; i++) {
      if (
        local(child) === local(schemaChildren[i]) &&
        child.namespaceURI === schemaChildren[i].namespaceURI
      ) {
        match = i;
        break;
      }
    }
    if (match === -1) {
      issues.push(`${local(actual)} has unexpected/out-of-order child ${local(child)}`);
      continue;
    }
    validateDescription(child, schemaChildren[match], issues, state);
    const max = schemaChildren[match].getAttributeNS(DD, 'maxOccur');
    cursor = max === '-1' || Number(max) > 1 ? match : match + 1;
  }
}

function extractPacket(pdf: PDFDocument, packetName: string): string {
  const acro = pdf.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
  const xfa = acro.lookup(PDFName.of('XFA'), PDFArray);
  for (let i = 0; i < xfa.size() - 1; i += 2) {
    const packet = xfa.get(i);
    const name =
      packet instanceof PDFString || packet instanceof PDFHexString ? packet.decodeText() : '';
    if (name !== packetName) continue;
    const stream = pdf.context.lookup(xfa.get(i + 1));
    if (!(stream instanceof PDFRawStream)) throw new Error(`${packetName} is not a stream`);
    return new TextDecoder().decode(decodePDFRawStream(stream).decode());
  }
  throw new Error(`XFA packet ${packetName} not found`);
}

let pdf: PDFDocument | undefined;
try {
  pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  pass('PDF parser', `${pdf.getPageCount()} fallback page; ${bytes.length} bytes`);
} catch (error) {
  fail('PDF parser', error instanceof Error ? error.message : String(error));
}

if (pdf) {
  const perms = pdf.catalog.lookup(PDFName.of('Perms'));
  if (perms) pass('Reader Extensions', '/Perms retained');
  else fail('Reader Extensions', 'catalog /Perms is missing');
}

const startxrefs = [...latin1.matchAll(/startxref\s+(\d+)/g)].map((m) => Number(m[1]));
const eofs = [...latin1.matchAll(/%%EOF/g)];
if (startxrefs.length >= 2 && startxrefs.length === eofs.length) {
  pass('Incremental revisions', `${startxrefs.length} chained revisions`);
} else {
  fail('Incremental revisions', `${startxrefs.length} startxref markers and ${eofs.length} EOF markers`);
}

if (startxrefs.length) {
  const lastOffset = startxrefs.at(-1) ?? 0;
  const last = latin1.slice(lastOffset);
  const selfRef = new RegExp(`^\\d+ 0 obj`).test(last);
  const prevMatches = /\/Prev\s+\d+/.test(last);
  const officialWidth = /\/W\s*\[\s*1\s+3\s+1\s*\]/.test(last);
  const officialPredictor =
    /\/DecodeParms\s*<<[^>]*\/Columns\s+5[^>]*\/Predictor\s+12[^>]*>>/.test(last);
  const flate = /\/Filter\s*\/FlateDecode/.test(last);
  if (selfRef && prevMatches && officialWidth && officialPredictor && flate) {
    pass('Latest xref profile', 'matches Generalitat W=[1 3 1], Predictor=12, FlateDecode');
  } else {
    fail(
      'Latest xref profile',
      `self=${selfRef}, Prev=${prevMatches}, W131=${officialWidth}, Predictor12=${officialPredictor}, Flate=${flate}`
    );
  }
}

let datasets = '';
try {
  datasets = await extractDatasets(bytes);
  pass('Active XFA datasets', `${new TextEncoder().encode(datasets).length} decoded bytes`);
} catch (error) {
  fail('Active XFA datasets', error instanceof Error ? error.message : String(error));
}

if (datasets) {
  const parserErrors: string[] = [];
  const dom = new DOMParser({
    onError: (level, message) => {
      if (level !== 'warning') parserErrors.push(message);
    },
  }).parseFromString(datasets, 'application/xml');
  if (parserErrors.length) fail('Datasets XML', parserErrors[0]);
  else pass('Datasets XML', 'well-formed');

  const xfaData = dom.getElementsByTagNameNS(XFA_DATA, 'data').item(0);
  const root = elements(xfaData)[0];
  const descriptions = [...Array(dom.getElementsByTagNameNS(DD, 'dataDescription').length)].map(
    (_, i) => dom.getElementsByTagNameNS(DD, 'dataDescription').item(i)
  );
  const description = descriptions.find(
    (item): item is Element =>
      item !== null && item.getAttributeNS(DD, 'name') === 'GSIT_PICA_GRO_SOLLICITUD'
  );
  const schemaRoot = elements(description)[0];

  if (root && schemaRoot) {
    const issues: string[] = [];
    const state = { elements: 0 };
    validateDescription(root, schemaRoot, issues, state);
    if (issues.length) fail('Embedded data description', issues.slice(0, 3).join('; '));
    else pass('Embedded data description', `${state.elements} elements match namespace/order rules`);
  } else {
    fail('Embedded data description', 'submission root or matching description is absent');
  }

  try {
    const control = parseFormControl(datasets);
    if (/^[0-9a-f]{30}$/i.test(control.identifier)) {
      pass('Anti-replay identifier', `shape valid; expires ${control.expiry}`);
    } else {
      fail('Anti-replay identifier', 'identifier shape is unexpected');
    }
    if (control.tramitId !== 'JUS007') fail('Procedure identity', `found ${control.tramitId}`);
    else pass('Procedure identity', 'JUS007');
  } catch (error) {
    fail('Anti-replay identifier', error instanceof Error ? error.message : String(error));
  }

  const dades = direct(root, 'DadesTramit');
  const cap = direct(root, 'Capcalera');
  const cos = direct(root, 'Cos');
  const req = direct(cos, 'Requeridor');
  const reqPerson = direct(req, 'Particular', NS_COMUNS);
  const contingut = direct(cos, 'Contingut');
  const certificacio = at(contingut, 'DadesParticulars', 'Certificacio');
  const notificacio = direct(cos, 'Notificacio');
  const info = direct(cos, 'InfoServei');
  const contact = direct(info, 'DadesContacte', NS_COMUNS);
  const contactPerson = direct(contact, 'Particular', NS_COMUNS);
  const address = direct(reqPerson, 'Adreca', NS_COMUNS);
  const document = direct(reqPerson, 'Document', NS_COMUNS);
  const rawDocumentType = document?.getAttribute('tipusDocument') || '';
  const documentType: DocumentType | null = [
    'nif',
    'nie',
    'passaport',
    'documentIdentitatEstranger',
  ].includes(rawDocumentType)
    ? (rawDocumentType as DocumentType)
    : null;
  const documentNumber = value(direct(document, 'Identificador', NS_COMUNS));
  const applicantEmail = value(direct(reqPerson, 'AdrecaElectronica', NS_COMUNS));
  const applicantMobile = value(direct(reqPerson, 'Telefon2', NS_COMUNS));
  const applicantPhone = value(direct(reqPerson, 'Telefon1', NS_COMUNS));
  const payment = direct(cos, 'Pagament');
  const localitatData = at(contingut, 'DadesParticulars', 'LocalitatData');
  const certificateFor = value(direct(certificacio, 'BtnSollicita'));
  const certificateLanguage = value(at(certificacio, 'IdiomaCertificat', 'Id'));

  const business: Array<[boolean, string]> = [
    [
      /^(ca_ES|es_ES|an_ES)$/.test(value(direct(dades, 'Locale'))),
      'DadesTramit.Locale is supported',
    ],
    [value(direct(dades, 'VersioFormulari')) === '2016', 'VersioFormulari=2016'],
    [value(direct(dades, 'EsBloquejat')) === 'true', 'EsBloquejat=true'],
    [value(at(cap, 'Objecte', 'Tramit', 'IdTramit')) === 'JUS007', 'Capcalera Tramit=JUS007'],
    [value(at(cap, 'Objecte', 'Modalitat', 'IdModalitat')) === 'CERT', 'Modalitat=CERT'],
    [req?.getAttribute('tipusUsuari') === 'particular', 'Requeridor tipusUsuari=particular'],
    [req?.getAttribute('validarRepresentacio') === 'false', 'validarRepresentacio=false'],
    [reqPerson?.getAttribute('esSignatari') === 'false', 'Requeridor esSignatari=false'],
    [payment?.getAttribute('tipusMitja') === '03', 'Pagament tipusMitja=03'],
    [payment?.getAttribute('realitzaPagament') === 'false', 'Pagament realitzaPagament=false'],
    [Boolean(certificacio), 'Certificacio present'],
    [Boolean(notificacio), 'Notificacio present'],
    [Boolean(localitatData), 'LocalitatData present'],
  ];
  const failedBusiness = business.filter(([ok]) => !ok).map(([, label]) => label);
  if (failedBusiness.length) fail('Validated business state', failedBusiness.join(', '));
  else pass('Validated business state', `${business.length} critical flags/sections present`);

  if (!address) {
    fail('Applicant address', 'address is missing');
  } else {
    const country = value(at(address, 'Pais', 'CodiINE'));
    const postal = value(direct(address, 'CodiPostal'));
    const normalized = address.getAttribute('normalitzada') ?? '';
    const municipality = value(at(address, 'Municipi', 'CodiINE'));
    if (country === '108' && /^\d{5}$/.test(postal) && municipality && /^(true|false)$/.test(normalized)) {
      pass(
        'Applicant address',
        `country=${country}, postal=${postal}, municipality=${municipality}, normalitzada=${normalized}`
      );
    } else {
      fail(
        'Applicant address',
        `country=${country || '-'}, postal=${postal || '-'}, municipality=${municipality || '-'}, normalitzada=${normalized || '-'}`
      );
    }
  }

  const identityAndContact: Array<[boolean, string]> = [
    [Boolean(value(direct(reqPerson, 'Nom', NS_COMUNS))), 'applicant name'],
    [Boolean(value(direct(reqPerson, 'Cognom1', NS_COMUNS))), 'applicant first surname'],
    [documentType !== null && validarIdentificador(documentType, documentNumber), 'applicant document'],
    [!applicantEmail || validarMail(applicantEmail), 'applicant email'],
    [!applicantMobile || validarTelefon(applicantMobile), 'applicant mobile'],
    [!applicantPhone || validarTelefon(applicantPhone), 'applicant fixed phone'],
    [Boolean(applicantEmail || applicantMobile || applicantPhone), 'at least one applicant contact'],
  ];
  const failedIdentity = identityAndContact.filter(([ok]) => !ok).map(([, label]) => label);
  if (failedIdentity.length) fail('Applicant identity/contact validation', failedIdentity.join(', '));
  else pass('Applicant identity/contact validation', `${identityAndContact.length} original field rules pass`);

  const capRequester = direct(cap, 'Requeridor');
  const capDocument = direct(capRequester, 'Identificador', NS_COMUNS);
  const headerMatches =
    capRequester?.getAttribute('tipusUsuari') === req?.getAttribute('tipusUsuari') &&
    capDocument?.getAttribute('tipusDocument') === rawDocumentType &&
    value(direct(capDocument, 'Identificador', NS_COMUNS)) === documentNumber;
  if (headerMatches) pass('Header applicant copy', 'document type/number and user type match Cos.Requeridor');
  else fail('Header applicant copy', 'Capcalera.Requeridor does not match Cos.Requeridor');

  const headerConstants: Array<[boolean, string]> = [
    [value(at(cap, 'Desti', 'IdentificadorDesti')) === 'Desti12', 'Desti12'],
    [value(at(cap, 'Desti', 'CodiINE10')) === '0987654227', 'CodiINE10'],
    [value(at(cap, 'Objecte', 'ClassificacioFuncional', 'NomProcediment')) === 'PROC_A', 'PROC_A'],
    [value(at(cap, 'Objecte', 'ClassificacioFuncional', 'TipusDocument')) === 'aco', 'aco'],
    [value(at(cap, 'Objecte', 'VersioNegoci')) !== '', 'VersioNegoci'],
    [value(direct(dades, 'URLWebService')) !== '', 'URLWebService'],
    [value(direct(dades, 'URLSubmit')) !== '', 'URLSubmit'],
  ];
  const failedConstants = headerConstants.filter(([ok]) => !ok).map(([, label]) => label);
  if (failedConstants.length) fail('GSIT header/configuration constants', failedConstants.join(', '));
  else pass('GSIT header/configuration constants', `${headerConstants.length} values present/correct`);

  if (!contact || contact.getAttribute('tipusUsuari') !== 'particular' || !contactPerson) {
    fail('DadesContacte clone', 'InfoServei.DadesContacte does not contain the applicant clone');
  } else {
    const requesterCanonical = canonical(reqPerson, new Set(['RebreAvisos']));
    const contactCanonical = canonical(contactPerson, new Set(['RebreAvisos']));
    if (JSON.stringify(requesterCanonical) === JSON.stringify(contactCanonical)) {
      pass('DadesContacte clone', 'matches Requeridor.Particular (excluding cleared RebreAvisos)');
    } else {
      fail('DadesContacte clone', 'does not match Requeridor.Particular');
    }
  }

  const format = value(direct(certificacio, 'FormatCertificat'));
  const notificationChoice = value(direct(notificacio, 'AutoritzaNotificacio', NS_COMUNS));
  const notificationEmail = value(direct(notificacio, 'AdrecaElectronica', NS_COMUNS));
  const notificationMobile = value(direct(notificacio, 'TelefonMobil', NS_COMUNS));
  const notificationOk =
    (notificationChoice === '1' && format === 'E' && notificationEmail && notificationMobile) ||
    (notificationChoice === '0' && format === 'P' && !notificationEmail && !notificationMobile);
  if (notificationOk) pass('Notification/certificate coupling', `${notificationChoice}/${format}`);
  else fail('Notification/certificate coupling', `${notificationChoice || '-'}/${format || '-'}`);

  const certificateOk =
    /^(M|H)$/.test(certificateFor) &&
    /^(ca_ES|es_ES|an_ES)$/.test(certificateLanguage) &&
    /^(E|P)$/.test(format);
  const memberPerson = at(contingut, 'DadesParticulars', 'Certificacio', 'DadesPersona');
  const modeShapeOk = certificateFor === 'H' ? Boolean(memberPerson) : !memberPerson;
  if (certificateOk && modeShapeOk) {
    pass('Certificate request mode', `${certificateFor}/${certificateLanguage}/${format}`);
  } else {
    fail('Certificate request mode', 'selector values or conditional DadesPersona are inconsistent');
  }

  const availablePayments = parseAvailablePayments(datasets);
  const selectedPayment = {
    tipus: value(at(dades, 'Pagaments', 'ImportEscollit', 'TipusPagament')),
    import: value(at(dades, 'Pagaments', 'ImportEscollit', 'Import')),
  };
  const paymentErrors = validatePaymentSelection(availablePayments, selectedPayment);
  if (!paymentErrors.length) pass('Tariff selection', `${availablePayments.length} available; selected value matches`);
  else fail('Tariff selection', paymentErrors.join(' '));

  const provinceCode = value(at(address, 'Provincia', 'CodiINE'));
  const postalCode = value(direct(address, 'CodiPostal'));
  if (validarCPostal(postalCode, provinceCode)) pass('Postal/province rule', 'five digits and province prefix match');
  else fail('Postal/province rule', 'postal code is invalid or does not match province');
}

if (pdf) {
  try {
    const form = extractPacket(pdf, 'form');
    const hasUiLockList = /name="TXT_DADES"[\s\S]*?<value/.test(form);
    if (hasUiLockList) pass('XFA runtime form state', 'contains saved UI lock state');
    else warn('XFA runtime form state', 'UI-only lock list is absent; bound submission state is in datasets');
  } catch (error) {
    warn('XFA runtime form state', error instanceof Error ? error.message : String(error));
  }
}

console.log(`JUS007CERT preflight: ${path}`);
for (const check of checks) {
  console.log(`[${check.level}] ${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
}
const failures = checks.filter((check) => check.level === 'FAIL').length;
const warnings = checks.filter((check) => check.level === 'WARN').length;
console.log(`Result: ${failures} failure(s), ${warnings} warning(s), ${checks.length} check(s)`);
process.exitCode = failures ? 1 : 0;
