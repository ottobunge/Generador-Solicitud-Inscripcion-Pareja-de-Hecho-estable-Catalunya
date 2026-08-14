// Payment handling ported from scoGSITPagaments.
// The available tariffs come from the embedded DadesTramit.Pagaments.ImportsDisponibles.
// With exactly one tariff the original form auto-selects and locks it (defPagamentUnic):
//   ImportEscollit.TipusPagament = TipusPagament   (e.g. "Tasa para la emisión de certificados")
//   ImportEscollit.Import        = Import          (e.g. "11.75")
// Cos.Pagament.Concepte.RIN is assigned by the OVT server AFTER submission (payment letter);
// the request PDF must leave it empty.
import type { PaymentOption } from './types.ts';

export function parseAvailablePayments(skeletonXml: string): PaymentOption[] {
  const block = /<ImportsDisponibles>([\s\S]*?)<\/ImportsDisponibles>/.exec(skeletonXml);
  if (!block) return [];
  const out: PaymentOption[] = [];
  const re = /<Import>\s*<TipusPagament>([\s\S]*?)<\/TipusPagament>\s*<Import>([\s\S]*?)<\/Import>\s*<\/Import>/g;
  let m;
  while ((m = re.exec(block[1]))) {
    out.push({ tipus: m[1].trim(), import: m[2].trim() });
  }
  return out;
}

export function validatePaymentSelection(
  available: PaymentOption[],
  selected: PaymentOption | null
): string[] {
  const errors: string[] = [];
  if (!available.length) return errors; // no-fee tramite
  if (!selected || !selected.tipus || !selected.import) {
    errors.push('Pago: no hay tarifa seleccionada (ImportEscollit vacío).');
    return errors;
  }
  const ok = available.some((a) => a.tipus === selected.tipus && a.import === selected.import);
  if (!ok) {
    errors.push(
      `Pago: la tarifa seleccionada ("${selected.tipus}" / ${selected.import}) no coincide con las disponibles en el formulario.`
    );
  }
  return errors;
}
