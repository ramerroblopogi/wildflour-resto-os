import { PosReceipt, PosOrderItem, Payment } from "../models/index.js";
import { nextDocumentNumber } from "./sequenceService.js";
import { round2 } from "./pricingService.js";

/**
 * Writes the one immutable receipt for an order.
 * Idempotent: a second call for the same order returns the existing row.
 * Must run inside the payment transaction so the snapshot matches the committed
 * payment rows.
 */
export async function issueReceipt({ order, user = null, transaction }) {
  const existing = await PosReceipt.findOne({
    where: { orderId: order.id },
    transaction,
  });
  if (existing) return existing;

  const items =
    order.items ??
    (await PosOrderItem.findAll({
      where: { orderId: order.id },
      order: [["id", "ASC"]],
      transaction,
    }));

  const payments =
    order.payments ??
    (await Payment.findAll({
      where: { orderId: order.id, status: "recorded" },
      order: [["id", "ASC"]],
      transaction,
    }));

  const lines = items.map((item) => ({
    name: item.itemName,
    quantity: Number(item.quantity),
    unitPrice: round2(item.unitPrice),
    lineTotal: round2(item.lineTotal),
    notes: item.notes || null,
  }));

  const paymentLines = payments
    .filter((payment) => payment.status === "recorded")
    .map((payment) => ({
      method: payment.method,
      amount: round2(payment.amount),
      tendered: payment.tendered === null ? null : round2(payment.tendered),
      changeDue: payment.changeDue === null ? null : round2(payment.changeDue),
      referenceNo: payment.referenceNo || null,
      paidAt: payment.paidAt || payment.createdAt,
    }));

  const summary = paymentLines
    .map((entry) => `${entry.method.replace(/_/g, " ")} ${entry.amount.toFixed(2)}`)
    .join(" · ");

  const tendered = paymentLines.reduce(
    (sum, entry) => sum + (entry.tendered === null ? 0 : entry.tendered),
    0
  );
  const change = paymentLines.reduce(
    (sum, entry) => sum + (entry.changeDue === null ? 0 : entry.changeDue),
    0
  );

  const receiptNo = await nextDocumentNumber({
    scope: "receipt",
    transaction,
    date: new Date(),
  });

  return PosReceipt.create(
    {
      receiptNo,
      orderId: order.id,
      orderNo: order.orderNo,
      cashierName: order.cashierLabel || null,
      orderType: order.orderType,
      tableLabel: order.tableLabel || null,
      guestLabel: order.guestLabel || null,
      subtotal: round2(order.subtotal),
      discountType: order.discountType,
      discountReference: order.discountReference || null,
      discountAmount: round2(order.discountAmount),
      taxRate: round2(order.taxRate),
      taxAmount: round2(order.taxAmount),
      serviceCharge: round2(order.serviceCharge),
      total: round2(order.total),
      amountTendered: tendered || null,
      changeDue: change || null,
      paymentSummary: summary.slice(0, 255),
      lines,
      payments: paymentLines,
      issuedBy: user?.id ?? null,
      issuedAt: new Date(),
    },
    { transaction }
  );
}

/** Receipt plus the stored snapshot, ready for rendering. */
export async function getReceiptForOrder(orderId) {
  return PosReceipt.findOne({ where: { orderId } });
}

export default { issueReceipt, getReceiptForOrder };
