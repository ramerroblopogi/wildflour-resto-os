import config from "../config/env.js";

export function viewLocals(req, res, next) {
  res.locals.brand = config.brand;
  res.locals.currentPath = req.path;
  res.locals.currentYear = new Date().getFullYear();
  res.locals.query = req.query || {};
  res.locals.session = req.session;

  // Expose queued flash messages to the `flash` partial. Only consume them on
  // rendered GETs, otherwise a redirect would clear the message before the
  // target page renders it.
  res.locals.success_msg = [];
  res.locals.error_msg = [];
  if ((req.method === "GET" || req.method === "HEAD") && typeof req.flash === "function") {
    res.locals.success_msg = req.flash("success_msg");
    res.locals.error_msg = req.flash("error_msg");
  }

  next();
}

export default viewLocals;
