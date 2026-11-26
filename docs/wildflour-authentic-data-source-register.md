# Wildflour Resto OS — authentic data source register

**Register date:** 27 November 2026
**Scope:** Wildflour Café + Bakery only. No other Wildflour Hospitality Group brand is covered.
**Status:** research and register only. **No record listed here has been imported.** The development database was not modified by this task.

This register answers one question for every candidate record: *what exactly supports this value, how strong is that support, and may it be imported?*

---

## 1. Classification rules

| Class | Meaning | Importable today? |
|---|---|---|
| **VERIFIED_OFFICIAL** | Directly supported by a **current** official Wildflour source (live page or live product listing) | **Yes**, after owner review, through the Admin dry-run import |
| **VERIFIED_INTERNAL** | Supplied by an authorised Wildflour representative or internal business document (invoice, count sheet, recipe card, supplier contract) | **Yes**, once the document reference and verifier are filled in |
| **HISTORICAL** | Supported only by an older official document | **No** — needs re-confirmation against a current source |
| **THIRD_PARTY** | Supported by an external directory or menu aggregator | **No** — evidence only, never a source of record |
| **NEEDS_VERIFICATION** | Incomplete, conflicting or newly unavailable evidence | **No** — must stay flagged |

A record's class is a property of the **evidence**, not of how plausible the value looks. A price that "must be higher by now" is still HISTORICAL until a source says otherwise.

---

## 2. Brand separation (enforced, not optional)

The group operates several brands. They share a parent, a website and sometimes a building, but they are different businesses with different menus, prices and branches. They are never merged in this project.

| Brand | Status in this project | Evidence |
|---|---|---|
| **Wildflour Café + Bakery** (stylised "Wild Flour Restaurant" at some venues) | **IN SCOPE** | `https://wildflour.com.ph/wildflour` — flagship concept, "Manila's most popular brunch and bistro café since 2012" |
| Little Flour Café | Out of scope — appears absorbed into George and Onnie's | `https://wildflour.com.ph/little-flour` now serves George and Onnie's; Pink's Megamall page says "(Inside Little Flour Megamall)"; a Megamall venue is titled "George and Onnie's Filipino Restaurant Little Flour Café Megamall" |
| Wild Flour Italian (Antica Osteria) | Out of scope | `https://wildflour.com.ph/italian/` — Level 6, The Podium |
| Pink's Hotdogs and Burgers (+ Hotel Bar) | Out of scope | `https://wildflour.com.ph/pinks` |
| Farmacy Ice Cream | Out of scope | linked from `https://wildflour.com.ph/` |
| Wildflour Pizza (delivery-only sub-brand) | Out of scope | `https://wildflour.com.ph/pizza` |
| Pizza Sisters, Kei Maki, Wildflour Burger, Wildflour Pantry | Out of scope | homepage brand links |

**The trap this prevents:** the 2021 *Little Flour* menu PDF lists Tomato Soup at ₱320, while a third-party Wildflour listing shows ₱380. Those are different brands. Importing the Little Flour number into Wildflour would be a fabrication with a citation attached.

---

## 3. Source inventory

Access date for every source below: **27 November 2026**.

| ID | URL | What it supports | Class | Retrieval note |
|---|---|---|---|---|
| S1 | `https://wildflour.com.ph/wildflour` | 11 Café + Bakery branches: address, hours, phones; brand description | VERIFIED_OFFICIAL (page copyright 2012–2021) | Retrieved |
| S2 | `https://wildflour.com.ph/menu/` | Official menu landing page | VERIFIED_OFFICIAL, **empty** | Retrieved — renders "No Menu Available" |
| S3 | `https://wildflour.com.ph/about` | Group brand list; 15 locations | VERIFIED_OFFICIAL, undated | Retrieved via search excerpt |
| S4 | `https://wildflour.com.ph/pinks` | Pink's brand + 6 locations (out of scope) | VERIFIED_OFFICIAL | Retrieved |
| S5 | `https://wildflour.com.ph/italian/` | Antica Osteria (out of scope) | VERIFIED_OFFICIAL | Retrieved via search excerpt |
| S6 | `https://wildflour.com.ph/wp-content/uploads/2021/03/Wildflour-Menu.pdf` | Breakfast menu, ₱ prices | **HISTORICAL (2021)** | Asset returns **HTTP 404**; text available only from search-engine index |
| S7 | `https://wildflour.com.ph/wp-content/uploads/2021/04/Wildflour-Rotisserie-Menu.pdf` | Rotisserie menu, ₱ prices | **HISTORICAL (2021)** | Asset returns **HTTP 404**; indexed text only |
| S8 | `https://wildflour.com.ph/wp-content/uploads/2021/03/Little-Flour-Menu.pdf` | Little Flour Café menu | Out of scope | Asset 404; indexed text only |
| S9 | `https://wildflourtogo.com/collections/wildflour-pantry-bgc` | Retail/pantry catalogue with live prices | VERIFIED_OFFICIAL when retrieved | **Retrieved successfully earlier on 27 Nov 2026; now returns HTTP 404 on re-fetch** (both via HTTP client and via page reader) |
| S10 | `https://wildflourtogo.com/products/<handle>` | Individual product: name, price, variant, description | **VERIFIED_OFFICIAL — strongest evidence** | 7 of 8 product pages retrieved and re-confirmed |
| S11 | `https://booky.ph/biz/wildflour-cafe-bakery-salcedo-village/menu` | Full dine-in text menu with ₱ prices (Salcedo Village) | **THIRD_PARTY, undated** | Retrieved |
| S12 | `https://booky.ph/biz/wildflour-cafe-bakery-the-podium/menu`, `…-wilson/menu/` | Dine-in breakfast/salad prices (Podium, Greenhills) | **THIRD_PARTY, undated** | Retrieved via search excerpts |

### 3.1 Why current official dine-in prices cannot be verified

The official brand page publishes its menu as **image assets**. Every one of those assets returns 404 to a normal client today, including files the page itself links:

```
404 text/html  https://wildflour.com.ph/wp-content/uploads/BREAKFAST-1.png
404 text/html  https://wildflour.com.ph/wp-content/uploads/WF-BGC-Breakfast-Menu-1_Page_1.jpg
404 text/html  https://wildflour.com.ph/wp-content/uploads/WF-BGC-Lunch-Menu-1-scaled.jpg
404 text/html  https://wildflour.com.ph/wp-content/uploads/WF-BGC-Dinner-Menu-1-scaled.jpg
404 text/html  https://wildflour.com.ph/wp-content/uploads/2021/03/Wildflour-Menu.pdf
200 text/html  https://wildflour.com.ph/menu/
```

Because the file is unreachable **and** image-based (no text layer even if reachable), no current official dine-in item name or price can be extracted by this audit. This is a source-availability limitation, not a judgement that the prices are wrong.

**Consequence:** dine-in menu import requires an owner-supplied current menu (photograph, PDF, or a live ordering link for a specific branch).

---

## 4. Revalidated product register — the eight products from the previous audit

Each product page was re-fetched individually on **27 November 2026**. Price and variant are exactly as displayed; nothing is estimated.

| # | Product | Published price | Variant | Description (verbatim) | Channel | Source | Class | Result |
|---|---|---|---|---|---|---|---|---|
| 1 | Sourdough | **₱299.00** | Default Title | "Wildflour's naturally tangy sourdough loaf." | Wildflour To-Go retail | `…/products/copy-sourdough` | VERIFIED_OFFICIAL | **Re-confirmed** |
| 2 | Baguette | **₱175.00** | Default Title | "Wildflour's take on the classic crusty French bread." | To-Go retail | `…/products/copy-of-sourdough-loaf` | VERIFIED_OFFICIAL | **Re-confirmed** |
| 3 | Brioche Loaf | **₱300.00** | **Size: Half Loaf** | "Wildflour's buttery and light brioche loaf." | To-Go retail | `…/products/brioche-loaf` | VERIFIED_OFFICIAL | **Re-confirmed — price is per half loaf** |
| 4 | Nine Grain | **₱240.00** | Add-on: No Add-on | "Wildflour's nine grain loaf, rich in fiber." | To-Go retail | `…/products/copy-of-nine-grain-loaf-1` | VERIFIED_OFFICIAL | **Re-confirmed** |
| 5 | Pandesal Pack | **₱185.00** | Add-on: No Addon | "Wildflour's version of the Filipino classic, baked fresh in-house daily." | To-Go retail | `…/products/pandesal` | VERIFIED_OFFICIAL | **Re-confirmed** |
| 6 | Croissant Loaf | **₱330.00** | Default Title | (none published) | To-Go retail | `…/products/croissant-loaf-1` | VERIFIED_OFFICIAL | **Re-confirmed** |
| 7 | Latte | **₱195.00** | Default Title | "Wildflour's Latte." | To-Go retail | `…/products/latte-2` | VERIFIED_OFFICIAL | **Re-confirmed** |
| 8 | Tomato Soup | ₱350.00 (observed on the collection listing earlier the same day) | — | "FOR PRE-ORDER ONLY" | To-Go retail | `…/products/tomato-soup-1` | **NEEDS_VERIFICATION** | **Revalidation FAILED — product page now returns HTTP 404** |

### 4.1 Register findings that change the import set

1. **Seven products may be imported as VERIFIED_OFFICIAL; one may not.** Tomato Soup was ₱350 when the collection page was readable earlier in this session and is 404 now. It cannot be imported as verified and must be re-checked before use.
2. **The BGC pantry collection page itself is 404 on re-fetch.** Catalogue-level snapshots are therefore not reproducible; only individual product pages are dependable evidence. Every future price check must cite a product page.
3. **Brioche's ₱300 is for a *half loaf*.** Importing it as a whole loaf would misrepresent the product even though the number is correct. The variant must be carried into the item name or description.
4. **Prices are branch-scoped.** Every product page displays "Please Select a Branch" before the price. The page's rendered price is the default/branch-selection state, so branch-level confirmation is still needed for any branch other than the one the owner designates.
5. **Nested add-ons exist.** Nine Grain offers Truffle Cream at ₱740, Spinach Artichoke ₱660, Strawberry Jam ₱590, Honey Cheese Pimiento ₱690, Mango Jam ₱590; Pandesal Pack offers Truffle Cream ₱685, Roast Chicken Salad ₱685, Egg Salad ₱565, Tuna Salad ₱735, Honey Cheese Pimiento ₱625. These are bundles, not menu items, and must not be imported as separate products without an owner decision.
6. **Product page dates are publication dates, not price-effective dates.** Baguette 2021-04-03, Brioche Loaf 2021-03-27, Croissant Loaf 2021-02-25; the others publish no date. None of these proves when the price last changed.
7. **Official guidance on price stability:** the Pandesal and Latte pages state "Prices may be changed at any time without further notice." Any imported price is a snapshot and needs a recorded access date.

### 4.2 Additional prices observed but not individually revalidated

These appeared on the collection listing during the earlier successful retrieval. They are **not** in the import set: Vietnamese Latte ₱210, Cold Brew Coffee ₱240, Macaroni and Cheese ₱920, Beef Tapa ₱720, Bacon Steak ₱850, Green Juice ₱330, Freshly Squeezed Orange Juice ₱350, Granola ₱530, Kimchi Cucumber Salad ₱295, Baguette ₱175, Sourdough ₱299, Brioche Loaf ₱300, Nine Grain ₱240, Pandesal Pack ₱185, Croissant Loaf ₱330, Tomato Soup ₱350. Class: **NEEDS_VERIFICATION** — the page that carried them is no longer retrievable, so they cannot be re-proved on demand.

---

## 5. Historical official data — found, not approved

| Document | Items observed | Date | Class | Why not importable |
|---|---|---|---|---|
| Wildflour-Menu.pdf (breakfast) | Blue Dream ₱280, Coconut Pineapple Smoothie ₱280, Baguette with beef & herb butter ₱85, Echire Butter ₱180, Parker House Rolls ₱140, Biscuits and Jam ₱180 | 2021-03 | HISTORICAL | Asset 404; five years old; current menu prices demonstrably moved |
| Wildflour-Rotisserie-Menu.pdf | Whole organic rotisserie chicken ₱995, quarter dark/white ₱320–₱490, Chicken Mac and Slaw ₱520, Korean Chicken Meal ₱2,435, Asian Chicken Meal ₱2,480, Classic Chicken Meal ₱2,770, Garlic Fried Rice ₱190, Korean Fried Chicken Wings ₱620, Caesar Salad ₱320 | 2021-04 | HISTORICAL | Same; the wing price conflicts with current third-party evidence |

**Rule applied:** an old official document is evidence of what was published then, never of what is true now.

---

## 6. Third-party data — found, not approved

Source S11/S12 (Booky, undated). Representative items:

| Item | Section | Price | Note |
|---|---|---|---|
| Korean Fried Chicken | Lunch Appetizers | ₱680 | Conflicts with 2021 official ₱620 |
| Tomato Soup | Lunch Soups | ₱380 | Conflicts with Little Flour 2021 ₱320 (different brand) |
| Classic Caesar Salad | Lunch Salads | ₱490 | — |
| Baby Mixed Green Salad | Lunch Salads | ₱435 | — |
| Mac n' Cheese | Lunch Pasta | ₱480 | — |
| Lasagna Bolognese | Lunch Pasta | ₱650 | — |
| Roast Organic Chicken | Lunch Mains | ₱795 | — |
| California Burger | Lunch Sandwiches | ₱660 | — |
| Keylime Pie | Dinner Desserts | ₱200 | — |
| Sans Rival | Dinner Desserts | ₱330 | — |
| Espresso / Latte / Cappuccino | Coffee | ₱135 / ₱180 / ₱190 | Latte conflicts with official To-Go ₱195 |
| Prawn Salad | Lunch vs Dinner | ₱530 vs ₱590 | Internal inconsistency on one page |

**Why none of this is importable:** no publication date, no update date, no named author, no branch price policy, and at least three values contradict either an official document or the same page's other section. It is useful as a cross-check on plausibility; it is not a source of record.

---

## 7. Conflicts register

| Conflict | Values | Sources | Resolution |
|---|---|---|---|
| Korean Fried Chicken | ₱620 (2021) vs ₱680 (undated third-party) | S7 vs S11 | **Unresolved.** Needs a current official menu. |
| Latte | ₱195 (official, live) vs ₱180 (third-party) | S10 vs S11 | Official product page wins; third-party is stale. |
| Tomato Soup | ₱380 (third-party, Wildflour) vs ₱320 (Little Flour 2021) | S11 vs S8 | **Not a conflict** — different brands. Never merge. |
| Prawn Salad | ₱530 (Lunch) vs ₱590 (Dinner) | S11 (single page) | Third-party inconsistency; unusable. |
| Tomato Soup availability | ₱350 observed → product page 404 | S9 (earlier) vs S10 (now) | **NEEDS_VERIFICATION**; do not import. |

---

## 8. What may and may not be imported today

| Data | Verdict |
|---|---|
| 7 bakery/drink/pantry products (§4) with their published prices and verbatim descriptions | **Eligible** — VERIFIED_OFFICIAL, requires owner sign-off and the branch designation |
| Tomato Soup, and every other collection-only price (§4.2) | **Not eligible** — NEEDS_VERIFICATION |
| Any dine-in menu item or price | **Not eligible** — no accessible current official source |
| 2021 PDF items | **Not eligible** — HISTORICAL |
| Booky items | **Not eligible** — THIRD_PARTY |
| Ingredients, suppliers, recipes, costs, opening stock, purchases | **Not eligible** — no authorised source exists in the project (see `docs/wildflour-business-data-requirements.md`) |
| Branch records | **Partially eligible** — 11 branches are VERIFIED_OFFICIAL from S1, but the schema has no branch table (see `docs/wildflour-branch-data-assessment.md`) |

---

## 9. Source register maintenance

- Re-check every price source before an import run; store `source_accessed_on` per row.
- A product page that becomes 404 demotes its row to NEEDS_VERIFICATION — it is never "remembered".
- Add a new entry to §3 for every new source; do not cite a URL that is not in §3.
- Keep `HISTORICAL` and `THIRD_PARTY` rows in the register permanently. The fact that a value was rejected is itself auditable evidence.
