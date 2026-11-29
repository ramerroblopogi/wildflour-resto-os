function cell(value) {
  if (value === null || value === undefined) return "";
  const text = value instanceof Date ? value.toISOString() : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** RFC 4180-ish CSV: CRLF rows, quoted cells, trailing newline. */
export function toCsv(headers = [], rows = []) {
  return `${[headers, ...rows].map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`;
}

export function formatCurrency(value, { symbol = true } = {}) {
  const amount = Number(value || 0);
  const rounded = Number.isFinite(amount) ? amount.toFixed(2) : "0.00";
  return symbol ? `₱${rounded}` : rounded;
}

export default { toCsv, formatCurrency };
