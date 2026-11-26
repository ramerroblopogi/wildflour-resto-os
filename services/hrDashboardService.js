import { Op, QueryTypes } from "sequelize";
import {
  sequelize,
  Employee,
  LeaveRequest,
  Shift,
} from "../models/index.js";
import { localDate, addDays, leaveYear } from "./hrTime.js";
import {
  attendanceTotals,
  hrPolicy,
  myAttendance,
} from "./attendanceService.js";
import { upcomingShifts, weeklySchedule, todayShift } from "./shiftService.js";
import { leaveBalances, pendingLeaveCount, pendingLeaveRequests } from "./leaveService.js";

async function headcountByDepartment() {
  return sequelize.query(
    "SELECT COALESCE(d.name, 'Unassigned') AS department, COUNT(e.id) AS total " +
      "FROM `employees` e LEFT JOIN `departments` d ON d.id = e.department_id " +
      "WHERE e.status = 'active' GROUP BY d.id, d.name ORDER BY total DESC, department ASC",
    { type: QueryTypes.SELECT }
  );
}

async function onLeaveToday({ limit = 8 } = {}) {
  const today = localDate();
  return LeaveRequest.findAll({
    where: {
      status: "approved",
      startDate: { [Op.lte]: today },
      endDate: { [Op.gte]: today },
    },
    include: [
      {
        model: Employee,
        as: "employee",
        attributes: ["id", "employeeNo", "firstName", "lastName"],
      },
    ],
    order: [["startDate", "ASC"]],
    limit,
  });
}

/**
 * Every number below is a live query. Nothing is hardcoded and no attendance
 * row is created to make a metric look populated.
 */
export async function hrDashboard() {
  const today = localDate();
  const policy = await hrPolicy();

  const [
    totalActiveEmployees,
    onLeaveEmployees,
    totals,
    scheduledToday,
    upcoming,
    pendingCount,
    pendingRows,
    headcount,
    week,
  ] = await Promise.all([
    Employee.count({ where: { status: "active" } }),
    Employee.count({ where: { status: "on_leave" } }),
    attendanceTotals(today),
    Shift.count({ where: { shiftDate: today, status: "scheduled" } }),
    upcomingShifts({ days: 7, limit: 8 }),
    pendingLeaveCount(),
    pendingLeaveRequests({ limit: 8 }),
    headcountByDepartment(),
    weeklySchedule({ weekOf: today, weekStartsOn: policy.weekStartsOn }),
  ]);

  return {
    today,
    timezone: policy.timezone,
    policy,
    totals: {
      totalActiveEmployees,
      employeesMarkedOnLeave: onLeaveEmployees,
      presentToday: totals.present,
      lateToday: totals.late,
      absentToday: totals.absent,
      onLeaveToday: totals.onLeave,
      scheduledShiftsToday: scheduledToday,
      pendingLeaveRequests: pendingCount,
      upcomingShifts: upcoming.length,
    },
    absentEmployees: totals.absentEmployees,
    onLeaveRows: await onLeaveToday({ limit: 8 }),
    upcomingShifts: upcoming,
    pendingLeave: pendingRows,
    headcount,
    week,
  };
}

/** Self-service payload for one employee. */
export async function employeeHrHome(employee) {
  const today = localDate();
  const year = leaveYear(today);
  const [attendance, shift, upcoming, balances, recentLeave, week] = await Promise.all([
    myAttendance(employee.id, { days: 14 }),
    todayShift(employee.id),
    upcomingShifts({ employeeId: employee.id, days: 14, limit: 6 }),
    leaveBalances(employee.id, year),
    LeaveRequest.findAll({
      where: { employeeId: employee.id },
      order: [
        ["startDate", "DESC"],
        ["id", "DESC"],
      ],
      limit: 6,
    }),
    weeklySchedule({ weekOf: today, employeeId: employee.id }),
  ]);

  return {
    today,
    year,
    attendance,
    shift,
    upcoming,
    balances,
    recentLeave,
    week,
    weekEnd: addDays(today, 6),
  };
}

export default { hrDashboard, employeeHrHome };
