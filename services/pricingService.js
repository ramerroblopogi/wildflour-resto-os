/**
 * POS money math.
 *
 * All configured prices are VAT-inclusive. Every calculation is done in centavos
 * (integers) and rounded half-up at the point of storage, so the browser can
 * never drift from the server total.
 *
 * Senior/PWD rule used throughout P4 (whole-order, per Philippine practice):
 *   1. Remove the VAT already inside the price: net = gross ÷ (1 + rate).
 *   2. Apply the 20% discount to that VAT-exempt net amount.
 *   3. No VAT is charged on the discounted sale.
 * Example: ₱1,120 at 12% VAT → net ₱1,000 → less 20% = ₱800 payable, VAT ₱0.
 */

export const DISCOUNT_TYPES = ["none", "senior", "pwd"];

export function round2(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return 0;
  return Math.round((amount + Number.EPSILON) * 100) / 100;
}

export function toCents(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return 0;
  return Math.round((amount + Number.EPSILON) * 100);
}

export function fromCents(cents) {
  return Math.round(Number(cents) || 0) / 100;
}

/**
 * @param {object} input
 * @param {Array<{unitPrice:number|string, quantity:number|string, isTaxable?:boolean}>} input.lines
 * @param {"none"|"senior"|"pwd"} [input.discountType]
 * @param {number} [input.discountRate] percentage, e.g. 20
 * @param {number} [input.taxRate] VAT percentage, e.g. 12
 * @param {number} [input.serviceChargeRate] percentage, e.g. 0
 */
export function computeTotals({
  lines = [],
  discountType = "none",
  discountRate = 0,
  taxRate = 0,
  serviceChargeRate = 0,
} = {}) {
  const vatRate = Math.max(0, Number(taxRate) || 0);
  const serviceRate = Math.max(0, Number(serviceChargeRate) || 0);
  let subtotalCents = 0;
  let taxableCents = 0;

  for (const line of lines) {
    const quantity = Math.max(1, Math.trunc(Number(line.quantity) || 1));
    const lineCents = Math.round((Number(line.unitPrice) || 0) * 100) * quantity;
    subtotalCents += lineCents;
    if (line.isTaxable !== false) taxableCents += lineCents;
  }

  const vatIncludedCents =
    vatRate > 0 ? Math.round((taxableCents * vatRate) / (100 + vatRate)) : 0;

  const rate = Math.max(0, Number(discountRate) || 0);
  const appliesToWholeOrder =
    (discountType === "senior" || discountType === "pwd") && rate > 0;

  let discountCents = 0;
  let taxCents = vatIncludedCents;

  if (appliesToWholeOrder) {
    const nonTaxableCents = subtotalCents - taxableCents;
    const netBaseCents = taxableCents - vatIncludedCents + nonTaxableCents;
    discountCents = Math.round((netBaseCents * rate) / 100);
    taxCents = 0;
  }

  const serviceCents =
    serviceRate > 0 ? Math.round((subtotalCents * serviceRate) / 100) : 0;

  const totalCents =
    subtotalCents - vatIncludedCents * (appliesToWholeOrder ? 1 : 0) -
    discountCents +
    serviceCents;

  return {
    subtotal: fromCents(subtotalCents),
    discountAmount: fromCents(discountCents),
    taxAmount: fromCents(taxCents),
    vatIncluded: fromCents(vatIncludedCents),
    vatExempted: fromCents(appliesToWholeOrder ? vatIncludedCents : 0),
    serviceCharge: fromCents(serviceCents),
    total: fromCents(Math.max(0, totalCents)),
    currency: "PHP",
    taxRate: vatRate,
    discountRate: appliesToWholeOrder ? rate : 0,
    discountType: appliesToWholeOrder ? discountType : "none",
  };
}

/** Remaining balance in centavos, never negative. */
export function remainingCents(total, paidAmounts = []) {
  const paid = paidAmounts.reduce((sum, amount) => sum + toCents(amount), 0);
  return Math.max(0, toCents(total) - paid);
}

/** Cash change in pesos. Over-tender only; never negative. */
export function changeFor(tendered, amount) {
  return round2(Math.max(0, toCents(tendered) - toCents(amount)) / 100);
}

export default { computeTotals, round2, toCents, fromCents, remainingCents, changeFor };
