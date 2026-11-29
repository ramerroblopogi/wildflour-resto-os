/**
 * System-wide sorting.
 *
 * Every list page declares a whitelist of sortable columns. The requested
 * `?sort=` value is only honoured when it is in that whitelist, so a crafted
 * field name can never reach an ORDER BY clause. Links are generated server
 * side and keep the current filters and pagination window.
 */

const RESERVED = new Set(["sort", "dir", "page"]);

function toggleDirection(current, field, key, dir) {
  if (current === field) return dir === "asc" ? "desc" : "asc";
  return "asc";
}

function href({ basePath, query, field, dir }) {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query || {})) {
    if (RESERVED.has(name)) continue;
    if (value === undefined || value === null || value === "") continue;
    params.set(name, String(value));
  }
  params.set("sort", field);
  params.set("dir", dir);
  return `${basePath}?${params.toString()}`;
}

/**
 * @param {object} options
 * @param {string} options.basePath  route the table lives on
 * @param {object} options.query     req.query (filters are preserved)
 * @param {object} options.allowed   { field: { order(dir), defaultDir, label } }
 * @param {string} options.defaultKey
 */
export function buildSort({
  basePath,
  query = {},
  allowed = {},
  defaultKey,
  defaultDir = "desc",
} = {}) {
  const keys = Object.keys(allowed);
  const requested = String(query.sort || "");
  const valid = keys.includes(requested);
  const key = valid ? requested : defaultKey || keys[0];
  const spec = allowed[key] || {};
  const requestedDir = String(query.dir || "").toLowerCase();
  // An unknown sort field falls back to the column's own default direction too,
  // so a crafted query cannot leave the table in a surprising state.
  const dir = valid && (requestedDir === "asc" || requestedDir === "desc")
    ? requestedDir
    : spec.defaultDir || defaultDir;

  let order;
  if (typeof spec.order === "function") {
    order = spec.order(dir);
  } else if (Array.isArray(spec.order)) {
    order = spec.order.map((entry) =>
      Array.isArray(entry) ? [...entry.slice(0, -1), dir.toUpperCase()] : entry
    );
  } else {
    order = [[spec.column || key, dir.toUpperCase()]];
  }

  const hrefs = {};
  const directions = {};
  for (const field of keys) {
    const nextDir = toggleDirection(key, field, key, dir);
    hrefs[field] = href({ basePath, query, field, dir: nextDir });
    directions[field] =
      field === key ? (dir === "asc" ? "ascending" : "descending") : "none";
  }

  return { key, dir, order, hrefs, directions };
}

/** Column header helper data for non-table callers (CSV, JSON). */
export function csvSortKey(sort) {
  return sort?.key || null;
}

export default { buildSort, csvSortKey };
