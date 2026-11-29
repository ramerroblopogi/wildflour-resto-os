import hbs from "hbs";
import { localTime } from "../services/hrTime.js";
import Handlebars from "handlebars";

const moneyFormatter = new Intl.NumberFormat("en-PH", {
  style: "currency",
  currency: "PHP",
  minimumFractionDigits: 2,
});

const dateFormatter = new Intl.DateTimeFormat("en-PH", {
  timeZone: "Asia/Manila",
  day: "2-digit",
  month: "short",
  year: "numeric",
});

const dateTimeFormatter = new Intl.DateTimeFormat("en-PH", {
  timeZone: "Asia/Manila",
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function registerHandlebarsHelpers() {
  hbs.registerHelper("eq", (a, b) => a === b);
  hbs.registerHelper("ne", (a, b) => a !== b);
  hbs.registerHelper("gt", (a, b) => Number(a) > Number(b));
  hbs.registerHelper("gte", (a, b) => Number(a) >= Number(b));
  hbs.registerHelper("lt", (a, b) => Number(a) < Number(b));
  hbs.registerHelper("lte", (a, b) => Number(a) <= Number(b));
  hbs.registerHelper("and", (...args) => args.slice(0, -1).every(Boolean));
  hbs.registerHelper("or", (...args) => args.slice(0, -1).some(Boolean));
  hbs.registerHelper("not", (value) => !value);
  hbs.registerHelper("toString", (value) =>
    value === null || value === undefined ? "" : String(value)
  );
  hbs.registerHelper("subtract", (a, b) => Number(a || 0) - Number(b || 0));
  hbs.registerHelper("multiply", (a, b) => Number(a || 0) * Number(b || 0));

  hbs.registerHelper("formatMoney", (value) => {
    const amount = Number(value);
    if (!Number.isFinite(amount)) return "₱0.00";
    return moneyFormatter.format(amount);
  });

  hbs.registerHelper("formatDate", (value) => {
    if (!value) return "—";
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? "—" : dateFormatter.format(date);
  });

  hbs.registerHelper("formatDateTime", (value) => {
    if (!value) return "—";
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? "—" : dateTimeFormatter.format(date);
  });

  hbs.registerHelper("formatTime", (value) => {
    if (!value) return "—";
    const match = String(value).match(/^(\d{1,2}):(\d{2})/);
    return match ? `${match[1].padStart(2, "0")}:${match[2]}` : "—";
  });

  // Time of day for an instant (attendance DATETIME) or a TIME string.
  hbs.registerHelper("formatClock", (value) => {
    if (!value) return "—";
    if (value instanceof Date) return localTime(value);
    const asDate = new Date(value);
    if (!Number.isNaN(asDate.getTime())) return localTime(asDate);
    const match = String(value).match(/^(\d{1,2}):(\d{2})/);
    return match ? `${match[1].padStart(2, "0")}:${match[2]}` : "—";
  });
  hbs.registerHelper("formatMinutes", (value) => {
    const total = Number(value);
    if (!Number.isFinite(total) || total <= 0) return "—";
    const hours = Math.floor(total / 60);
    const minutes = Math.round(total % 60);
    if (!hours) return `${minutes}m`;
    return `${hours}h ${String(minutes).padStart(2, "0")}m`;
  });
  hbs.registerHelper("payrollStatusLabel", (value) => {
    const map = {
      draft: "Draft",
      pending_approval: "For review",
      approved: "Approved",
      paid: "Paid",
      cancelled: "Cancelled",
    };
    return map[String(value)] || "Draft";
  });
  hbs.registerHelper("initials", (value) => {
    if (!value || typeof value !== "string") return "?";
    return value
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((part) => part.charAt(0).toUpperCase())
      .join("");
  });

  /**
   * Sortable table header. Usage: {{sortLink "net" "Net pay" "wf-num"}}
   * The link markup comes from services/sorting.js, so query values never
   * reach SQL: only whitelisted keys are ever emitted.
   */
  hbs.registerHelper("sortLink", (field, label, klass, options) => {
    if (klass && typeof klass === "object") {
      options = klass;
      klass = "";
    }
    const state = options?.data?.root?.sort;
    const text = Handlebars.escapeExpression(String(label ?? ""));
    const href = state?.hrefs?.[field];
    if (!href) {
      return new Handlebars.SafeString(
        `<th${klass ? ` class="${Handlebars.escapeExpression(klass)}"` : ""}>${text}</th>`
      );
    }
    const active = state.key === field;
    const aria = state.directions?.[field] || "none";
    const arrow = active ? (state.dir === "asc" ? "\u25B2" : "\u25BC") : "\u2195";
    const classes = ["wf-th-sort", klass, active ? "is-sorted" : ""]
      .filter(Boolean)
      .join(" ");
    return new Handlebars.SafeString(
      `<th class="${classes}" aria-sort="${aria}">` +
        `<a class="wf-sort" href="${Handlebars.escapeExpression(href)}">${text}` +
        ` <span class="wf-sort-arrow" aria-hidden="true">${arrow}</span></a></th>`
    );
  });

  hbs.registerHelper("titleCase", (value) => {
    if (!value || typeof value !== "string") return "";
    return value
      .replace(/[_.]/g, " ")
      .replace(/\b\w/g, (character) => character.toUpperCase());
  });
}

export default registerHandlebarsHelpers;
