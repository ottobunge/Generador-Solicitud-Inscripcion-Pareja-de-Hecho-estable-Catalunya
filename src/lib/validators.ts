// Validators ported 1:1 from the form's embedded modules (scoGSITVal).
import type { DocumentType } from './types.ts';

const NIF_LETTERS = 'TRWAGMYFPDXBNJZSQVHLCKET';

export function isNumeric(s: string): boolean {
  return /^[0-9]+$/.test(s);
}

// scoGSITVal.isNifCorrecte
export function isNifCorrecte(sValor: unknown): boolean {
  const v = String(sValor ?? '').trim();
  if (v.length === 0) return true;
  if (v.length !== 9) return false;
  if (!isNumeric(v.substring(0, 8))) return false;
  const letter = v.substring(8, 9);
  if (!/[A-Za-z]/.test(letter)) return false;
  const pos = Number(v.substring(0, 8)) % 23;
  return letter.toUpperCase() === NIF_LETTERS[pos];
}

// scoGSITVal.isNieCorrecte
export function isNieCorrecte(sValor: unknown): boolean {
  let v = String(sValor ?? '').trim().toUpperCase();
  if (v.length === 0) return true;
  if (v.length !== 9) return false;
  const first = v[0];
  if (first !== 'X' && first !== 'Y' && first !== 'Z') return false;
  const prefix: Record<'X' | 'Y' | 'Z', string> = { X: '0', Y: '1', Z: '2' };
  v = prefix[first] + v.substring(1);
  return isNifCorrecte(v);
}

// scoGSITVal.validarMail (same regex, case-insensitive)
const MAIL_RE = /^\b(^[_A-Za-z0-9-]+(\.[_A-Za-z0-9-]+)*@([A-Za-z0-9-])+(((\.[A-Za-z0-9-]+)*\.[A-Za-z0-9]{2,}))$)\b/i;
export function validarMail(mail: unknown): boolean {
  return MAIL_RE.test(String(mail ?? ''));
}

// scoGSITVal.validarTelefon: exactly 9 digits, not all zeros
export function validarTelefon(telf: unknown): boolean {
  const v = String(telf ?? '');
  return /^[0-9]{9}$/.test(v) && !/^[0]{9}$/.test(v);
}

// scoGSITVal.validarCPostal: 5 digits, province prefix 01-52; must match selected province
export function validarCPostal(cp: unknown, provinceCode?: string): boolean {
  const v = String(cp ?? '');
  if (!/^(0[1-9]|[1-4][0-9]|5[0-2])[0-9]{3}$/.test(v)) return false;
  if (provinceCode) return v.substring(0, 2) === provinceCode;
  return true;
}

export function validarIdentificador(tipus: DocumentType, valor: unknown): boolean {
  const v = String(valor ?? '').trim();
  if (v.length === 0) return false;
  if (tipus === 'nif') return isNifCorrecte(v);
  if (tipus === 'nie') return isNieCorrecte(v);
  return true; // passaport / documentIdentitatEstranger: no checksum in the form either
}

export function validarDataDDMMYYYY(s: unknown): boolean {
  const m = /^([0-3]?\d)\/([01]?\d)\/(\d{4})$/.exec(String(s ?? '').trim());
  if (!m) return false;
  const d = Number(m[1]), mo = Number(m[2]), y = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  const days = new Date(y, mo, 0).getDate();
  return d <= days;
}

export function ddmmyyyyToIso(s: unknown): string {
  const m = /^([0-3]?\d)\/([01]?\d)\/(\d{4})$/.exec(String(s ?? '').trim());
  if (!m) return '';
  return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}
