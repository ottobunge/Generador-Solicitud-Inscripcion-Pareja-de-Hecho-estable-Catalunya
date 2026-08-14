// Probes the real Gencat normalization service with each wire encoding and
// reports what comes back. Run from a machine with internet access:
//   npm run test:ws
// Optionally: npm run test:ws -- "de Gràcia" 1 08007 08 08019
import { DOMParser } from '@xmldom/xmldom';
import { sendNormalitzarSmart, buildPeticio, wireVariants } from '../src/lib/normalitzador.ts';
import type { NormalizedAddress } from '../src/lib/types.ts';

const ENDPOINT = 'https://ovt.gencat.cat/gsitgf/AppJava/services/GestorFormularis';

const [nomVia = 'de Gràcia', numero = '1', cp = '08007', prov = '08', muni = '08019'] =
  process.argv.slice(2);

const adreca: NormalizedAddress = {
  pais: { code: '108', name: 'España' },
  provincia: { code: prov, name: prov === '08' ? 'Barcelona' : '' },
  comarca: prov === '08' ? { code: '13', name: 'Barcelonès' } : { code: '', name: '' },
  municipi: { code: muni, name: muni === '08019' ? 'Barcelona' : '' },
  codiPostal: cp,
  tipusVia: { code: 'PS', name: 'Paseo' },
  nomVia,
  numero,
  bloc: '',
  escala: '',
  pis: '',
  porta: '',
};

console.log('--- petition ---');
console.log(buildPeticio(adreca));
console.log('--- variants to try:', wireVariants('x').map((v) => v.name).join(' | '));

const result = await sendNormalitzarSmart(ENDPOINT, adreca, {
  DOMParserImpl: DOMParser,
  log: (m: string) => console.log(m),
});

console.log('\n--- result ---');
console.log(JSON.stringify(result, null, 2));
