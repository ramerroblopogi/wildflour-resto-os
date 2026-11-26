import { HrError } from "./hrValidation.js";

/**
 * HR time handling.
 *
 * Business dates and shift times are wall-clock values in the HR timezone
 * (Asia/Manila, UTC+08:00, no daylight saving). Clock instants are stored in
 * the database as UTC DATETIME values, exactly like every other DATETIME in
 * this installation (the MySQL session runs at +00:00).
 *
 * Converting a business date + wall-clock time to an instant therefore uses an
 * explicit +08:00 offset instead of the Node process timezone, so results are
 * identical on a laptop set to UTC and a server set to Manila.
 */
export const HR_TIMEZONE = "Asia/Manila";
export const HR_UTC_OFFSET = "+08:00";

const DATE_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: HR_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const TIME_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: HR_TIMEZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function toDate(value) {
  if (value instanceof Date) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new HrError("Invalid date or time value.", { status: 422, code: "HR_INVALID_TIME" });
  }
  return date;
}

/** Business date (`YYYY-MM-DD`) of an instant, in the HR timezone. */
export function localDate(value = new Date()) {
  return DATE_FORMATTER.format(toDate(value));
}

/** Wall-clock `HH:MM` of an instant, in the HR timezone. */
export function localTime(value = new Date()) {
  return TIME_FORMATTER.format(toDate(value));
}

/** Minutes since midnight of an instant, in the HR timezone. */
export function localMinutes(value = new Date()) {
  const [hour, minute] = localTime(value).split(":");
  return Number(hour) * 60 + Number(minute);
}

/**
 * Minutes since midnight for a TIME column value ("09:00:00" / "09:00"), a
 * "HH:MM" form value, or a Date (which is read in the HR timezone).
 */
export function timeToMinutes(value) {
  if (value === undefined || value === null || value === "") return null;
  if (value instanceof Date) return localMinutes(value);
  const match = String(value).trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!match) {
    throw new HrError(`Invalid time "${value}".`, {
      status: 422,
      code: "HR_INVALID_TIME",
    });
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) {
    throw new HrError(`Invalid time "${value}".`, {
      status: 422,
      code: "HR_INVALID_TIME",
    });
  }
  return hour * 60 + minute;
}

export function minutesToTime(value) {
  const minutes = Math.max(0, Math.round(Number(value) || 0));
  const hour = Math.floor(minutes / 60) % 24;
  return `${String(hour).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** `YYYY-MM-DD` + `HH:MM` in the HR timezone → the real UTC instant. */
export function hrInstant(dateOnly, time) {
  const minutes = typeof time === "number" ? time : timeToMinutes(time);
  const safeMinutes = minutes === null ? 0 : minutes;
  const clock = minutesToTime(safeMinutes);
  return new Date(`${dateOnly}T${clock}:00${HR_UTC_OFFSET}`);
}

function utcDateOnly(dateOnly) {
  const date = new Date(`${dateOnly}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) {
    throw new HrError(`Invalid date "${dateOnly}".`, {
      status: 422,
      code: "HR_INVALID_DATE",
    });
  }
  return date;
}

export function addDays(dateOnly, days) {
  const date = utcDateOnly(dateOnly);
  date.setUTCDate(date.getUTCDate() + Number(days || 0));
  return date.toISOString().slice(0, 10);
}

/** Whole calendar days between two `YYYY-MM-DD` values (b - a). */
export function dayDiff(from, to) {
  return Math.round((utcDateOnly(to) - utcDateOnly(from)) / 86400000);
}

/** Inclusive calendar-day span, e.g. 2027-01-01..2027-01-03 → 3. */
export function inclusiveDays(startDate, endDate) {
  return dayDiff(startDate, endDate) + 1;
}

/** 0 = Sunday … 6 = Saturday, independent of the process timezone. */
export function weekdayIndex(dateOnly) {
  return utcDateOnly(dateOnly).getUTCDay();
}

export function startOfWeek(dateOnly, weekStartsOn = 1) {
  const weekday = weekdayIndex(dateOnly);
  const delta = (weekday - weekStartsOn + 7) % 7;
  return addDays(dateOnly, -delta);
}

export function dateRange(startDate, endDate) {
  const days = dayDiff(startDate, endDate);
  if (days < 0) return [];
  return Array.from({ length: days + 1 }, (_, index) => addDays(startDate, index));
}

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function weekdayName(dateOnly) {
  return WEEKDAY_NAMES[weekdayIndex(dateOnly)];
}

/** Calendar year of a business date — used as the leave-balance year. */
export function leaveYear(dateOnly) {
  return Number(String(dateOnly).slice(0, 4));
}

export default {
  HR_TIMEZONE,
  localDate,
  localTime,
  localMinutes,
  timeToMinutes,
  minutesToTime,
  hrInstant,
  addDays,
  dayDiff,
  inclusiveDays,
  startOfWeek,
  dateRange,
  weekdayName,
  leaveYear,
};
