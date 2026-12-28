const MOST_CASH = 999999999; // a barcode scanned into the cash box is not an amount

export const centavos = cash => Math.round(Number(cash) * 100);

/** Whether the `cash` typed covers `total` (in centavos). */
export const isPaid = (cash, total) => cash !== '' && centavos(cash) >= total && centavos(cash) <= MOST_CASH;

export const toCash = cash => centavos(cash) / 100;

/** What a customer is likely to hand over for `total` (in centavos): the exact amount, then the next round ones. */
export function likelyCash(total) {
  const round = [10000, 50000, 100000].map(note => Math.ceil(total / note) * note).filter(amount => amount > total);
  return [total, ...new Set(round)];
}

/** Whether `text` can be an amount being typed: digits, with at most two after the point. */
export const isAmount = text => /^\d*\.?\d{0,2}$/.test(text);
