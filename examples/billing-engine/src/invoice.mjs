import { TAX_RATES, taxOn } from "./tax.mjs";

/** Adds up an invoice. Tax is rounded once for each rate, not for each line. */
export function invoiceTotal(lines) {
  let total = 0;
  for (const rate of Object.keys(TAX_RATES)) {
    const amount = lines
      .filter((line) => (line.rate ?? "standard") === rate)
      .reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);
    total += amount + taxOn(amount, rate);
  }
  return total;
}
