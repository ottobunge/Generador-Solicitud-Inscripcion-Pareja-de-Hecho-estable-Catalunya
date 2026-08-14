// Generates a synthetic, non-submittable PDF through the browser code path and
// reopens it to verify the incremental XFA revision.
// Usage: npm run test:pdf -- /path/to/fresh-JUS007CERT.pdf
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDatasets } from '../src/lib/datasets.ts';
import { parseAvailablePayments } from '../src/lib/payments.ts';
import {
  extractDatasets,
  generateFilledPdf,
  parseFormControl,
  verifyFilledPdf,
} from '../src/lib/pdf.ts';
import type { SubmissionData } from '../src/lib/types.ts';

const inputArg = process.argv[2];
if (!inputArg) {
  throw new Error('Usage: npm run test:pdf -- /path/to/fresh-JUS007CERT.pdf');
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const base = new Uint8Array(readFileSync(resolve(inputArg)));
const skeleton = await extractDatasets(base);
const sourceControl = parseFormControl(skeleton);
if (!/^[0-9a-f]{30}$/i.test(sourceControl.identifier)) {
  throw new Error('The uploaded form has an unexpected anti-replay identifier.');
}
if (sourceControl.tramitId !== 'JUS007') {
  throw new Error(`Expected JUS007 but found ${sourceControl.tramitId}.`);
}

const paymentsAvailable = parseAvailablePayments(skeleton);
const data: SubmissionData = {
  requeridor: {
    nom: 'Persona',
    cognom1: 'Exemple',
    cognom2: 'Prova',
    tipusIdentificador: 'nif',
    numIdentificador: '00000000T',
    paisDocumentCodi: '',
    paisDocumentNom: '',
    email: 'persona@example.invalid',
    mobil: '111111111',
    fix: '',
    avisosEmail: false,
    serviceVerified: false,
    adrecaNorm: {
      pais: { code: '108', name: 'España' },
      provincia: { code: '08', name: 'Barcelona' },
      comarca: { code: '13', name: 'Barcelonès' },
      municipi: { code: '08019', name: 'Barcelona' },
      codiPostal: '08007',
      tipusVia: { code: 'PS', name: 'Passeig' },
      nomVia: 'de Gràcia',
      numero: '1',
      bloc: '',
      escala: '',
      pis: '',
      porta: '',
    },
  },
  notificacio: {
    autoritza: true,
    email: 'persona@example.invalid',
    mobil: '111111111',
  },
  certificat: {
    qui: 'M',
    idiomaId: 'es_ES',
    idiomaNom: 'Castellano',
    format: 'E',
  },
  membre: {},
  presencial: false,
  adjuntHereuDescripcio: '',
  paymentsAvailable,
  paymentSelected: paymentsAvailable.length === 1 ? paymentsAvailable[0] : null,
};

const datasets = buildDatasets(skeleton, data, { validated: true });
const assertions = [
  '<Pais><CodiINE>108</CodiINE><Nom>España</Nom></Pais>',
  '<Municipi><CodiINE>08019</CodiINE><Nom>Barcelona</Nom></Municipi>',
  '<NomVia>de Gràcia</NomVia><Numero>1</Numero>',
  'normalitzada="false"',
  '<EsBloquejat>true</EsBloquejat>',
  '<Pagament tipusMitja="03" realitzaPagament="false"/>',
  '<comuns:DadesContacte tipusUsuari="particular"',
];
for (const expected of assertions) {
  if (!datasets.includes(expected)) throw new Error(`Missing expected XFA fragment: ${expected}`);
}
if (datasets.includes('<DadesPersona>')) {
  throw new Error('Member requests must not serialize the heir-only DadesPersona block.');
}
const submissionData = datasets.slice(0, datasets.indexOf('</xfa:data>'));
const applicantCopies = submissionData.match(/<Particular\b/g)?.length ?? 0;
if (applicantCopies !== 2) {
  throw new Error(`Expected requester and contact copies, found ${applicantCopies}.`);
}

const outputDir = join(root, 'output/pdf');
mkdirSync(outputDir, { recursive: true });
const out = await generateFilledPdf(base, datasets);
await verifyFilledPdf(base, out, datasets);

const appendedRevision = new TextDecoder('latin1').decode(out.slice(base.length));
if (!/\/W\s*\[1 3 1\]/.test(appendedRevision)) {
  throw new Error('The appended xref stream does not use the official W=[1 3 1] layout.');
}
if (!/\/DecodeParms\s*<<\s*\/Columns 5\s*\/Predictor 12\s*>>/.test(appendedRevision)) {
  throw new Error('The appended xref stream does not use the official PNG predictor.');
}
if (!/\/Filter\s*\/FlateDecode/.test(appendedRevision)) {
  throw new Error('The appended xref stream is not Flate-compressed.');
}

const outputPath = join(outputDir, 'JUS007CERT-synthetic-test.pdf');
writeFileSync(outputPath, out);
console.log(`Verified ${outputPath} (${out.length} bytes).`);
