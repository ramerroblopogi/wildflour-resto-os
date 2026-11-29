/*
    MIT License
    
    Copyright (c) 2025 Christian I. Cabrera || XianFire Framework
    Mindoro State University - Philippines

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE.
*/

import express from "express";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import session from "express-session";
import flash from "connect-flash";
import hbs from "hbs";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

import config from "./config/env.js";
import "./models/index.js";
import { sequelize } from "./models/db.js";
import router from "./routes/index.js";
import { csrfProtection } from "./middleware/csrf.js";
import { loadUser } from "./middleware/auth.js";
import { viewLocals } from "./middleware/locals.js";
import { notFound, errorHandler } from "./middleware/errors.js";
import { registerHandlebarsHelpers } from "./utils/handlebars.js";
import { SequelizeSessionStore } from "./services/sessionStore.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
const PORT = config.port;

app.disable("x-powered-by");

// Behind the Hostinger reverse proxy / load balancer, trust exactly one hop so
// req.ip and req.secure reflect the client connection instead of the proxy.
if (config.isProduction) app.set("trust proxy", 1);

// ── Security headers ─────────────────────────────────────────────────────────
app.use((req, res, next) => {
  req.id = crypto.randomUUID();
  res.setHeader("X-Request-Id", req.id);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  if (config.isProduction) {
    res.setHeader(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains"
    );
  }
  res.setHeader(
    "Permissions-Policy",
    "geolocation=(), microphone=(), camera=()"
  );
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data:",
      "connect-src 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "object-src 'none'",
    ].join("; ")
  );
  next();
});

// ── Body parsing & static assets ─────────────────────────────────────────────
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true, limit: "1mb" }));
app.use(express.static(path.join(process.cwd(), "public")));

// ── Health check (public; Render health checks and uptime probes) ────────────
// Declared before sessions/CSRF so a probe never writes a session row.
app.get("/healthz", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    await Promise.race([
      sequelize.query("SELECT 1"),
      new Promise((resolve, reject) => {
        setTimeout(() => reject(new Error("database probe timed out")), 4000).unref();
      }),
    ]);
    return res.status(200).json({
      status: "ok",
      database: "reachable",
      uptimeSeconds: Math.round(process.uptime()),
    });
  } catch (error) {
    // Never echo driver errors: they can contain host, user or socket details.
    console.error(`[health] database probe failed: ${error.message}`);
    return res.status(503).json({ status: "degraded", database: "unavailable" });
  }
});

// ── Views: XianFire `.xian` = Handlebars ─────────────────────────────────────
registerHandlebarsHelpers();

app.engine("xian", (filePath, options, callback) => {
  hbs.__express(filePath, options, (error, html) =>
    error ? callback(error) : callback(null, html)
  );
});
app.set("views", path.join(__dirname, "views"));
app.set("view engine", "xian");

// Register partials synchronously so the first request can use them.
const partialsDir = path.join(__dirname, "views/partials");
for (const file of fs.readdirSync(partialsDir)) {
  if (!file.endsWith(".xian")) continue;
  hbs.registerPartial(
    file.replace(".xian", ""),
    fs.readFileSync(path.join(partialsDir, file), "utf8")
  );
}

// ── Sessions (persistent MySQL store) ────────────────────────────────────────
const sessionStore = new SequelizeSessionStore();

app.use(
  session({
    name: config.session.name,
    secret: config.session.secret,
    store: sessionStore,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: config.isProduction,
      maxAge: config.session.maxAgeMs,
    },
  })
);
app.use(flash());

// ── View locals, CSRF and authenticated user ─────────────────────────────────
app.use(viewLocals);
app.use(csrfProtection);
app.use(loadUser);

// ── Routes ───────────────────────────────────────────────────────────────────
app.use("/", router);

app.use(notFound);
app.use(errorHandler);

export default app;

if (!process.env.ELECTRON && config.env !== "test") {
  // Render, Hostinger and most PaaS platforms inject PORT and route traffic to
  // the container interface, so bind externally instead of to localhost.
  const HOST = process.env.HOST || "0.0.0.0";

  const server = app.listen(PORT, HOST, () => {
    console.log(
      `🔥 Wildflour Resto OS listening on ${HOST}:${PORT} (${config.env})`
    );
    sessionStore
      .pruneExpired()
      .then((count) => {
        if (count) console.log(`[session] pruned ${count} expired session(s)`);
      })
      .catch((error) => console.error(`[session] prune failed: ${error.message}`));
  });

  // Platforms send SIGTERM on redeploy/restart: stop accepting connections,
  // then close the pool so MySQL is not left with dead sessions.
  const shutdown = (signal) => {
    console.log(`[app] ${signal} received, shutting down`);
    server.close(() => {
      sequelize
        .close()
        .catch((error) => console.error(`[app] pool close failed: ${error.message}`))
        .finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}
