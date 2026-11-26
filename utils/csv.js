/**
 * Minimal RFC 4180 CSV reader/writer for the business-data importer.
 *
 * Written in-repo rather than adding `csv-parse`: the importer only needs
 * comma-separated, quoted-field support and the project already avoids adding
 * dependencies for small needs. It handles:
 *   - an optional UTF-8 BOM
 *   - CRLF and LF line endings
 *   - quoted fields, including embedded commas, quotes ("" → ") and newlines
 *   - blank lines (ignored)
 *
 * It deliberately does NOT accept:
 *   - a delimiter other than a comma
 *   - trailing junk columns (a row with the wrong field count is an error, not
 *     a silent shift)
 *   - more than MAX_ROWS data rows or MAX_BYTES of input
 */

export const MAX_BYTES = 1_000_000;
export const MAX_ROWS = 2000;

function splitRecords(text) {
  const records = [];
  let fields = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];

    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += character;
      }
      continue;
    }

    if (character === '"') {
      quoted = true;
      continue;
    }
    if (character === ",") {
      fields.push(field);
      field = "";
      continue;
    }
    if (character === "\r") continue;
    if (character === "\n") {
      fields.push(field);
      records.push(fields);
      fields = [];
      field = "";
      continue;
    }
    field += character;
  }

  fields.push(field);
  records.push(fields);
  return records;
}

function isBlank(record) {
  return record.every((value) => value.trim() === "");
}

/**
 * Parses CSV text into headers + rows.
 * Row numbers are spreadsheet numbers: the header is row 1, the first data row
 * is row 2. Errors are file-level and refer to the row where they occurred.
 */
export function parseCsv(text) {
  const errors = [];
  const byteLength = Buffer.byteLength(String(text || ""), "utf8");

  if (byteLength > MAX_BYTES) {
    return {
      headers: [],
      rows: [],
      errors: [
        {
          rowNumber: 0,
          column: null,
          code: "FILE_TOO_LARGE",
          message: `The file is ${byteLength} bytes; the limit is ${MAX_BYTES}.`,
          value: "",
        },
      ],
    };
  }

  const cleaned = String(text || "").replace(/^\uFEFF/, "");
  if (!cleaned.trim()) {
    return {
      headers: [],
      rows: [],
      errors: [
        {
          rowNumber: 0,
          column: null,
          code: "EMPTY_FILE",
          message: "The file is empty.",
          value: "",
        },
      ],
    };
  }

  const records = splitRecords(cleaned).filter((record) => !isBlank(record));
  const headers = (records.shift() || []).map((value) => value.trim());

  if (!headers.length || headers.every((header) => header === "")) {
    errors.push({
      rowNumber: 1,
      column: null,
      code: "MISSING_HEADER",
      message: "The first row must be the header row.",
      value: "",
    });
    return { headers: [], rows: [], errors };
  }

  const rows = [];
  const seen = new Set();
  for (const header of headers) {
    if (header && seen.has(header)) {
      errors.push({
        rowNumber: 1,
        column: header,
        code: "DUPLICATE_COLUMN",
        message: `The column "${header}" appears more than once.`,
        value: header,
      });
    }
    seen.add(header);
  }

  records.forEach((record, index) => {
    const rowNumber = index + 2;
    if (record.length !== headers.length) {
      errors.push({
        rowNumber,
        column: null,
        code: "ROW_WIDTH",
        message: `Row ${rowNumber} has ${record.length} field(s) but the header has ${headers.length}.`,
        value: "",
      });
      return;
    }
    const values = {};
    headers.forEach((header, position) => {
      values[header] = record[position] === undefined ? "" : record[position];
    });
    rows.push({ number: rowNumber, values });
  });

  if (rows.length > MAX_ROWS) {
    errors.push({
      rowNumber: 0,
      column: null,
      code: "TOO_MANY_ROWS",
      message: `The file has ${rows.length} data rows; the limit is ${MAX_ROWS}.`,
      value: "",
    });
  }

  return { headers, rows: rows.slice(0, MAX_ROWS), errors };
}

/** Formula-injection safe escaping, matching controllers/reportsController.js. */
export function csvEscape(value) {
  if (value === null || value === undefined) return "";
  let text = String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function toCsv(headers, rows) {
  return [
    headers.map(csvEscape).join(","),
    ...rows.map((row) => row.map(csvEscape).join(",")),
  ].join("\r\n");
}

export default { parseCsv, toCsv, csvEscape, MAX_BYTES, MAX_ROWS };
