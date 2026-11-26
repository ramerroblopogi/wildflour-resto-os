import {
  computeTotals,
  changeFor,
  remainingCents,
  round2,
  toCents,
} from "../services/pricingService.js";

const VAT = 12;
const SENIOR = 20;

test("VAT is extracted from an inclusive price, never added on top", () => {
  const totals = computeTotals({
    lines: [{ unitPrice: 1120, quantity: 1, isTaxable: true }],
    taxRate: VAT,
  });

  expect(totals.subtotal).toBe(1120);
  expect(totals.vatIncluded).toBe(120);
  expect(totals.taxAmount).toBe(120);
  expect(totals.total).toBe(1120);
  expect(totals.discountAmount).toBe(0);
});

test("Senior discount removes VAT first, then takes 20% of the net amount", () => {
  const totals = computeTotals({
    lines: [{ unitPrice: 1120, quantity: 1, isTaxable: true }],
    discountType: "senior",
    discountRate: SENIOR,
    taxRate: VAT,
  });

  expect(totals.discountAmount).toBe(200);
  expect(totals.taxAmount).toBe(0);
  expect(totals.vatExempted).toBe(120);
  expect(totals.total).toBe(800);
});

test("PWD discount follows the same legal calculation", () => {
  const totals = computeTotals({
    lines: [{ unitPrice: 1120, quantity: 1, isTaxable: true }],
    discountType: "pwd",
    discountRate: SENIOR,
    taxRate: VAT,
  });

  expect(totals.discountAmount).toBe(200);
  expect(totals.taxAmount).toBe(0);
  expect(totals.total).toBe(800);
});

test("a mixed order exempts VAT and discounts the net base of the whole order", () => {
  const totals = computeTotals({
    lines: [
      { unitPrice: 1120, quantity: 1, isTaxable: true },
      { unitPrice: 100, quantity: 1, isTaxable: false },
    ],
    discountType: "senior",
    discountRate: SENIOR,
    taxRate: VAT,
  });

  expect(totals.subtotal).toBe(1220);
  expect(totals.discountAmount).toBe(220);
  expect(totals.taxAmount).toBe(0);
  expect(totals.total).toBe(880);
});

test("a discount rate without a Senior/PWD type changes nothing", () => {
  const totals = computeTotals({
    lines: [{ unitPrice: 500, quantity: 2, isTaxable: true }],
    discountType: "none",
    discountRate: 50,
    taxRate: VAT,
  });

  expect(totals.discountAmount).toBe(0);
  expect(totals.total).toBe(1000);
  expect(totals.taxAmount).toBe(107.14);
});

test("cents are rounded half-up at the stored precision", () => {
  const totals = computeTotals({
    lines: [{ unitPrice: 99.99, quantity: 1, isTaxable: true }],
    taxRate: VAT,
  });

  expect(totals.taxAmount).toBe(10.71);
  expect(totals.total).toBe(99.99);
  expect(round2(10.005)).toBe(10.01);
});

test("quantity multiplies before VAT extraction", () => {
  const totals = computeTotals({
    lines: [{ unitPrice: 140.25, quantity: 3, isTaxable: true }],
    taxRate: VAT,
  });

  expect(totals.subtotal).toBe(420.75);
  expect(totals.taxAmount).toBe(45.08);
  expect(totals.total).toBe(420.75);
});

test("service charge is applied from configuration, which is 0 in this branch", async () => {
  const totals = computeTotals({
    lines: [{ unitPrice: 1000, quantity: 1, isTaxable: true }],
    taxRate: VAT,
    serviceChargeRate: 0,
  });

  expect(totals.serviceCharge).toBe(0);
  expect(totals.total).toBe(1000);

  const withService = computeTotals({
    lines: [{ unitPrice: 1000, quantity: 1, isTaxable: true }],
    taxRate: VAT,
    serviceChargeRate: 10,
  });
  expect(withService.serviceCharge).toBe(100);
  expect(withService.total).toBe(1100);
});

test("cash change is over-tender only and never negative", () => {
  expect(changeFor(1000, 896.5)).toBe(103.5);
  expect(changeFor(500, 500)).toBe(0);
  expect(changeFor(400, 500)).toBe(0);
});

test("remaining balance and centavos helpers are exact", () => {
  expect(remainingCents(500, [200, 100])).toBe(20000);
  expect(remainingCents(500, [500])).toBe(0);
  expect(toCents("19.99")).toBe(1999);
  expect(round2("abc")).toBe(0);
});
