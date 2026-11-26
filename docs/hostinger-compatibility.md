# Hostinger Compatibility Report

**Date:** 26 November 2026
**Question:** can this project run on the existing Hostinger plan without
changing its architecture?
**Short answer:** yes **if** the plan includes Node.js Web Apps (Business Web
Hosting or a Cloud plan). A PHP-only plan cannot run it. The exact plan on the
account was **not** inspected because no Hostinger login was used; verify the
presence of the Node.js app flow in hPanel.

---

## 1. Verified Hostinger capabilities (public documentation, Nov 2026)

| Capability | Hostinger status | Fit |
|---|---|---|
| Managed Node.js apps | Business Web Hosting, Cloud Startup/Professional/Enterprise/Enterprise Plus | ✅ required |
| Node.js versions | 18, 20, 22, 24 | ✅ app runs on 18+ |
| Express framework preset | Supported (also "Other") | ✅ |
| MySQL databases | Supported; only MySQL on shared/managed plans | ✅ |
| DB host for Node apps | `127.0.0.1` (not `localhost`) | ✅ documented in guide |
| Archive upload | ZIP archive deployment supported | ✅ package is ZIP |
| Custom domain + Let's Encrypt | Supported in hPanel | ✅ |
| Long-lived process | Managed by the Node.js app runner | ✅ needed |
| SSH / terminal | Available on supported plans (varies) | ⚠️ needed for migrations if the panel offers no one-off command |
| PHP | Available but unused | — |
| Background workers/queues | Not part of this app | ✅ none |
| Cron | Not required | ✅ none |

VPS/dedicated plans also work but require manual Node/process setup (systemd or
PM2, reverse proxy, SSL). The application is unchanged either way.

---

## 2. Requirements that must hold on the actual server

| Requirement | Why | Check |
|---|---|---|
| Node.js ≥ 18 | ESM, `node:crypto`, top-level await in tooling | hPanel runtime selector |
| MySQL 8.0+ (or MariaDB 10.5+) | JSON columns, generated STORED column, reserved-word syntax, `SELECT … FOR UPDATE` | `SELECT VERSION();` |
| One persistent process | Sessions in MySQL, but the app is a server, not static files | hPanel app status |
| Writable app root for `.env` | Secrets read at boot | file permissions |
| HTTPS | Secure session cookie + HSTS | hPanel SSL |
| Outbound network at build time | `npm ci` fetches packages | build log |
| No filesystem writes at runtime | All state in MySQL | none required |

No PHP extension, Imagick, Redis, SMTP or external API is required. Google Fonts
is loaded from `fonts.googleapis.com`; if the server blocks it, the CSS falls
back to system fonts and the app still works.

---

## 3. Known limitations on managed shared/cloud hosting

1. **Process limits.** Hostinger documents NPROC/entry-process limits per plan
   (Business 120/60 up to Enterprise Plus 800/400). One Node process plus
   MySQL connections fits comfortably; a process-per-request model would not.
2. **No arbitrary daemons.** There is no queue worker; none is needed.
3. **No root.** Anything requiring system packages (image processing, native
   printer drivers) is out of scope. Receipts print through the browser.
4. **Database version.** Hostinger advertises MySQL; confirm the actual server
   version before migration 005. If it is MariaDB, 10.5+ is required for JSON
   and generated columns.
5. **Terminal access for migrations.** The migration commands are Node scripts.
   If the plan's hPanel does not expose a terminal/SSH, run them from a trusted
   machine with `DB_HOST` pointed at the Hostinger database over the network
   (only if remote MySQL access is enabled and restricted by IP), or ask
   Hostinger support to run `npm run migrate`. Do not hand-edit the schema.
6. **Timezone.** The app forces `Asia/Manila` for business dates and stores UTC;
   the server timezone does not need to be changed.
7. **Email.** No mail is sent. Password reset remains an operational task.

---

## 4. Fallback if Node.js is unavailable

| Option | Action |
|---|---|
| Current plan is PHP-only | Upgrade to Business/Cloud, or move to a Hostinger VPS |
| VPS | Install Node 20/22, MySQL 8, clone the package, use `systemd` + Nginx reverse proxy, Let's Encrypt |
| No SSH even on VPS | Use hPanel's browser terminal or a deployment pipeline (GitHub Actions) |

Do **not** rewrite the app in PHP or replace MySQL with a different engine to fit
the plan. That would discard P1–P4 and violate the framework-preservation rule.

---

## 5. Compatibility verdict

**Compatible, conditional on the plan having Node.js Web Apps and MySQL 8.0+
(or MariaDB 10.5+).** No application code change is required for Hostinger. The
only environment-specific settings are:

- `DB_HOST=127.0.0.1`
- `NODE_ENV=production`
- `PORT` from the platform
- HTTPS enforced
- a strong `SESSION_SECRET`
