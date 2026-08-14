// Extracts every XFA packet and executable script from a PDF for audit.
// Usage: npm run extract:xfa -- input.pdf output-directory
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import type { Element } from '@xmldom/xmldom';
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFString,
  PDFContext,
  PDFObject,
  decodePDFRawStream,
} from 'pdf-lib';

const [inputArg, outputArg] = process.argv.slice(2);
if (!inputArg || !outputArg) {
  throw new Error('Usage: npm run extract:xfa -- input.pdf output-directory');
}

const input = resolve(inputArg);
const output = resolve(outputArg);
const packetDir = join(output, 'packets');
const scriptDir = join(output, 'scripts');
const pdfScriptDir = join(output, 'pdf-javascript');
mkdirSync(packetDir, { recursive: true });
mkdirSync(scriptDir, { recursive: true });
mkdirSync(pdfScriptDir, { recursive: true });

function textValue(value: PDFObject | undefined, context: PDFContext): string {
  const resolved = value instanceof PDFRef ? context.lookup(value) : value;
  if (resolved instanceof PDFString || resolved instanceof PDFHexString) {
    return resolved.decodeText();
  }
  if (resolved instanceof PDFRawStream) {
    return new TextDecoder('utf-8').decode(decodePDFRawStream(resolved).decode());
  }
  return '';
}

function safeName(value: unknown): string {
  return String(value || 'script')
    .normalize('NFKD')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 100) || 'script';
}

function packetName(value: PDFObject): string {
  return value instanceof PDFString || value instanceof PDFHexString
    ? value.decodeText()
    : String(value);
}

const bytes = new Uint8Array(readFileSync(input));
const pdf = await PDFDocument.load(bytes, { updateMetadata: false });
const acroForm = pdf.catalog.lookup(PDFName.of('AcroForm'), PDFDict);
const xfa = acroForm.lookup(PDFName.of('XFA'), PDFArray);
interface PacketManifest {
  name: string;
  filename: string;
  ref: string;
  bytes: number;
}

interface ScriptManifest {
  index: number;
  filename: string;
  language: 'javascript' | 'formcalc';
  contentType: string;
  scriptName: string;
  ownerName: string;
  activity: string;
  container: string;
  path: string;
  characters: number;
  lines: number;
}

const packets: PacketManifest[] = [];
let templateXml = '';

for (let i = 0; i < xfa.size() - 1; i += 2) {
  const name = packetName(xfa.get(i));
  const ref = xfa.get(i + 1);
  const stream = pdf.context.lookup(ref);
  if (!(stream instanceof PDFRawStream)) throw new Error(`XFA packet ${name} is not a stream`);
  const payload = new TextDecoder('utf-8').decode(decodePDFRawStream(stream).decode());
  const filename = `${String(i / 2).padStart(2, '0')}-${safeName(name)}.xml`;
  writeFileSync(join(packetDir, filename), payload);
  packets.push({ name, filename, ref: String(ref), bytes: new TextEncoder().encode(payload).length });
  if (name === 'template') templateXml = payload;
}

if (!templateXml) throw new Error('XFA template packet not found');
const template = new DOMParser().parseFromString(templateXml, 'text/xml');
const scriptNodes = Array.from(template.getElementsByTagNameNS('*', 'script'));
const scripts: ScriptManifest[] = [];

function elementPath(node: Element): string {
  const parts: string[] = [];
  for (let cur = node?.parentNode; cur?.nodeType === 1; cur = cur.parentNode) {
    const element = cur as Element;
    let label = element.localName || element.nodeName;
    const name = element.getAttribute('name');
    const activity = element.getAttribute('activity');
    if (name) label += `[@name="${name}"]`;
    if (activity) label += `[@activity="${activity}"]`;
    parts.unshift(label);
  }
  return '/' + parts.join('/');
}

for (let i = 0; i < scriptNodes.length; i++) {
  const node = scriptNodes[i];
  const ancestors: Element[] = [];
  for (let cur = node.parentNode; cur?.nodeType === 1; cur = cur.parentNode) {
    ancestors.push(cur as Element);
  }
  const owner = ancestors.find((x) => x.getAttribute('name'));
  const event = ancestors.find((x) => x.localName === 'event');
  const container = node.parentNode?.localName || 'script';
  const scriptName = node.getAttribute('name') || '';
  const ownerName = owner?.getAttribute('name') || '';
  const activity = event?.getAttribute('activity') || '';
  const contentType = node.getAttribute('contentType') || 'application/x-javascript';
  const language = /formcalc/i.test(contentType) ? 'formcalc' : 'javascript';
  const extension = language === 'formcalc' ? 'formcalc' : 'js';
  const label = scriptName || [ownerName, activity || container].filter(Boolean).join('-');
  const filename = `${String(i + 1).padStart(3, '0')}-${safeName(label)}.${extension}`;
  const source = node.textContent || '';
  writeFileSync(join(scriptDir, filename), source);
  scripts.push({
    index: i + 1,
    filename,
    language,
    contentType,
    scriptName,
    ownerName,
    activity,
    container,
    path: elementPath(node),
    characters: source.length,
    lines: source.split(/\r?\n/).length,
  });
}

// XFA is the principal executable surface, but audit every PDF-level
// /JavaScript action too so the extraction is genuinely complete.
const pdfJavaScript: Array<{
  ref: string;
  filename: string;
  characters: number;
}> = [];
for (const [ref, object] of pdf.context.enumerateIndirectObjects()) {
  if (!(object instanceof PDFDict)) continue;
  if (String(object.get(PDFName.of('S'))) !== '/JavaScript') continue;
  const source = textValue(object.get(PDFName.of('JS')), pdf.context);
  const filename: string = `${String(pdfJavaScript.length + 1).padStart(3, '0')}-${safeName(ref)}.js`;
  writeFileSync(join(pdfScriptDir, filename), source);
  pdfJavaScript.push({ ref: String(ref), filename, characters: source.length });
}

const manifest = {
  source: basename(input),
  pdfBytes: bytes.length,
  catalogKeys: pdf.catalog.keys().map((key) => key.decodeText()),
  acroFormKeys: acroForm.keys().map((key) => key.decodeText()),
  packets,
  scripts,
  pdfJavaScript,
  totals: {
    packets: packets.length,
    xfaScripts: scripts.length,
    scriptObjects: scripts.filter((x) => x.scriptName).length,
    inlineScripts: scripts.filter((x) => !x.scriptName).length,
    javascript: scripts.filter((x) => x.language === 'javascript').length,
    formcalc: scripts.filter((x) => x.language === 'formcalc').length,
    pdfJavaScript: pdfJavaScript.length,
  },
};
writeFileSync(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

console.log(JSON.stringify({ output, totals: manifest.totals }, null, 2));
