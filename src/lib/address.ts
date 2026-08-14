// Address logic ported from scoGSITProvInfo / scoGSITMunEspInfo / scoGSITMunCatInfo /
// scoGSITComInfo / scoGSITViaInfo / scoGSITNormalitzador.
import lookups from './data/lookups.json' with { type: 'json' };
import type { AddressInput, CodeName, NormalizedAddress } from './types.ts';

type LookupRow = [name: string, code: string];
type ProvinceRow = [name: string, code: string, municipalitiesKey: string];
type ComarcaRow = [name: string, code: string, municipalitiesKey: string];

interface LookupData {
  viaTypes: { es: LookupRow[]; ca: LookupRow[] };
  provinces: ProvinceRow[];
  municipalities: Record<string, LookupRow[]>;
  comarquesByProv: Record<string, ComarcaRow[]>;
  munisByComarca: Record<string, LookupRow[]>;
  countriesINE: LookupRow[];
  countriesISO: LookupRow[];
}

const data = lookups as unknown as LookupData;

// The GSIT address schema calls this field CodiINE, but it uses the form's
// legacy three-digit country table (Spain = 108), not ISO-3166 numeric
// (Spain = 724). Person identity documents use a different, ISO-alpha table.
export const SPAIN: CodeName = { code: '108', name: 'España' };
export const CAT_PROVINCES = ['08', '17', '25', '43'];

// [name, code, muniArrayName]
export const provinces = data.provinces.map(([name, code, arr]) => ({ name, code, arr }));

export function municipalitiesForProvince(provCode: string): Array<{ name: string; ine: string }> {
  const p = provinces.find((x) => x.code === provCode);
  if (!p) return [];
  const rows = data.municipalities[p.arr] || [];
  return rows.map(([name, ine]) => ({ name, ine }));
}

const COMARCA_TABLE: Record<string, string> = {
  '08': 'arrBARCELONA',
  '17': 'arrGIRONA',
  '25': 'arrLLEIDA',
  '43': 'arrTARRAGONA',
};

// Find comarca {name, code} for a Catalan municipality INE code.
export function comarcaForMunicipality(provCode: string, muniIne: string): CodeName | null {
  const tbl = data.comarquesByProv[COMARCA_TABLE[provCode]];
  if (!tbl) return null;
  for (const [comName, comCode, muniArr] of tbl) {
    const munis = data.munisByComarca[muniArr] || [];
    if (munis.some(([, ine]) => ine === muniIne)) return { name: comName, code: comCode };
  }
  return null;
}

// Street types exactly as the form loads them for locale es_ES: [display, code]
export const viaTypes = data.viaTypes.es.map(([name, code]) => ({ name, code }));
const viaTypesCatalan = data.viaTypes.ca.map(([name, code]) => ({ name, code }));

export function viaNameForCode(code: string): string {
  const v = viaTypes.find((x) => x.code === code);
  return v ? v.name : '';
}

// The normalitzarAdreca service accepts the Arvato code together with the
// Catalan description (AV/Avinguda, CA/Carrer...), even for idioma=es_ES.
export function viaNameForCodeCatalan(code: string): string {
  const v = viaTypesCatalan.find((x) => x.code === code);
  return v ? v.name : '';
}

export const countriesINE = data.countriesINE.map(([name, code]) => ({ name, code }));
export const countriesISO = data.countriesISO.map(([name, code]) => ({ name, code }));

// Builds the structured address record stored by the form. This does not claim
// that the legacy normalitzarAdreca service accepted it; that state is carried
// separately by serviceVerified.
export function normalizeAddress(a: AddressInput): NormalizedAddress {
  // a: {viaCode, viaName?, nomVia, numero, bloc, escala, pis, porta, cp, provCode, muniIne}
  const prov = provinces.find((p) => p.code === a.provCode);
  const muni = municipalitiesForProvince(a.provCode).find((m) => m.ine === a.muniIne);
  const comarca = CAT_PROVINCES.includes(a.provCode) ? comarcaForMunicipality(a.provCode, a.muniIne) : null;
  return {
    pais: SPAIN,
    provincia: { code: a.provCode, name: prov ? prov.name : '' },
    comarca: comarca ? { code: comarca.code, name: comarca.name } : { code: '', name: '' },
    municipi: { code: a.muniIne, name: muni ? muni.name : '' },
    codiPostal: a.cp,
    tipusVia: { code: a.viaCode, name: viaNameForCode(a.viaCode) },
    nomVia: a.nomVia,
    numero: a.numero,
    bloc: a.bloc || '',
    escala: a.escala || '',
    pis: a.pis || '',
    porta: a.porta || '',
  };
}

// scoGSITNormalitzador.adrecaToString - human readable summary
export function addressToString(n: NormalizedAddress): string {
  let s = '';
  if (n.tipusVia.name) s += n.tipusVia.name;
  if (n.nomVia) s += ' ' + n.nomVia;
  if (n.numero) s += ', ' + n.numero;
  if (n.bloc) s += ', bloc:' + n.bloc;
  if (n.escala) s += ', escala:' + n.escala;
  if (n.pis) s += ', pis:' + n.pis;
  if (n.porta) s += ', porta:' + n.porta;
  if (n.codiPostal) s += '. ' + n.codiPostal;
  if (n.municipi.name) s += ' ' + n.municipi.name;
  if (n.provincia.name) s += ' (' + n.provincia.name + ')';
  return s;
}
