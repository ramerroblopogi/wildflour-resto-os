import { HrError } from "../services/hrValidation.js";

/** Builds windowed pagination links without trusting client-supplied markup. */
export function paginationLinks({ basePath, query = {}, page = 1, pageCount = 1, window = 5 }) {
  const total = Math.max(1, pageCount);
  const current = Math.min(Math.max(1, page), total);
  const start = Math.max(1, Math.min(current - Math.floor(window / 2), total - window + 1));
  const end = Math.min(total, start + window - 1);

  const href = (target) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (key === "page") continue;
      if (value === undefined || value === null || value === "") continue;
      params.set(key, String(value));
    }
    params.set("page", String(target));
    return `${basePath}?${params.toString()}`;
  };

  return {
    page: current,
    pageCount: total,
    previous: current > 1 ? href(current - 1) : null,
    next: current < total ? href(current + 1) : null,
    links: Array.from({ length: end - start + 1 }, (_, index) => {
      const number = start + index;
      return { number, href: href(number), active: number === current };
    }),
  };
}

export function isHrError(error) {
  return error instanceof HrError;
}

/**
 * Normalises an HrError for a form re-render. Non-HR errors are re-thrown so the
 * application error middleware still logs and renders them as 500s.
 */
export function formFailure(error, { form = {}, extra = {} } = {}) {
  if (!(error instanceof HrError)) throw error;
  return {
    status: error.status && error.status >= 400 ? error.status : 422,
    view: {
      errors: error.errors || {},
      errorMessage: error.message,
      form,
      ...extra,
    },
  };
}

/** Flash + redirect helper used by every HR action. */
export function done(req, res, type, message, redirectTo) {
  req.flash(type, message);
  return res.redirect(redirectTo);
}

export function queryFlag(value) {
  return ["1", "true", "on", "yes"].includes(String(value ?? "").toLowerCase());
}

export function plain(instance) {
  return instance && typeof instance.get === "function"
    ? instance.get({ plain: true })
    : instance;
}

export default { paginationLinks, isHrError, formFailure, done, plain };
