import { Setting } from "../models/index.js";

export function parseBoolean(value, fallback = false) {
  if (value === undefined || value === null || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).toLowerCase());
}

export function parseNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** Reads a set of setting keys in one query. Missing keys are simply absent. */
export async function getSettings(keys = []) {
  if (!keys.length) return {};
  const rows = await Setting.findAll({ where: { key: keys } });
  return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}

export default { getSettings, parseBoolean, parseNumber };
