# Browser Verification Report — P4

**Date:** 26 November 2026
**Browser:** Google Chrome, headless new mode, driven over the DevTools Protocol
**Application:** `NODE_ENV=development`, `PORT=3210`, database
`wildflour_restaurant_test` (disposable)
**Viewports:** 1440×1000 desktop, 1024×1000 tablet, 390×844 mobile
**Accounts:** a cashier and a manager, both linked to active employee records and
using the existing permission matrix

## Method

A real Chrome instance loaded every page over HTTP. The harness recorded:

- JavaScript console errors, page exceptions and `Log` entries;
- failed network requests and HTTP responses ≥ 400;
- horizontal overflow (`scrollWidth > innerWidth`);
- full-page screenshots for visual review.

The flow exercised the till end to end:

1. Cashier signs in.
2. Opens dashboard, reservations, HR (`/hr` → expected 403), POS dashboard,
   new order, order history and shifts.
3. Adds the ₱1,120 fixture item, creates an order, records a cash payment with
   ₱100 over-tender, opens the printed receipt.
4. Closes the cashier shift through the reconciliation form.
5. Signs out; manager signs in, opens a new shift, creates an order, voids it,
   refunds the earlier paid order, and reopens the original receipt.
6. Repeats the POS screens at 1024 and 390 widths.

## Results

| Check | Result |
|---|---|
| Pages visited | 27 page loads across three viewports |
| JavaScript console errors | 1 — the cashier's intentional `403` on `/hr` (RBAC working) |
| Page exceptions | 0 |
| Failed network requests | 0 |
| HTTP responses ≥ 400 | 1 — the same expected `/hr` 403 |
| Broken images/assets | 0 |
| Horizontal page overflow | 0 at 1440, 1024 and 390 |
| Login / logout | Pass |
| Role-specific navigation | Pass (POS links visible to cashier, hidden for HR staff) |
| POS dashboard | Pass, live shift + today totals |
| Order creation from menu | Pass (cart, quantity, totals, submit) |
| Cash payment + change | Pass (₱1,120 paid, ₱1,220 tendered, ₱100 change) |
| Receipt | Pass (RCPT-20261126-0005, VAT and payment breakdown) |
| Shift close | Pass (expected cash prefilled, counted cash stored) |
| Manager shift open | Pass |
| Void workflow | Pass (manager only) |
| Refund workflow | Pass (receipt unchanged after refund) |
| Tablet 1024 | Pass |
| Mobile 390 | Pass |

Screens reviewed visually: POS dashboard, new order, paid order, receipt,
shift page, and the same screens at 390 px. No clipped primary actions, no
overlapping text, no unreadable money columns. Wide tables scroll inside their
own wrapper rather than widening the page.

## Defects found and fixed during this pass

1. **Order timestamps showed “—”** — POS templates read `createdAt`, but the
   Sequelize timestamp attribute is `created_at`. Corrected on the dashboard,
   order history and order detail.
2. **Long order numbers wrapped the mobile top bar into three lines** — the
   breadcrumb now truncates and the “Resto OS /” prefix is hidden below 960 px.
3. **`settings` is a reserved Handlebars render key** — the POS render data was
   renamed `posSettings` after HBS refused to resolve the layout.

## Notes

- The only console/network error is the deliberate 403 for a cashier opening the
  HR module. It is expected authorization behaviour, not a broken asset.
- Payment is recorded, never gateway-processed; the browser test confirms the
  wording and that no external payment request is made.
- Receipt printing uses the browser print dialog; the button and print
  stylesheet were verified, but no physical printer was available.
- Screenshots and the Chrome profile were temporary and have been removed from
  the deliverable to keep the package clean.
