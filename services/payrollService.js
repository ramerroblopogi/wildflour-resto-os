import { Op } from "sequelize";
import {
  sequelize,
  PayrollPeriod,
  PayrollItem,
  PayrollAdjustment,
  Employee,
  Department,
  Attendance,
  Shift,
  LeaveRequest,
} from "../models/index.js";
import { recordAudit } from "./auditService.js";
import { round2 } from "./pricingService.js";
import { dateRange } from "./hrTime.js";

export const PAYROLL_STATUSES = [
  "draft",
  "pending_approval",
  "approved",
  "paid",
  "cancelled",
];

const EDITABLE_STATUSES = ["draft", "pending_approval"];
const MAX_AMOUNT = 1000000;

export class PayrollError extends Error {
  constructor(message, { status = 400, code = "PAYROLL_ERROR", details = null } = {}) {
    super(message);
    this.name = "PayrollError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function fail(message, status = 400, code = "PAYROLL_ERROR", details = null) {
  throw new PayrollError(message, { status, code, details });
}

function money(value) {
  const amount = Number(value || 0);
  return round2(Number.isFinite(amount) ? amount : 0);
}

function parseConfig(raw) {
  if (!raw) return null;
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Compensation rules are supplied per period by HR. Missing or out-of-range
 * values are rejected instead of silently defaulting to an invented number.
 */
export function normaliseConfig(input = {}) {
  const hoursPerDay = Number(input.hoursPerDay);
  const workingDays = Number(input.workingDays);
  const overtimeMultiplier = Number(input.overtimeMultiplier);
  const problems = [];

  if (!Number.isFinite(hoursPerDay) || hoursPerDay < 1 || hoursPerDay > 24) {
    problems.push("hours per day must be between 1 and 24");
  }
  if (!Number.isFinite(workingDays) || workingDays < 1 || workingDays > 31) {
    problems.push("working days in the period must be between 1 and 31");
  }
  if (
    !Number.isFinite(overtimeMultiplier) ||
    overtimeMultiplier < 1 ||
    overtimeMultiplier > 10
  ) {
    problems.push("overtime multiplier must be between 1 and 10");
  }

  if (problems.length) {
    fail(
      `Payroll configuration is incomplete: ${problems.join("; ")}.`,
      422,
      "PAYROLL_CONFIG_INCOMPLETE",
      { problems }
    );
  }

  return {
    hoursPerDay,
    workingDays,
    overtimeMultiplier,
    deductLate: Boolean(input.deductLate),
    deductAbsences: Boolean(input.deductAbsences),
  };
}

async function loadPeriod(periodId, { transaction = null, lock = false } = {}) {
  const period = await PayrollPeriod.findByPk(periodId, {
    transaction,
    ...(lock && transaction ? { lock: transaction.LOCK.UPDATE } : {}),
  });
  if (!period) fail("Payroll period not found.", 404, "PAYROLL_NOT_FOUND");
  return period;
}

function assertEditable(period) {
  if (!EDITABLE_STATUSES.includes(period.status)) {
    fail(
      `A ${period.status.replace("_", " ")} payroll period can no longer be changed.`,
      409,
      "PAYROLL_LOCKED"
    );
  }
}

export async function listPeriods({ status = "", page = 1, pageSize = 20, order = null } = {}) {
  const where = {};
  if (PAYROLL_STATUSES.includes(status)) where.status = status;
  const size = Math.min(100, Math.max(5, Number.parseInt(pageSize, 10) || 20));
  const safePage = Math.max(1, Number.parseInt(page, 10) || 1);

  const { rows, count } = await PayrollPeriod.findAndCountAll({
    where,
    order: order && order.length ? [...order, ["id", "DESC"]] : [["periodStart", "DESC"]],
    limit: size,
    offset: (safePage - 1) * size,
    distinct: true,
  });

  return {
    rows,
    total: count,
    page: safePage,
    pageSize: size,
    pageCount: Math.max(1, Math.ceil(count / size)),
  };
}

export async function getPeriod(periodId) {
  const period = await PayrollPeriod.findByPk(periodId, {
    include: [
      { model: PayrollItem, as: "items", separate: true, order: [["employeeName", "ASC"]] },
    ],
  });
  if (!period) fail("Payroll period not found.", 404, "PAYROLL_NOT_FOUND");

  const items = period.items || [];
  const adjustments = items.length
    ? await PayrollAdjustment.findAll({
        where: { periodItemId: { [Op.in]: items.map((item) => item.id) } },
        order: [["id", "ASC"]],
      })
    : [];
  const byItem = new Map();
  for (const adjustment of adjustments) {
    const list = byItem.get(adjustment.periodItemId) || [];
    list.push(adjustment);
    byItem.set(adjustment.periodItemId, list);
  }
  // Plain objects: Sequelize instances only expose declared attributes, so the
  // joined adjustments and parsed warnings have to be spread onto plain rows
  // before Handlebars can read them.
  period.itemList = items.map((item) => ({
    ...item.get({ plain: true }),
    adjustments: byItem.get(item.id) || [],
    warningList: parseWarnings(item.warnings),
  }));
  period.configValues = parseConfig(period.config);
  return period;
}

function parseWarnings(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** Creates a draft period. `code` defaults to the date range. */
export async function createPeriod({ input = {}, actorId = null, req = null } = {}) {
  const periodStart = String(input.periodStart || "").slice(0, 10);
  const periodEnd = String(input.periodEnd || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(periodStart) || !/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) {
    fail("Period start and end dates are required.", 422, "PAYROLL_INVALID_RANGE");
  }
  if (periodEnd < periodStart) {
    fail("The period end cannot be before the period start.", 422, "PAYROLL_INVALID_RANGE");
  }

  const config = normaliseConfig(input);
  const code = String(input.code || `PAY-${periodStart}-${periodEnd}`)
    .trim()
    .toUpperCase()
    .slice(0, 40);

  return sequelize.transaction(async (transaction) => {
    const overlap = await PayrollPeriod.findOne({
      where: {
        status: { [Op.ne]: "cancelled" },
        periodStart: { [Op.lte]: periodEnd },
        periodEnd: { [Op.gte]: periodStart },
      },
      transaction,
    });
    if (overlap) {
      fail(
        `These dates overlap payroll period ${overlap.code}. Cancel it first if it is wrong.`,
        409,
        "PAYROLL_OVERLAP"
      );
    }

    const existing = await PayrollPeriod.findOne({ where: { code }, transaction });
    if (existing) fail(`Payroll period ${code} already exists.`, 409, "PAYROLL_DUPLICATE_CODE");

    const period = await PayrollPeriod.create(
      {
        code,
        label: String(input.label || "").trim().slice(0, 120) || null,
        periodStart,
        periodEnd,
        payDate: input.payDate ? String(input.payDate).slice(0, 10) : null,
        status: "draft",
        config: JSON.stringify(config),
        notes: String(input.notes || "").trim().slice(0, 255) || null,
        createdBy: actorId,
      },
      { transaction }
    );

    await recordAudit({
      userId: actorId,
      action: "payroll.period.create",
      module: "payroll",
      entityType: "payroll_period",
      entityId: period.id,
      description: `Created payroll period ${period.code} (${periodStart} → ${periodEnd})`,
      metadata: { code: period.code, periodStart, periodEnd, config },
      req,
      transaction,
    });

    return period;
  });
}

/**
 * (Re)computes every payroll line from stored attendance.
 *
 * Basic pay uses the employee's configured pay type and rate. Overtime,
 * lateness and absence deductions use the period configuration; no statutory
 * rate, minimum wage or holiday multiplier is assumed anywhere.
 */
export async function generatePayroll({ periodId, actorId = null, req = null } = {}) {
  return sequelize.transaction(async (transaction) => {
    const period = await loadPeriod(periodId, { transaction, lock: true });
    assertEditable(period);

    const config = parseConfig(period.config);
    if (!config) fail("This period has no compensation configuration.", 422, "PAYROLL_CONFIG_MISSING");
    const checked = normaliseConfig(config);
    const from = period.periodStart;
    const to = period.periodEnd;

    const [employees, records, shifts, leaves, existingItems] = await Promise.all([
      Employee.findAll({
        where: { status: { [Op.ne]: "inactive" } },
        attributes: [
          "id",
          "employeeNo",
          "firstName",
          "lastName",
          "payType",
          "baseRate",
          "status",
          "departmentId",
        ],
        include: [{ model: Department, as: "department", attributes: ["id", "name"] }],
        order: [["lastName", "ASC"]],
        transaction,
      }),
      Attendance.findAll({
        where: { workDate: { [Op.between]: [from, to] } },
        attributes: [
          "id",
          "employeeId",
          "workDate",
          "status",
          "timeIn",
          "workedMinutes",
          "lateMinutes",
          "overtimeMinutes",
        ],
        transaction,
      }),
      Shift.findAll({
        where: {
          shiftDate: { [Op.between]: [from, to] },
          status: "scheduled",
        },
        attributes: ["id", "employeeId", "shiftDate"],
        transaction,
      }),
      LeaveRequest.findAll({
        where: {
          status: "approved",
          startDate: { [Op.lte]: to },
          endDate: { [Op.gte]: from },
        },
        attributes: ["id", "employeeId", "startDate", "endDate"],
        transaction,
      }),
      PayrollItem.findAll({ where: { periodId: period.id }, transaction }),
    ]);

    const recordsByEmployee = new Map();
    for (const record of records) {
      const list = recordsByEmployee.get(record.employeeId) || [];
      list.push(record);
      recordsByEmployee.set(record.employeeId, list);
    }
    const shiftsByEmployee = new Map();
    for (const shift of shifts) {
      const list = shiftsByEmployee.get(shift.employeeId) || [];
      list.push(shift);
      shiftsByEmployee.set(shift.employeeId, list);
    }
    const leaveByEmployee = new Map();
    for (const leave of leaves) {
      const list = leaveByEmployee.get(leave.employeeId) || [];
      list.push(leave);
      leaveByEmployee.set(leave.employeeId, list);
    }
    const days = dateRange(from, to);
    const existingAdjustments = existingItems.length
      ? await PayrollAdjustment.findAll({
          where: { periodItemId: { [Op.in]: existingItems.map((item) => item.id) } },
          transaction,
        })
      : [];
    const adjustmentsByItem = new Map();
    for (const adjustment of existingAdjustments) {
      const list = adjustmentsByItem.get(adjustment.periodItemId) || [];
      list.push(adjustment);
      adjustmentsByItem.set(adjustment.periodItemId, list);
    }

    const kept = [];
    for (const employee of employees) {
      const employeeRecords = recordsByEmployee.get(employee.id) || [];
      const employeeShifts = shiftsByEmployee.get(employee.id) || [];
      const employeeLeaves = leaveByEmployee.get(employee.id) || [];

      const warnings = [];
      let complete = true;

      const baseRate = employee.baseRate === null ? null : Number(employee.baseRate);
      if (baseRate === null || !Number.isFinite(baseRate) || baseRate <= 0) {
        warnings.push("No base rate is configured for this employee.");
        complete = false;
      }

      const clocked = employeeRecords.filter((record) => record.timeIn);
      let daysWorked = 0;
      let hoursWorked = 0;
      let overtimeMinutes = 0;
      let lateMinutes = 0;
      for (const record of clocked) {
        daysWorked += record.status === "half_day" ? 0.5 : 1;
        hoursWorked += Number(record.workedMinutes || 0) / 60;
        overtimeMinutes += Number(record.overtimeMinutes || 0);
        lateMinutes += Number(record.lateMinutes || 0);
      }

      const onLeaveDates = new Set();
      for (const leave of employeeLeaves) {
        for (const date of days) {
          if (date >= leave.startDate && date <= leave.endDate) onLeaveDates.add(date);
        }
      }
      const clockedDates = new Set(clocked.map((record) => record.workDate));
      const absentDays = employeeShifts.filter(
        (shift) => !clockedDates.has(shift.shiftDate) && !onLeaveDates.has(shift.shiftDate)
      ).length;

      if (!clocked.length) {
        warnings.push("No attendance records fall inside this period.");
        complete = false;
      }

      const rate = baseRate && baseRate > 0 ? baseRate : 0;
      const hourlyRate =
        employee.payType === "hourly"
          ? rate
          : employee.payType === "daily"
            ? rate / checked.hoursPerDay
            : rate / checked.workingDays / checked.hoursPerDay;
      const dailyRate =
        employee.payType === "hourly"
          ? rate * checked.hoursPerDay
          : employee.payType === "daily"
            ? rate
            : rate / checked.workingDays;

      const basicPay = money(
        employee.payType === "hourly"
          ? hourlyRate * hoursWorked
          : dailyRate * daysWorked
      );
      const overtimePay = money(
        hourlyRate * checked.overtimeMultiplier * (overtimeMinutes / 60)
      );
      const lateDeduction = checked.deductLate
        ? money((hourlyRate / 60) * lateMinutes)
        : 0;
      const absenceDeduction = checked.deductAbsences
        ? money(dailyRate * absentDays)
        : 0;

      const existing = existingItems.find((item) => item.employeeId === employee.id);
      const adjustments = existing ? adjustmentsByItem.get(existing.id) || [] : [];
      const allowances = money(
        adjustments
          .filter((adjustment) => adjustment.kind === "allowance")
          .reduce((sum, adjustment) => sum + Number(adjustment.amount), 0)
      );
      const manualDeductions = money(
        adjustments
          .filter((adjustment) => adjustment.kind === "deduction")
          .reduce((sum, adjustment) => sum + Number(adjustment.amount), 0)
      );

      const grossPay = money(basicPay + overtimePay + allowances);
      const deductionsTotal = money(manualDeductions + lateDeduction + absenceDeduction);
      let netPay = money(grossPay - deductionsTotal);
      if (netPay < 0) {
        warnings.push("Deductions exceed gross pay; net pay is shown as zero.");
        netPay = 0;
      }

      const values = {
        periodId: period.id,
        employeeId: employee.id,
        employeeNo: employee.employeeNo,
        employeeName: `${employee.firstName} ${employee.lastName}`,
        payType: employee.payType,
        baseRate: baseRate === null ? null : money(baseRate),
        daysWorked: round2(daysWorked),
        hoursWorked: round2(hoursWorked),
        overtimeMinutes,
        lateMinutes,
        absentDays: round2(absentDays),
        basicPay,
        overtimePay,
        allowancesTotal: allowances,
        deductionsTotal,
        grossPay,
        netPay,
        configurationComplete: complete,
        warnings: warnings.length ? JSON.stringify(warnings) : null,
      };

      let item;
      if (existing) {
        await existing.update(values, { transaction });
        item = existing;
      } else {
        item = await PayrollItem.create(values, { transaction });
      }
      item.dataValues.breakdown = {
        hourlyRate: money(hourlyRate),
        dailyRate: money(dailyRate),
        lateDeduction,
        absenceDeduction,
        manualDeductions,
      };
      kept.push(item);
    }

    for (const item of kept) {
      const breakdown = item.dataValues.breakdown;
      await item.update(
        {
          snapshot: JSON.stringify({
            generatedAt: new Date().toISOString(),
            config: checked,
            payType: item.payType,
            baseRate: item.baseRate,
            daysWorked: item.daysWorked,
            hoursWorked: item.hoursWorked,
            overtimeMinutes: item.overtimeMinutes,
            lateMinutes: item.lateMinutes,
            absentDays: item.absentDays,
            breakdown,
            adjustments: (adjustmentsByItem.get(item.id) || []).map((adjustment) => ({
              kind: adjustment.kind,
              label: adjustment.label,
              amount: Number(adjustment.amount),
            })),
          }),
        },
        { transaction }
      );
    }

    const totals = kept.reduce(
      (sum, item) => ({
        gross: sum.gross + Number(item.grossPay),
        deductions: sum.deductions + Number(item.deductionsTotal),
        net: sum.net + Number(item.netPay),
      }),
      { gross: 0, deductions: 0, net: 0 }
    );

    await period.update(
      {
        totalGross: money(totals.gross),
        totalDeductions: money(totals.deductions),
        totalNet: money(totals.net),
      },
      { transaction }
    );

    const incomplete = kept.filter((item) => !item.configurationComplete).length;

    await recordAudit({
      userId: actorId,
      action: "payroll.generate",
      module: "payroll",
      entityType: "payroll_period",
      entityId: period.id,
      description: `Generated ${kept.length} payroll line(s) for ${period.code}` +
        (incomplete ? ` (${incomplete} with incomplete configuration)` : ""),
      metadata: {
        code: period.code,
        employees: kept.length,
        incomplete,
        totals,
        config: checked,
      },
      req,
      transaction,
    });

    return { period, items: kept, totals, incomplete };
  });
}

function recalculateItem(item, adjustments, config) {
  const allowances = money(
    adjustments
      .filter((adjustment) => adjustment.kind === "allowance")
      .reduce((sum, adjustment) => sum + Number(adjustment.amount), 0)
  );
  const manualDeductions = money(
    adjustments
      .filter((adjustment) => adjustment.kind === "deduction")
      .reduce((sum, adjustment) => sum + Number(adjustment.amount), 0)
  );

  const snapshot = item.snapshot ? JSON.parse(item.snapshot) : {};
  const breakdown = snapshot.breakdown || {};
  const grossPay = money(Number(item.basicPay) + Number(item.overtimePay) + allowances);
  const deductionsTotal = money(
    manualDeductions +
      Number(breakdown.lateDeduction || 0) +
      Number(breakdown.absenceDeduction || 0)
  );
  const netPay = Math.max(0, money(grossPay - deductionsTotal));

  return { allowances, grossPay, deductionsTotal, netPay, manualDeductions };
}

async function refreshPeriodTotals(periodId, transaction) {
  const items = await PayrollItem.findAll({ where: { periodId }, transaction });
  const totals = items.reduce(
    (sum, item) => ({
      gross: sum.gross + Number(item.grossPay),
      deductions: sum.deductions + Number(item.deductionsTotal),
      net: sum.net + Number(item.netPay),
    }),
    { gross: 0, deductions: 0, net: 0 }
  );
  await PayrollPeriod.update(
    {
      totalGross: money(totals.gross),
      totalDeductions: money(totals.deductions),
      totalNet: money(totals.net),
    },
    { where: { id: periodId }, transaction }
  );
  return totals;
}

export async function addAdjustment({
  periodId,
  itemId,
  input = {},
  actorId = null,
  req = null,
} = {}) {
  const kind = input.kind === "deduction" ? "deduction" : "allowance";
  const label = String(input.label || "").trim();
  if (label.length < 3) fail("A label of at least 3 characters is required.", 422, "PAYROLL_LABEL_REQUIRED");
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) {
    fail(`Amount must be greater than 0 and at most ${MAX_AMOUNT}.`, 422, "PAYROLL_INVALID_AMOUNT");
  }

  return sequelize.transaction(async (transaction) => {
    const period = await loadPeriod(periodId, { transaction, lock: true });
    assertEditable(period);
    const item = await PayrollItem.findOne({
      where: { id: itemId, periodId: period.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!item) fail("Payroll line not found in this period.", 404, "PAYROLL_ITEM_NOT_FOUND");

    const adjustment = await PayrollAdjustment.create(
      {
        periodItemId: item.id,
        kind,
        label: label.slice(0, 120),
        amount: money(amount),
        note: String(input.note || "").trim().slice(0, 255) || null,
        createdBy: actorId,
      },
      { transaction }
    );

    const adjustments = await PayrollAdjustment.findAll({
      where: { periodItemId: item.id },
      transaction,
    });
    const recalculated = recalculateItem(item, adjustments, parseConfig(period.config));
    await item.update(
      {
        allowancesTotal: recalculated.allowances,
        deductionsTotal: recalculated.deductionsTotal,
        grossPay: recalculated.grossPay,
        netPay: recalculated.netPay,
      },
      { transaction }
    );
    await refreshPeriodTotals(period.id, transaction);

    await recordAudit({
      userId: actorId,
      action: "payroll.adjustment.add",
      module: "payroll",
      entityType: "payroll_item",
      entityId: item.id,
      description: `${kind === "deduction" ? "Deduction" : "Allowance"} "${label}" (${money(amount)}) on ${period.code} for ${item.employeeName}`,
      metadata: { periodId: period.id, employeeId: item.employeeId, kind, label, amount },
      req,
      transaction,
    });

    return adjustment;
  });
}

export async function removeAdjustment({
  periodId,
  adjustmentId,
  actorId = null,
  req = null,
} = {}) {
  return sequelize.transaction(async (transaction) => {
    const period = await loadPeriod(periodId, { transaction, lock: true });
    assertEditable(period);
    const adjustment = await PayrollAdjustment.findByPk(adjustmentId, {
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!adjustment) fail("Adjustment not found.", 404, "PAYROLL_ADJUSTMENT_NOT_FOUND");
    const item = await PayrollItem.findOne({
      where: { id: adjustment.periodItemId, periodId: period.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!item) fail("Payroll line not found in this period.", 404, "PAYROLL_ITEM_NOT_FOUND");

    const removed = { kind: adjustment.kind, label: adjustment.label, amount: Number(adjustment.amount) };
    await adjustment.destroy({ transaction });

    const adjustments = await PayrollAdjustment.findAll({
      where: { periodItemId: item.id },
      transaction,
    });
    const recalculated = recalculateItem(item, adjustments, parseConfig(period.config));
    await item.update(
      {
        allowancesTotal: recalculated.allowances,
        deductionsTotal: recalculated.deductionsTotal,
        grossPay: recalculated.grossPay,
        netPay: recalculated.netPay,
      },
      { transaction }
    );
    await refreshPeriodTotals(period.id, transaction);

    await recordAudit({
      userId: actorId,
      action: "payroll.adjustment.remove",
      module: "payroll",
      entityType: "payroll_item",
      entityId: item.id,
      description: `Removed ${removed.kind} "${removed.label}" from ${period.code}`,
      metadata: { periodId: period.id, employeeId: item.employeeId, removed },
      req,
      transaction,
    });

    return removed;
  });
}

export async function submitPayroll({ periodId, actorId = null, req = null } = {}) {
  return sequelize.transaction(async (transaction) => {
    const period = await loadPeriod(periodId, { transaction, lock: true });
    if (period.status !== "draft") {
      fail("Only a draft payroll period can be submitted for approval.", 409, "PAYROLL_BAD_TRANSITION");
    }
    const items = await PayrollItem.findAll({ where: { periodId: period.id }, transaction });
    if (!items.length) {
      fail("Generate the payroll before submitting it.", 409, "PAYROLL_EMPTY");
    }
    const incomplete = items.filter((item) => !item.configurationComplete);
    if (incomplete.length) {
      fail(
        `${incomplete.length} payroll line(s) are missing configuration (base rate or attendance). Fix them before submitting.`,
        422,
        "PAYROLL_INCOMPLETE"
      );
    }

    await period.update(
      { status: "pending_approval", submittedBy: actorId, submittedAt: new Date() },
      { transaction }
    );

    await recordAudit({
      userId: actorId,
      action: "payroll.submit",
      module: "payroll",
      entityType: "payroll_period",
      entityId: period.id,
      description: `Submitted payroll ${period.code} for approval (${items.length} line(s))`,
      metadata: { code: period.code, items: items.length },
      req,
      transaction,
    });
    return period;
  });
}

/** Approval freezes each line into `snapshot`; later changes cannot rewrite it. */
export async function approvePayroll({ periodId, actorId = null, req = null } = {}) {
  return sequelize.transaction(async (transaction) => {
    const period = await loadPeriod(periodId, { transaction, lock: true });
    if (period.status !== "pending_approval") {
      fail("Only a payroll pending approval can be approved.", 409, "PAYROLL_BAD_TRANSITION");
    }

    const items = await PayrollItem.findAll({
      where: { periodId: period.id },
      transaction,
    });
    const adjustments = items.length
      ? await PayrollAdjustment.findAll({
          where: { periodItemId: { [Op.in]: items.map((item) => item.id) } },
          transaction,
        })
      : [];

    for (const item of items) {
      const snapshot = item.snapshot ? JSON.parse(item.snapshot) : {};
      await item.update(
        {
          snapshot: JSON.stringify({
            ...snapshot,
            approvedAt: new Date().toISOString(),
            approvedBy: actorId,
            frozen: {
              baseRate: item.baseRate,
              daysWorked: item.daysWorked,
              hoursWorked: item.hoursWorked,
              overtimeMinutes: item.overtimeMinutes,
              lateMinutes: item.lateMinutes,
              absentDays: item.absentDays,
              basicPay: item.basicPay,
              overtimePay: item.overtimePay,
              allowancesTotal: item.allowancesTotal,
              deductionsTotal: item.deductionsTotal,
              grossPay: item.grossPay,
              netPay: item.netPay,
            },
            adjustments: adjustments
              .filter((adjustment) => adjustment.periodItemId === item.id)
              .map((adjustment) => ({
                kind: adjustment.kind,
                label: adjustment.label,
                amount: Number(adjustment.amount),
              })),
          }),
        },
        { transaction }
      );
    }

    await period.update(
      { status: "approved", approvedBy: actorId, approvedAt: new Date() },
      { transaction }
    );

    await recordAudit({
      userId: actorId,
      action: "payroll.approve",
      module: "payroll",
      entityType: "payroll_period",
      entityId: period.id,
      description: `Approved payroll ${period.code} (${items.length} line(s), net ${period.totalNet})`,
      metadata: { code: period.code, items: items.length, totalNet: Number(period.totalNet) },
      req,
      transaction,
    });
    return period;
  });
}

/** Payment can happen exactly once: only approved → paid is allowed. */
export async function markPaid({ periodId, actorId = null, req = null } = {}) {
  return sequelize.transaction(async (transaction) => {
    const period = await loadPeriod(periodId, { transaction, lock: true });
    if (period.status === "paid") {
      fail("This payroll period has already been marked paid.", 409, "PAYROLL_ALREADY_PAID");
    }
    if (period.status !== "approved") {
      fail("Only an approved payroll period can be marked paid.", 409, "PAYROLL_BAD_TRANSITION");
    }

    await period.update(
      { status: "paid", paidBy: actorId, paidAt: new Date() },
      { transaction }
    );

    await recordAudit({
      userId: actorId,
      action: "payroll.pay",
      module: "payroll",
      entityType: "payroll_period",
      entityId: period.id,
      description: `Marked payroll ${period.code} as paid (net ${period.totalNet})`,
      metadata: { code: period.code, totalNet: Number(period.totalNet) },
      req,
      transaction,
    });
    return period;
  });
}

export async function cancelPeriod({ periodId, actorId = null, req = null } = {}) {
  return sequelize.transaction(async (transaction) => {
    const period = await loadPeriod(periodId, { transaction, lock: true });
    if (!["draft", "pending_approval"].includes(period.status)) {
      fail("Only an unapproved payroll period can be cancelled.", 409, "PAYROLL_BAD_TRANSITION");
    }
    await period.update({ status: "cancelled" }, { transaction });
    await recordAudit({
      userId: actorId,
      action: "payroll.cancel",
      module: "payroll",
      entityType: "payroll_period",
      entityId: period.id,
      description: `Cancelled payroll ${period.code}`,
      metadata: { code: period.code },
      req,
      transaction,
    });
    return period;
  });
}

export async function payslipData({ periodId, itemId } = {}) {
  const period = await PayrollPeriod.findByPk(periodId);
  if (!period) fail("Payroll period not found.", 404, "PAYROLL_NOT_FOUND");
  const item = await PayrollItem.findOne({
    where: { id: itemId, periodId },
    include: [{ model: Employee, as: "employee", attributes: ["id", "employeeNo", "firstName", "lastName"] }],
  });
  if (!item) fail("Payslip not found.", 404, "PAYROLL_ITEM_NOT_FOUND");
  const adjustments = await PayrollAdjustment.findAll({
    where: { periodItemId: item.id },
    order: [["id", "ASC"]],
  });
  const snapshot = item.snapshot ? JSON.parse(item.snapshot) : {};
  return { period, item, adjustments, snapshot };
}

export async function employeeHistory({ employeeId, limit = 12 } = {}) {
  return PayrollItem.findAll({
    where: { employeeId },
    include: [
      {
        model: PayrollPeriod,
        as: "period",
        attributes: ["id", "code", "periodStart", "periodEnd", "status", "payDate"],
        where: { status: { [Op.in]: ["approved", "paid"] } },
        required: true,
      },
    ],
    order: [["id", "DESC"]],
    limit: Math.min(50, Math.max(1, Number(limit) || 12)),
  });
}

export default {
  listPeriods,
  getPeriod,
  createPeriod,
  generatePayroll,
  addAdjustment,
  removeAdjustment,
  submitPayroll,
  approvePayroll,
  markPaid,
  cancelPeriod,
  payslipData,
  employeeHistory,
  normaliseConfig,
  PayrollError,
  PAYROLL_STATUSES,
};
