export function notFound(req, res) {
  if (req.path.startsWith("/api")) {
    return res.status(404).json({ error: "Not found" });
  }
  return res.status(404).render("errors/404", {
    title: "Page not found",
    currentUser: req.user || null,
  });
}

export function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);

  const status =
    error.code === "EBADCSRFTOKEN"
      ? 403
      : Number.isInteger(error.status) && error.status >= 400
        ? error.status
        : 500;

  const requestId = req.id || "unknown";

  if (status >= 500) {
    console.error(
      `[error] ${requestId} ${req.method} ${req.originalUrl}:`,
      error.stack || error.message
    );
  }

  if (req.path.startsWith("/api") || req.accepts(["html", "json"]) === "json") {
    return res.status(status).json({
      error:
        status >= 500
          ? "Internal server error"
          : error.code === "EBADCSRFTOKEN"
            ? "Invalid or missing CSRF token"
            : error.message,
      requestId,
    });
  }

  if (status === 403) {
    return res.status(403).render("errors/403", {
      title: "Access denied",
      currentUser: req.user || null,
      message:
        error.code === "EBADCSRFTOKEN"
          ? "Your session token expired or the form was tampered with. Please go back and try again."
          : "You do not have permission to perform this action.",
    });
  }

  if (status === 404) {
    return res.status(404).render("errors/404", {
      title: "Page not found",
      currentUser: req.user || null,
    });
  }

  return res.status(status).render("errors/500", {
    title: "Something went wrong",
    currentUser: req.user || null,
    requestId,
  });
}
