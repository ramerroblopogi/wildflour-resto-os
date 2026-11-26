# 03 — Brand & UI/UX System

**Scope:** visual identity, design tokens, layout, components, and per-screen specifications for the Wildflour Café + Bakery management platform. It extends the scaffold's `.xian` views and CDN Tailwind; it adds no dependencies.

---

## 1. Verified public brand research

Only publicly reported facts are used. Sources are cited so the instructor can verify them.

| Fact | Detail | Source |
|---|---|---|
| Concept | Original flagship of the Wildflour Hospitality Group; French-American café-bistro with an in-house bakery | wildflour.com.ph/wildflour |
| Opened | 2012, ground floor of the Net Lima Building, 4th Ave. cor. 26th St., Bonifacio Global City, Taguig | SPOT.ph (Aug 2012); wildflour.com.ph |
| Founders | Ana Lorenzana de Ocampo (president) and Margarita Manzke (pastry chef), with chef Walter Manzke leading the kitchen at opening | live.wildflour.com.ph; SPOT.ph |
| Menu character | Brunch staples, sandwiches, roast chicken, rice bowls, pancakes, breads/pastries baked in-house daily; ingredients sourced from local organic farms | wildflour.com.ph |
| Interior (BGC) | High ceilings, floor-to-ceiling glass, wooden tables and chairs, blackboard menus, relaxed but polished "see-and-be-seen" atmosphere | GMA News Online (2012); Philippine Primer |
| Bakery identity | Croissants treated as the city benchmark; visible bakery counter; sourdough, sticky buns, bomboloni | Lifestyle Asia |
| Group footprint | Net Lima (BGC), Salcedo, Podium, Power Plant, Rada, and others | wildflour.com.ph (gift-card branch list) |

### What this means for the interface
- **Editorial, not corporate.** Warm paper surfaces, ink-dark type, thin rules, a serif display face. Think menu card and bakery paper bag, not SaaS blue.
- **Bakery counter warmth + bistro precision.** Cream/terracotta/brass accents; structured data tables so it still reads as a professional management tool.
- **High-ceiling calm.** Generous whitespace, restrained borders, no heavy drop shadows, no gradients-as-decoration.
- **Blackboard energy** for the POS and menu boards: dark espresso panels for headers and the cart total, cream content areas.

### What is explicitly avoided
- No official Wildflour logo file, trademark artwork, or photography is copied into the project. The wordmark is **typographic only**.
- No invented official menu, prices, policies, or branch details. Seeded menu data is marked `SAMPLE` in the database seeder, on screen (`Sample data` chip), and in `docs/`.
- Every page footer carries: *"Academic project — not affiliated with or endorsed by Wildflour Hospitality Group."*
- Publicly reported third-party prices (e.g. press mentions of ₱550 dishes) are **not** seeded as official prices.

---

## 2. Design tokens

### 2.1 Palette

| Token | Hex | Tailwind alias | Usage |
|---|---|---|---|
| `ink-900` | `#1B1714` | `wf-ink` | Sidebar, headings, cart panel |
| `ink-700` | `#3A322B` | `wf-ink-soft` | Body text on cream |
| `ink-500` | `#6B6157` | `wf-muted` | Secondary text, labels |
| `cream-50` | `#FBF7EF` | `wf-cream` | App background |
| `cream-100` | `#F3ECDF` | `wf-cream-deep` | Hover rows, wells |
| `paper` | `#FFFFFF` | `wf-paper` | Cards, tables, forms |
| `line` | `#E7DFD2` | `wf-line` | 1px borders, dividers |
| `terracotta` | `#B8562F` | `wf-accent` | Primary CTA, active nav, focus ring |
| `terracotta-600` | `#9C4626` | `wf-accent-deep` | Hover/pressed |
| `brass` | `#B08D57` | `wf-brass` | Editorial accents, chart lines, "confirmed" |
| `sage` | `#5F7355` | `wf-sage` | Success, in-stock, paid |
| `amber` | `#B9822B` | `wf-amber` | Warning, low stock, pending |
| `wine` | `#7A2E36` | `wf-wine` | Danger, void, cancelled, no-show |
| `slate-info` | `#4C6B7A` | `wf-info` | Informational, seated |

Contrast: `ink-900` on `cream-50` ≈ 15:1; `terracotta` on white ≈ 5.2:1 (passes AA for normal text); never use `brass` or `amber` for small text — pair with `ink-900`. Status is always conveyed by **label + icon**, never colour alone.

### 2.2 Typography

| Role | Family | Fallback | Size / weight |
|---|---|---|---|
| Display / page titles | **Fraunces** (Google Fonts) | Georgia, serif | 30/36px, 600, `-0.01em` |
| Section titles | Fraunces | Georgia, serif | 20px, 600 |
| UI body | **Inter** (Google Fonts) | system-ui, sans-serif | 14px, 400, line-height 1.5 |
| Labels / table headers | Inter | system-ui | 12px, 600, `0.04em`, uppercase |
| Numeric (prices, totals, stock) | Inter | system-ui | `font-variant-numeric: tabular-nums` |
| Code / IDs | `ui-monospace` | Consolas | 12.5px |

Rules: prices always `₱1,250.00` (two decimals, `Intl.NumberFormat('en-PH', {style:'currency', currency:'PHP'})`); time `9:30 AM`; dates `25 Nov 2026`; never rely on `toLocaleString()` defaults.

### 2.3 Shape, spacing, elevation

- Radius: cards 14px, inputs/buttons 10px, badges full, modals 18px.
- Spacing scale: 4 / 8 / 12 / 16 / 20 / 24 / 32 / 40.
- Border: `1px solid #E7DFD2` everywhere; shadows only for overlays (`0 12px 32px rgba(27,23,20,.14)`).
- Sidebar width 264px (collapsed 76px); topbar 64px; content max-width 1600px, page padding 24px (32px ≥ 1440px).
- Icons: inline SVG, 1.5px stroke, 20px; no icon font, no new package.

---

## 3. Application shell

```
┌──────────────┬────────────────────────────────────────────────────────────┐
│  WILDFLOUR   │  Breadcrumb · Search · Shift chip · Alerts · User menu     │ 64px
│  RESTO OS    ├────────────────────────────────────────────────────────────┤
│              │                                                            │
│  SERVICE     │   Page title (Fraunces)             [secondary] [primary]  │
│  Dashboard   │   subtitle / date range                                    │
│  Reservations│                                                            │
│  POS         │   Content grid: 12 columns, 20px gap                        │
│              │                                                            │
│  PEOPLE      │                                                            │
│  Employees   │                                                            │
│  Attendance  │                                                            │
│  Shifts      │                                                            │
│  Leave       │                                                            │
│              │                                                            │
│  STOCK       │                                                            │
│  Ingredients │                                                            │
│  Recipes     │                                                            │
│  Suppliers   │                                                            │
│  Receipts    │                                                            │
│  Counts      │                                                            │
│              │                                                            │
│  ADMIN       │                                                            │
│  Menu        │                                                            │
│  Users/Roles │                                                            │
│  Reports     │                                                            │
│  Settings    │                                                            │
│  Audit log   │                                                            │
└──────────────┴────────────────────────────────────────────────────────────┘
```

- **Sidebar** — espresso `ink-900`, cream text. Brand block: `WILDFLOUR` in Fraunces letter-spaced + `RESTO OS` in 10px tracked uppercase brass. Nav groups labelled 11px uppercase `ink-500`→`#A89C8E`. Active item: cream left 3px bar + `#2A231D` background. Collapse toggle persists in `sessionStorage`.
- **Nav visibility is cosmetic.** Links render only for permissions the user holds, but every route re-checks `requirePermission` on the server; hiding a link is never the control.
- **Topbar** — cream, 1px bottom rule. Breadcrumb (module → page), global search (guests, orders, employees, ingredients; `⌘/Ctrl+K`), live shift chip (`POS-1 · Maria S. · 02:14`), alert bell with low-stock count, avatar menu (profile, logout).
- **Flash** — toast top-right, 4s, `role="status"`; errors persist until dismissed.
- **Footer** — muted 12px with the academic disclaimer.

### Layout pattern for `.xian` views
No layout engine is installed, so every protected view follows:

```hbs
{{> head }}
<body class="bg-wf-cream text-wf-ink">
  <div class="wf-shell">
    {{> sidebar }}
    <div class="wf-main">
      {{> topbar }}
      <main class="wf-content">
        {{> flash }}
        <!-- page content -->
      </main>
      {{> footer }}
    </div>
  </div>
</body>
</html>
```

`head.xian` is fixed to close `</head>` properly and holds the Tailwind CDN config with the tokens above (see §8). `sidebar.xian` and `topbar.xian` read `currentPath`, `currentUser`, `navCounts` from locals.

---

## 4. Component library (server-rendered, no JS framework)

| Component | Spec |
|---|---|
| Button | `primary` terracotta/cream; `secondary` paper + line; `ghost`; `danger` wine. 40px (44px on POS touch). Left icon optional. Disabled 45% opacity. Loading swaps label for spinner + keeps width. |
| Input / select / textarea | 40px, white, 1px line, radius 10, 13px label above, helper 12px, error text wine + `aria-invalid`. Money inputs prefixed `₱`, right-aligned tabular. |
| Table | Sticky header on cream-100; 12px uppercase headers; 44px rows; right-aligned numerics; row actions in a `⋯` menu; empty state row with illustration-free text + primary action. Pagination `Showing 1–25 of 312`. |
| Badge | Pill, 11px uppercase 600, tinted background + darker text: pending (amber), confirmed (brass), seated (info), completed (sage), cancelled/no-show (wine), voided (wine outline), paid (sage), unpaid (amber), refunded (slate outline). |
| Card | Paper, radius 14, 20–24px padding, optional header with title + action link. KPI card: 12px label, 30px tabular value, delta chip, 40px sparkline. |
| Calendar | Month grid + day timeline toggle. Each reservation chip: time + guest last name + party size + status dot. Click → side drawer (not a new page) with guest, tables, notes, actions. Drag not required. |
| Drawer | Right, 420px, for reservation/POS line/order detail; overlaps content, closes on Esc, traps focus. |
| Modal | Native `<dialog>`; used for confirms (void, cancel, approve). Destructive action requires reason text. |
| Empty state | Fraunces line, one sentence, one action. |
| Tabs | Underline, 2px terracotta, used in HR employee profile (Profile / Attendance / Leave / Shifts / Account). |
| Stepper | Reservation create: Guest → Date & time → Tables → Confirm. |
| Toast / alert banner | For stock exceptions and failed deductions: amber banner at top of POS with link to details. |

---

## 5. Module screens

### 5.1 Dashboard (role-aware)
- Row 1 KPI: Today's covers (reservations), Sales today (₱, paid only), Open orders, Low-stock items.
- Row 2: Today's reservations timeline (hour rails 8 AM–10 PM, table lanes) · Sales last 7 days (inline SVG bars, no chart lib).
- Row 3: Low-stock table (ingredient, on hand, reorder level, action) · On shift now (employee, station, time-in).
- Row 4: Recent activity (audit feed, permission-filtered) · Menu items without recipes warning.
- Cashier sees POS-centric dashboard (their shift, their sales); HR sees attendance/leave cards; Inventory sees stock; Manager/Admin see all. Server computes each block only if permitted.

### 5.2 Reservations
- **Calendar** (default week/day), filters: date range, status, zone, party size, search guest.
- **List view** table: code, guest, party, date/time, tables, status, source, actions.
- **New reservation** stepper with live table availability; date first, then slot grid showing free/busy tables with capacity; conflict warning inline before submit.
- **Drawer**: guest profile + history (last visits, no-shows), reservation notes, table assignment, status transition buttons (Confirm, Seat, Complete, Cancel, No-show) — only valid transitions shown, server re-validates.
- **Link to POS**: from a `seated`/`confirmed` reservation, "Start dine-in order" creates an order with `reservationId` + `tableId` prefilled and marks the reservation `seated` in the same transaction.
- **Reports**: covers per day, no-show rate, source mix, peak hours, table utilisation.

### 5.3 POS (desktop-first, touch-friendly)
Three columns:
1. **Category rail** (88px): icon + label, active terracotta.
2. **Item grid**: responsive cards with image (or typographic placeholder), name, price from DB, `86'd` overlay when unavailable, `No recipe` thin amber strip when unmapped. Search + "Available only" toggle. Keyboard: `/` focus search, arrows navigate, Enter adds.
3. **Cart** (380px, ink-900 panel with cream text): order type switch (Dine-in / Takeaway), table/reservation chip, lines with qty steppers and modifier summary, special instructions per line, discount, subtotal / VAT / service charge / **total**, then `Charge` and `Hold`. Header shows cashier + terminal + shift timer.

- Modifier modal enforces group min/max; price deltas shown.
- Payment sheet: method, amount tendered, change due, reference number for card/e-wallet, explicit line: **"Payment recorded at counter — no card/e-wallet authorization is performed."**
- After payment: receipt preview (print stylesheet) + "New order".
- Void: manager approval when required, reason mandatory, stock restoration confirmation shown.
- Shift bar: Open shift (opening float) / Close shift (count cash, expected vs counted, variance). POS is blocked without an open shift.
- All totals recomputed server-side; the UI never sends a price.

### 5.4 Inventory
- Overview: stock value, low-stock count, expiring/waste this week, unmapped recipes.
- Ingredients table: SKU, name, category, on hand + unit, reorder level (inline edit for permitted roles), cost, status pill (`In stock` / `Low` / `Out`).
- Item drawer: stock card, movement ledger (append-only), recipe usage, supplier links, actions (Receive, Adjust, Log waste).
- **Receive stock**: supplier, invoice, line items, posts movements atomically.
- **Adjust / waste**: reason required, quantity, note; approval step for adjustments above threshold.
- **Count**: printable count sheet, enter counted qty, variance column, finalize → count correction movements.
- **Recipes**: menu item → ingredient rows with explicit quantities and units; incompatible unit types rejected; missing mappings listed first.
- **Reports**: consumption vs sales, variance, waste cost, reorder suggestions (based on configured reorder levels only).

### 5.5 HR
- Employees list: avatar initials, employee no., name, department, position, status pill; search/filter; sensitive columns hidden without `hr.sensitive.view`.
- Employee profile tabs: Profile, Attendance, Shifts, Leave, Account (linked user, role, active toggle).
- Attendance: day grid (employees × days) with present/late/absent cells; time-in/out editor; manual edits audited.
- Shifts: week roster by station; create/edit shift; clash warning for the same employee.
- Leave: request inbox with approve/reject + note; balance context; approval writes audit + attendance `on_leave` on approval.
- Cashier shift history: employee, terminal, open/close, expected vs counted, variance; link to orders rung in that shift.

### 5.6 Admin
- Users: name, email, role, linked employee, active, last login; create user (temp password shown once), reset password, deactivate. No public self-registration.
- Roles & permissions: role cards + permission matrix grouped by module; system roles locked; changes audited.
- Menu & pricing: categories reorder, items CRUD, image upload, availability toggle, tax rate, modifiers, recipe status link.
- Settings: restaurant identity, hours, tax, service charge, receipt footer, reservation rules, inventory triggers.
- Audit log: filter by user/module/date/entity; diff viewer (before/after JSON) with sensitive fields redacted.
- Reports & exports: CSV download for sales, reservations, attendance, stock movements; every export audited; date-range capped (e.g. 366 days) to protect the server.

---

## 6. Interaction & content rules

- Money, stock, and statuses are never optimistic-only: mutate → server response → re-render from returned data.
- Destructive actions: confirm modal + typed/selected reason + audit row.
- Validation errors render inline **and** as a toast summary; the form keeps user input.
- Server errors show a generic message with a request id; details go to the server log, never to the browser.
- Dates/times display in `Asia/Manila`; stored UTC.
- No `{{{ }}}` with user content anywhere. Receipt HTML is built from escaped values.
- Tables offer CSV export only where the user holds `reports.export`.

---

## 7. Accessibility & responsiveness

- WCAG 2.1 AA: visible focus (`2px terracotta`, 2px offset), 4.5:1 text contrast, 44px touch targets on POS/tablet, labelled inputs, `aria-live` for totals and toasts, `<dialog>` focus trap, Esc closes overlays.
- Status not colour-only: dot + text label + icon.
- Motion: transitions ≤ 150ms, `prefers-reduced-motion` disables them.
- Breakpoints: POS ≥ 1024px (below: "Use a larger screen for POS" notice); admin/reservations 768–1023px → sidebar collapses to icons, tables become stacked cards; < 768px read-only-friendly lists.
- Print: reservation sheet and receipt have dedicated `@media print` rules (A4 and 80mm).

---

## 8. Implementation notes for the existing scaffold

- `views/partials/head.xian` gains: `</head>`, Google Fonts preconnect + Fraunces/Inter, and a Tailwind CDN `tailwind.config` block mapping the palette (`wf-ink`, `wf-cream`, `wf-accent`, …), `fontFamily.display`, `fontFamily.sans`, `borderRadius`.
- New partials: `sidebar`, `topbar`, `flash`, `page-header`, `pagination`, `empty-state`, `badge`, `money` (helper-registered formatting), `confirm-dialog`, `pos-cart`.
- New stylesheet at `public/css/wildflour.css` for things Tailwind utilities express poorly: shell grid, print styles, tabular numerals, `dialog::backdrop`.
- No icon library, no chart library, no JS framework: inline SVG partials and small vanilla JS files in `public/js/` (`pos.js`, `calendar.js`, `forms.js`, `confirm.js`).
- Tailwind CDN requires internet. For offline grading, P1 adds a **vendored, prebuilt** stylesheet (build tooling decided then) and the CDN becomes a fallback only. Until then, the interface must still be legible if Tailwind fails to load (semantic HTML + the small custom stylesheet).
- Every page title uses `{{ title }}`; `currentUser` and `can` helpers come from `res.locals` set by auth/RBAC middleware.

---

## 9. Assets & content checklist

| Asset | Source | Rule |
|---|---|---|
| Wordmark | Typographic (`WILDFLOUR` in Fraunces, tracked) | No official logo file |
| Favicon | Simple monogram "W" in terracotta on cream | Generated SVG |
| Menu images | Uploaded via admin; seed uses neutral placeholders | No scraped brand photography |
| Sample menu items/prices | Seeder, flagged `SAMPLE` | Must not be presented as official |
| Restaurant address/phone | `settings` table, editable | Seeded with the publicly known BGC branch address, editable, labelled sample config |
| Disclaimer | Footer partial on every page | Required on all screens and in printed receipts |
