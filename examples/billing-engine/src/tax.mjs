/** Japanese consumption tax in percent. Food has the reduced rate. */
export const TAX_RATES = { standard: 10, reduced: 8 };

/** The tax on an amount in yen. Fractions of a yen are dropped. */
export function taxOn(amount, rate) {
  return Math.floor((amount * TAX_RATES[rate]) / 100);
}
