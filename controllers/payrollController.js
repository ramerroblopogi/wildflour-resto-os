import { can } from "../middleware/auth.js";
import { PayrollItem } from "../models/index.js";
import { buildSort } from "../services/sorting.js";
import {
  addAdjustment,
  approvePayroll,
  cancelPeriod,
  createPeriod,
  employeeHistory,
  generatePayroll,
  getPeriod,
  listPeriods,
  markPaid,
  PAYROLL_STATUSES,
  PayrollError,
  payslipData,
  removeAdjustment,
  submitPayroll,
} from "../services/payrollService.js";
import { formatCurrency, toCsv } from "../services/csvService.js";
import { paginationLinks } from "./hrHelpers.js";

function flags(user) {
  return {
    canCreate: can(user, "payroll", "create"),
    canUpdate: can(user, "payroll", "update"),
    canApprove: can(user, "payroll", "update"),
    canDelete: can(user, "payroll", "delete"),
  };
}

function failure(req, res, error, redirect) {
  if (error instanceof PayrollError) {
    req.flash("error_msg", error.message);
    return res.redirect(redirect);
  }
  throw error;
}

const PERIOD_SORT = {
  code: { order: (dir) => [["code", dir.toUpperCase()]] },
  periodStart: { order: (dir) => [["periodStart", dir.toUpperCase()]] },
  periodEnd: { order: (dir) => [["periodEnd", dir.toUpperCase()]] },
  status: { order: (dir) => [["status", dir.toUpperCase()]] },
  gross: { order: (dir) => [["totalGross", dir.toUpperCase()]] },
  net: { order: (dir) => [["totalNet", dir.toUpperCase()]] },
};

const ITEM_SORT = {
  employee: { order: () => [] },
  employeeNo: { order: () => [] },
  gross: { order: () => [] },
  deductions: { order: () => [] },
  net: { order: () => [] },
  overtime: { order: () => [] },
};

export const index = async (req, res) => {
  const sort = buildSort({
    basePath: "/hr/payroll",
    query: req.query,
    allowed: PERIOD_SORT,
    defaultKey: "periodStart",
    defaultDir: "desc",
  });
  const status = PAYROLL_STATUSES.includes(req.query.status) ? req.query.status : "";
  const list = await listPeriods({ status, page: req.query.page || 1, order: sort.order });

  return res.render("hr/payroll/index", {
    title: "Payroll",
    ...flags(req.user),
    periods: list.rows,
    total: list.total,
    pagination: paginationLinks({
      basePath: "/hr/payroll",
      query: req.query,
      page: list.page,
      pageCount: list.pageCount,
    }),
    filters: { status },
    statuses: PAYROLL_STATUSES,
    sort,
  });
};

export const createAction = async (req, res) => {
  try {
    const period = await createPeriod({
      input: {
        code: req.body.code,
        label: req.body.label,
        periodStart: req.body.periodStart,
        periodEnd: req.body.periodEnd,
        payDate: req.body.payDate,
        notes: req.body.notes,
        hoursPerDay: req.body.hoursPerDay,
        workingDays: req.body.workingDays,
        overtimeMultiplier: req.body.overtimeMultiplier,
        deductLate: req.body.deductLate,
        deductAbsences: req.body.deductAbsences,
      },
      actorId: req.user.id,
      req,
    });
    req.flash("success_msg", `Payroll period ${period.code} created. Generate the lines next.`);
    return res.redirect(`/hr/payroll/${period.id}`);
  } catch (error) {
    return failure(req, res, error, "/hr/payroll");
  }
};

function compareItems(key, dir) {
  const direction = dir === "asc" ? 1 : -1;
  const value = {
    employee: (item) => String(item.employeeName || "").toLowerCase(),
    employeeNo: (item) => String(item.employeeNo || ""),
    gross: (item) => Number(item.grossPay || 0),
    deductions: (item) => Number(item.deductionsTotal || 0),
    net: (item) => Number(item.netPay || 0),
    overtime: (item) => Number(item.overtimeMinutes || 0),
  }[key] || ((item) => String(item.employeeName || "").toLowerCase());
  return (a, b) => {
    const left = value(a);
    const right = value(b);
    if (left < right) return -1 * direction;
    if (left > right) return 1 * direction;
    return 0;
  };
}

export const show = async (req, res) => {
  const period = await getPeriod(req.params.id);
  const sort = buildSort({
    basePath: `/hr/payroll/${period.id}`,
    query: req.query,
    allowed: ITEM_SORT,
    defaultKey: "employee",
    defaultDir: "asc",
  });
  const items = [...(period.itemList || [])].sort(compareItems(sort.key, sort.dir));

  return res.render("hr/payroll/show", {
    title: `Payroll ${period.code}`,
    ...flags(req.user),
    period,
    items,
    adjustments: items.flatMap((item) => item.adjustments || []),
    config: period.configValues || null,
    sort,
  });
};

export const generateAction = async (req, res) => {
  try {
    const result = await generatePayroll({
      periodId: req.params.id,
      actorId: req.user.id,
      req,
    });
    req.flash(
      result.incomplete
        ? "error_msg"
        : "success_msg",
      `Generated ${result.items.length} payroll line(s).` +
        (result.incomplete
          ? ` ${result.incomplete} line(s) still need a base rate or attendance before approval.`
          : "")
    );
  } catch (error) {
    return failure(req, res, error, `/hr/payroll/${req.params.id}`);
  }
  return res.redirect(`/hr/payroll/${req.params.id}`);
};

export const submitAction = async (req, res) => {
  try {
    await submitPayroll({ periodId: req.params.id, actorId: req.user.id, req });
    req.flash("success_msg", "Payroll submitted for approval.");
  } catch (error) {
    return failure(req, res, error, `/hr/payroll/${req.params.id}`);
  }
  return res.redirect(`/hr/payroll/${req.params.id}`);
};

export const approveAction = async (req, res) => {
  try {
    await approvePayroll({ periodId: req.params.id, actorId: req.user.id, req });
    req.flash("success_msg", "Payroll approved. Lines are frozen from this point.");
  } catch (error) {
    return failure(req, res, error, `/hr/payroll/${req.params.id}`);
  }
  return res.redirect(`/hr/payroll/${req.params.id}`);
};

export const payAction = async (req, res) => {
  try {
    await markPaid({ periodId: req.params.id, actorId: req.user.id, req });
    req.flash("success_msg", "Payroll marked as paid.");
  } catch (error) {
    return failure(req, res, error, `/hr/payroll/${req.params.id}`);
  }
  return res.redirect(`/hr/payroll/${req.params.id}`);
};

export const cancelAction = async (req, res) => {
  try {
    await cancelPeriod({ periodId: req.params.id, actorId: req.user.id, req });
    req.flash("success_msg", "Payroll period cancelled.");
  } catch (error) {
    return failure(req, res, error, `/hr/payroll/${req.params.id}`);
  }
  return res.redirect(`/hr/payroll/${req.params.id}`);
};

export const adjustmentAddAction = async (req, res) => {
  try {
    await addAdjustment({
      periodId: req.params.id,
      itemId: req.body.itemId,
      input: {
        kind: req.body.kind,
        label: req.body.label,
        amount: req.body.amount,
        note: req.body.note,
      },
      actorId: req.user.id,
      req,
    });
    req.flash("success_msg", "Adjustment saved.");
  } catch (error) {
    return failure(req, res, error, `/hr/payroll/${req.params.id}`);
  }
  return res.redirect(`/hr/payroll/${req.params.id}`);
};

export const adjustmentRemoveAction = async (req, res) => {
  try {
    await removeAdjustment({
      periodId: req.params.id,
      adjustmentId: req.params.adjustmentId,
      actorId: req.user.id,
      req,
    });
    req.flash("success_msg", "Adjustment removed.");
  } catch (error) {
    return failure(req, res, error, `/hr/payroll/${req.params.id}`);
  }
  return res.redirect(`/hr/payroll/${req.params.id}`);
};

export const payslip = async (req, res) => {
  const { period, item, adjustments, snapshot } = await payslipData({
    periodId: req.params.id,
    itemId: req.params.itemId,
  });
  const history = await employeeHistory({ employeeId: item.employeeId, limit: 6 });
  return res.render("hr/payroll/payslip", {
    title: `Payslip ${item.employeeName}`,
    period,
    item,
    adjustments,
    snapshot,
    history,
  });
};

export const exportCsv = async (req, res) => {
  const period = await getPeriod(req.params.id);
  const items = await PayrollItem.findAll({
    where: { periodId: period.id },
    order: [["employeeName", "ASC"]],
  });

  const csv = toCsv(
    [
      "Employee no",
      "Employee",
      "Pay type",
      "Base rate",
      "Days worked",
      "Hours worked",
      "Overtime minutes",
      "Late minutes",
      "Absent days",
      "Basic pay",
      "Overtime pay",
      "Allowances",
      "Deductions",
      "Gross pay",
      "Net pay",
      "Status",
    ],
    items.map((item) => [
      item.employeeNo,
      item.employeeName,
      item.payType,
      item.baseRate,
      item.daysWorked,
      item.hoursWorked,
      item.overtimeMinutes,
      item.lateMinutes,
      item.absentDays,
      formatCurrency(item.basicPay, { symbol: false }),
      formatCurrency(item.overtimePay, { symbol: false }),
      formatCurrency(item.allowancesTotal, { symbol: false }),
      formatCurrency(item.deductionsTotal, { symbol: false }),
      formatCurrency(item.grossPay, { symbol: false }),
      formatCurrency(item.netPay, { symbol: false }),
      period.status,
    ])
  );

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="payroll-${period.code}.csv"`
  );
  return res.send(csv);
};

export default {
  index,
  createAction,
  show,
  generateAction,
  submitAction,
  approveAction,
  payAction,
  cancelAction,
  adjustmentAddAction,
  adjustmentRemoveAction,
  payslip,
  exportCsv,
};
