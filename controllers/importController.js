/**
 * Admin-only business-data import.
 *
 * Flow: upload (paste or file) → preview/validate → explicit confirmation →
 * transactional apply. The uploaded text is held in memory for 15 minutes,
 * keyed by a random id, and never written to the filesystem (the Render Free
 * filesystem is ephemeral anyway). The preview is therefore not durable, but
 * the *import* is: import_batches + audit_logs record the SHA-256 of the exact
 * bytes that were applied.
 */
import crypto from "node:crypto";
import { TEMPLATES } from "../services/importTemplates.js";
import {
  ImportError,
  analyseImport,
  applyImport,
  listRecentBatches,
  readinessOverview,
  rejectsCsv,
} from "../services/importService.js";
import { getSettings } from "../services/settingsService.js";
import { MAX_BYTES, MAX_ROWS } from "../utils/csv.js";

const STAGE_TTL_MS = 15 * 60 * 1000;
const MAX_STAGED = 5;
const staged = new Map();

function pruneStaged() {
  const cutoff = Date.now() - STAGE_TTL_MS;
  for (const [id, entry] of staged) {
    if (entry.createdAt < cutoff) staged.delete(id);
  }
}

function stage({ templateKey, text, sha256, filename }) {
  pruneStaged();
  while (staged.size >= MAX_STAGED) {
    const oldest = [...staged.entries()].sort(
      (a, b) => a[1].createdAt - b[1].createdAt
    )[0];
    staged.delete(oldest[0]);
  }
  const id = crypto.randomUUID();
  staged.set(id, { templateKey, text, sha256, filename, createdAt: Date.now() });
  return id;
}

function sendCsv(res, filename, csv) {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  return res.send(`\uFEFF${csv}`);
}

function previewCells(row) {
  return Object.entries(row.data)
    .slice(0, 4)
    .map(([key, value]) => `${key}: ${value}`);
}

function viewModel(analysis, extra = {}) {
  return {
    template: analysis.template,
    headers: analysis.headers,
    errors: analysis.errors,
    warnings: analysis.warnings,
    counts: analysis.counts,
    previewRows: analysis.rows.slice(0, 25).map((row) => ({
      number: row.number,
      status: row.status,
      cells: previewCells(row),
    })),
    hiddenRows: Math.max(0, analysis.rows.length - 25),
    maxBytes: MAX_BYTES,
    maxRows: MAX_ROWS,
    ...extra,
  };
}

export const index = async (req, res) => {
  pruneStaged();
  const [readiness, batches, branchInfo] = await Promise.all([
    readinessOverview(),
    listRecentBatches(10),
    getSettings(["restaurant_name", "branch_name", "branch_address"]),
  ]);

  return res.render("admin/imports/index", {
    title: "Business data import",
    templates: Object.values(TEMPLATES).map((template) => ({
      ...template,
      readiness: readiness[template.key] || { ready: false, missing: [] },
      columnCount: template.columns.length,
      requiredCount: template.columns.filter((column) => column.required).length,
    })),
    readiness,
    batches,
    // NOT `settings`: hbs reserves that key for Express view settings.
    branchInfo,
    selectedTemplate: String(req.query.template || ""),
    maxBytes: MAX_BYTES,
    maxRows: MAX_ROWS,
  });
};

export const preview = async (req, res) => {
  const templateKey = String(req.body.template || "");
  const text = String(req.body.csv || "");
  const filename = req.body.filename ? String(req.body.filename).slice(0, 255) : null;

  if (!TEMPLATES[templateKey]) {
    req.flash("error_msg", "Choose an import template first.");
    return res.redirect("/admin/imports");
  }
  if (!text.trim()) {
    req.flash("error_msg", "Attach a CSV file or paste its contents.");
    return res.redirect(`/admin/imports?template=${encodeURIComponent(templateKey)}`);
  }

  let analysis;
  try {
    analysis = await analyseImport({ templateKey, text });
  } catch (error) {
    if (error instanceof ImportError) {
      const detail = Array.isArray(error.details) ? ` ${error.details.join("; ")}` : "";
      req.flash("error_msg", `${error.message}${detail}`);
      return res.redirect(`/admin/imports?template=${encodeURIComponent(templateKey)}`);
    }
    throw error;
  }

  const sha256 = crypto.createHash("sha256").update(text, "utf8").digest("hex");
  const batchId = stage({ templateKey, text, sha256, filename });

  return res.render("admin/imports/preview", {
    title: `Import preview · ${analysis.template.label}`,
    ...viewModel(analysis, {
      batchId,
      filename,
      sha256,
      hasErrors: analysis.errors.length > 0,
      rowCount: analysis.rows.length,
    }),
  });
};

export const apply = async (req, res) => {
  const entry = staged.get(String(req.params.batchId || ""));
  if (!entry || entry.createdAt < Date.now() - STAGE_TTL_MS) {
    staged.delete(String(req.params.batchId || ""));
    req.flash("error_msg", "That preview expired. Upload the file again.");
    return res.redirect("/admin/imports");
  }

  const mode = String(req.body.mode || "dry_run") === "apply" ? "apply" : "dry_run";
  const dryRun = mode !== "apply";

  // Explicit confirmation is mandatory for a real write.
  if (
    !dryRun &&
    String(req.body.confirm || "").trim().toUpperCase() !== "IMPORT"
  ) {
    req.flash(
      "error_msg",
      'Type IMPORT in the confirmation box to apply, or leave the mode on "Dry run".'
    );
    return res.redirect("/admin/imports");
  }

  try {
    const result = await applyImport({
      templateKey: entry.templateKey,
      text: entry.text,
      user: req.user,
      req,
      filename: entry.filename,
      sha256: entry.sha256,
      dryRun,
    });

    const counts =
      `${result.inserted} inserted, ${result.updated} updated, ` +
      `${result.unchanged} unchanged, ${result.skipped} skipped`;
    if (dryRun) {
      req.flash(
        "success_msg",
        `Dry run complete — ${counts}. Nothing was written. Batch #${result.batchId} rolled back.`
      );
    } else {
      req.flash(
        "success_msg",
        `Import applied — ${counts}. Batch #${result.batchId}, SHA-256 ${entry.sha256.slice(0, 12)}…`
      );
      staged.delete(String(req.params.batchId));
    }
    return res.redirect("/admin/imports");
  } catch (error) {
    if (error instanceof ImportError) {
      const first = Array.isArray(error.details) ? error.details[0] : null;
      req.flash(
        "error_msg",
        `${error.message}${first ? ` First problem: row ${first.rowNumber} ${first.column} — ${first.message}` : ""}`
      );
      return res.redirect("/admin/imports");
    }
    throw error;
  }
};

export const rejects = async (req, res) => {
  const entry = staged.get(String(req.params.batchId || ""));
  if (!entry || entry.createdAt < Date.now() - STAGE_TTL_MS) {
    req.flash("error_msg", "That preview expired. Upload the file again.");
    return res.redirect("/admin/imports");
  }

  let analysis;
  try {
    analysis = await analyseImport({
      templateKey: entry.templateKey,
      text: entry.text,
    });
  } catch (error) {
    if (error instanceof ImportError) {
      req.flash("error_msg", error.message);
      return res.redirect("/admin/imports");
    }
    throw error;
  }

  const filename = `wildflour-import-rejects-${entry.templateKey}.csv`;
  return sendCsv(res, filename, rejectsCsv(analysis.errors));
};

export default { index, preview, apply, rejects };
