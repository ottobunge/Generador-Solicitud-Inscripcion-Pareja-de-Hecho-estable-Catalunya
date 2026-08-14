// Generates the filled PDF as a TRUE INCREMENTAL UPDATE, exactly like Acrobat
// saves XFA forms: the original bytes (including the Reader-Extensions
// certification in /Perms, whose signature covers them) remain byte-identical;
// the new datasets packet and an xref stream are appended after them.
import {
  PDFDocument,
  PDFName,
  PDFArray,
  PDFDict,
  PDFString,
  PDFHexString,
  PDFRef,
  PDFRawStream,
  PDFObject,
  decodePDFRawStream,
} from 'pdf-lib';
import { deflate } from 'pako';
import type { FormControl } from './types.ts';

type PdfBytes = ArrayBuffer | Uint8Array;

function packetName(el: PDFObject): string | null {
  if (el instanceof PDFString || el instanceof PDFHexString) {
    return typeof el.decodeText === 'function' ? el.decodeText() : el.asString();
  }
  return null;
}

function ascii(s: string): Uint8Array {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

// Extracts the current datasets packet XML from any JUS007CERT base PDF, so the
// app can work on a freshly downloaded form (whose anti-duplication token,
// tariffs and texts differ per download) instead of the bundled copy.
export async function extractDatasets(basePdfBytes: PdfBytes): Promise<string> {
  const base = basePdfBytes instanceof Uint8Array ? basePdfBytes : new Uint8Array(basePdfBytes);
  const doc = await PDFDocument.load(base, { updateMetadata: false });
  const acro = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
  const xfa = acro.lookup(PDFName.of('XFA'), PDFArray);
  for (let i = 0; i < xfa.size() - 1; i++) {
    if (packetName(xfa.get(i)) === 'datasets') {
      const ref = xfa.get(i + 1);
      const stream = doc.context.lookup(ref);
      if (!(stream instanceof PDFRawStream)) throw new Error('datasets stream not found');
      const bytes = decodePDFRawStream(stream).decode();
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
  throw new Error('XFA datasets packet not found in base PDF');
}

export function parseFormControl(datasetsXml: string): FormControl {
  const dataEnd = datasetsXml.indexOf('</xfa:data>');
  if (dataEnd === -1) throw new Error('XFA data packet not found');
  const data = datasetsXml.slice(0, dataEnd);
  const control =
    /<(?:[\w.-]+:)?ControlRepetits\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?ControlRepetits>/.exec(
      data
    )?.[1];
  if (!control) throw new Error('ControlRepetits not found');

  const identifier =
    /<(?:[\w.-]+:)?Identificador\b[^>]*>([^<]+)<\/(?:[\w.-]+:)?Identificador>/.exec(
      control
    )?.[1]?.trim();
  const expiry =
    /<(?:[\w.-]+:)?DataCaducitat\b[^>]*>(\d{8})<\/(?:[\w.-]+:)?DataCaducitat>/.exec(
      control
    )?.[1];
  const tramitId =
    /<(?:[\w.-]+:)?IdTramit\b[^>]*>([^<]+)<\/(?:[\w.-]+:)?IdTramit>/.exec(data)?.[1]?.trim();
  if (!identifier) throw new Error('ControlRepetits identifier not found');
  if (!expiry) throw new Error('ControlRepetits expiry not found');
  if (!tramitId) throw new Error('IdTramit not found');
  return { identifier, expiry, tramitId };
}

export async function generateFilledPdf(
  basePdfBytes: PdfBytes,
  datasetsXml: string
): Promise<Uint8Array> {
  const base = basePdfBytes instanceof Uint8Array ? basePdfBytes : new Uint8Array(basePdfBytes);

  // --- discover structure via pdf-lib (read-only) ---
  const doc = await PDFDocument.load(base, { updateMetadata: false });
  const acro = doc.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
  const xfa = acro.lookup(PDFName.of('XFA'), PDFArray);
  let datasetsRef: PDFRef | null = null;
  for (let i = 0; i < xfa.size() - 1; i++) {
    if (packetName(xfa.get(i)) === 'datasets') {
      const next = xfa.get(i + 1);
      if (next instanceof PDFRef) datasetsRef = next;
      break;
    }
  }
  if (!datasetsRef) throw new Error('XFA datasets packet not found in base PDF');
  const rootRef = doc.context.trailerInfo.Root;
  if (!(rootRef instanceof PDFRef)) throw new Error('PDF catalog reference not found');
  const infoRef = doc.context.trailerInfo.Info;

  // --- previous startxref offset and /ID from the raw tail ---
  const tail = new TextDecoder('latin1').decode(base.slice(-4096));
  const sx = [...tail.matchAll(/startxref\s+(\d+)/g)];
  if (!sx.length) throw new Error('startxref not found');
  const prev = Number(sx[sx.length - 1][1]);
  const idm = [...tail.matchAll(/\/ID\s*\[\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\]/g)];
  const ids = idm.length ? [idm[idm.length - 1][1], idm[idm.length - 1][2]] : null;
  const sizem = [...tail.matchAll(/\/Size\s+(\d+)/g)];
  const size = sizem.length
    ? Number(sizem[sizem.length - 1][1])
    : doc.context.largestObjectNumber + 1;

  // --- append: datasets object, xref stream, trailer ---
  const xml = new TextEncoder().encode(datasetsXml);
  // Acrobat keeps XFA packets Flate-compressed when it appends a save
  // revision. Preserving that representation also avoids depending on a
  // submitter that only ever encountered compressed XFA streams.
  const compressedXml = deflate(xml);
  const parts = [base];
  let offset = base.length;
  if (base[base.length - 1] !== 0x0a) {
    parts.push(ascii('\n'));
    offset += 1;
  }
  const dsNum = datasetsRef.objectNumber;
  const dsGen = datasetsRef.generationNumber;
  const objOffset = offset;
  const head = ascii(
    `${dsNum} ${dsGen} obj\n<</Length ${compressedXml.length}/Filter/FlateDecode>>stream\n`
  );
  const foot = ascii('\nendstream\nendobj\n');
  parts.push(head, compressedXml, foot);
  offset += head.length + compressedXml.length + foot.length;

  const xrefNum = size; // next free object number
  const xrefOffset = offset;
  // Match the Generalitat writer used by the downloaded form. Its xref streams
  // use W=[1 3 1], PNG Up prediction (one filter byte per five-byte row), and
  // Flate compression. Some legacy GSIT validators appear to be much less
  // tolerant here than normal PDF readers, even though wider uncompressed xref
  // rows are valid PDF 1.7.
  const rowWidth = 5;
  const rows = new Uint8Array(2 * rowWidth);
  const writeRow = (i: number, off: number, generation = 0): void => {
    if (!Number.isSafeInteger(off) || off < 0 || off > 0xffffff) {
      throw new Error(`El offset ${off} no cabe en el xref oficial de tres bytes.`);
    }
    if (!Number.isSafeInteger(generation) || generation < 0 || generation > 0xff) {
      throw new Error(`La generación ${generation} no cabe en el xref oficial de un byte.`);
    }
    const p = i * rowWidth;
    rows[p] = 1;
    rows[p + 1] = (off >>> 16) & 0xff;
    rows[p + 2] = (off >>> 8) & 0xff;
    rows[p + 3] = off & 0xff;
    rows[p + 4] = generation;
  };
  writeRow(0, objOffset, dsGen);
  writeRow(1, xrefOffset);

  // Predictor 12 permits a PNG filter byte at the start of each row. Adobe's
  // producer selects filter 2 (Up), so encode each row as a difference from the
  // preceding decoded row. The initial preceding row is all zeroes.
  const predictedRows = new Uint8Array(2 * (rowWidth + 1));
  for (let i = 0; i < 2; i++) {
    const encodedStart = i * (rowWidth + 1);
    const rowStart = i * rowWidth;
    const previousStart = (i - 1) * rowWidth;
    predictedRows[encodedStart] = 2;
    for (let j = 0; j < rowWidth; j++) {
      const previous = i === 0 ? 0 : rows[previousStart + j];
      predictedRows[encodedStart + 1 + j] = (rows[rowStart + j] - previous + 256) & 0xff;
    }
  }
  const compressedXref = deflate(predictedRows, { level: 9 });

  let revisionId = ids?.[1] ?? null;
  if (globalThis.crypto?.subtle) {
    const digestInput = concat(base.slice(Math.max(0, base.length - 4096)), xml);
    const digest = new Uint8Array(
      await globalThis.crypto.subtle.digest('SHA-256', Uint8Array.from(digestInput))
    );
    revisionId = [...digest.slice(0, 16)]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase();
  }

  // Preserve the official writer's dictionary order and compact token style as
  // well as its semantics. Whitespace is irrelevant to conforming readers, but
  // the goal here is compatibility with the legacy GSIT ingestion path.
  let dict =
    `<</Length    ${compressedXref.length}/Type/XRef` +
    `/Root ${rootRef.objectNumber} ${rootRef.generationNumber} R`;
  if (infoRef instanceof PDFRef) dict += `/Info ${infoRef.objectNumber} ${infoRef.generationNumber} R`;
  if (ids) dict += `/ID[<${ids[0].toUpperCase()}><${String(revisionId).toUpperCase()}>]`;
  dict +=
    `/Size ${xrefNum + 1}/Prev ${prev}/Index[${dsNum} 1 ${xrefNum} 1]` +
    `/W[1 3 1]/DecodeParms<</Columns ${rowWidth}/Predictor 12>>` +
    `/Filter/FlateDecode>>`;

  const xrefHead = ascii(`${xrefNum} 0 obj\n${dict}\nstream\n`);
  const xrefFoot = ascii('\nendstream\nendobj\n');
  parts.push(xrefHead, compressedXref, xrefFoot);
  offset += xrefHead.length + compressedXref.length + xrefFoot.length;
  parts.push(ascii(`startxref\n${xrefOffset}\n%%EOF\n`));

  return concat(...parts);
}

// Reopens the incremental revision and checks both its logical XFA value and
// the non-destructive property required by the Reader-Extensions signature.
export async function verifyFilledPdf(
  basePdfBytes: PdfBytes,
  filledPdfBytes: PdfBytes,
  expectedDatasetsXml: string
): Promise<true> {
  const base = basePdfBytes instanceof Uint8Array ? basePdfBytes : new Uint8Array(basePdfBytes);
  const filled =
    filledPdfBytes instanceof Uint8Array ? filledPdfBytes : new Uint8Array(filledPdfBytes);
  if (filled.length <= base.length) throw new Error('El PDF generado no contiene una revisión incremental.');
  for (let i = 0; i < base.length; i++) {
    if (filled[i] !== base[i]) {
      throw new Error(`La revisión modificó bytes firmados del PDF base (offset ${i}).`);
    }
  }
  const actual = await extractDatasets(filled);
  if (actual !== expectedDatasetsXml) throw new Error('El paquete XFA datasets no coincide tras reabrir.');

  const appended = new TextDecoder('latin1').decode(filled.slice(base.length));
  const startxrefMatches = [...appended.matchAll(/startxref\s+(\d+)/g)];
  if (startxrefMatches.length !== 1) {
    throw new Error('La revisión añadida no contiene exactamente un startxref.');
  }
  const lastRevision = appended;
  const officialXrefProfile =
    /\/Prev\s+\d+/.test(lastRevision) &&
    /\/W\s*\[\s*1\s+3\s+1\s*\]/.test(lastRevision) &&
    /\/DecodeParms\s*<<[^>]*\/Columns\s+5[^>]*\/Predictor\s+12[^>]*>>/.test(lastRevision) &&
    /\/Filter\s*\/FlateDecode/.test(lastRevision);
  if (!officialXrefProfile) {
    throw new Error('La tabla xref no reproduce el perfil incremental oficial del formulario.');
  }

  const doc = await PDFDocument.load(filled, { updateMetadata: false });
  const perms = doc.catalog.lookup(PDFName.of('Perms'));
  if (!perms) throw new Error('Se ha perdido el diccionario Reader-Extensions /Perms.');
  return true;
}

export function downloadBytes(bytes: Uint8Array, filename: string): void {
  const blob = new Blob([Uint8Array.from(bytes).buffer], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
