import fs from "node:fs";
import app from "../index.js";
import puppeteer from "puppeteer-core";
import { sequelize, PosOrder, Payment, PosReceipt, StockMovement } from "../models/index.js";
import { createOrder, recordPayment, openShift } from "../services/posService.js";
import { makePosUser, makeMenuItem, cleanupPosFixtures } from "../tests/p4-helpers.js";

const PORT = 4317;
const CHROME = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const employeeIds = [];
const userIds = [];
const menuItemIds = [];

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
}

async function main() {
  const cashier = await makePosUser({ roleSlug: "cashier", label: "browser" });
  employeeIds.push(cashier.employee.id);
  userIds.push(cashier.user.id);
  await openShift({ user: cashier.user, openingFloat: 500 });

  const longItem = await makeMenuItem({
    price: 1280,
    name: "Wildflour Signature Sourdough Club Sandwich with Heirloom Tomato and Hand-Cut Chips",
  });
  const coffee = await makeMenuItem({ price: 180 });
  menuItemIds.push(longItem.id, coffee.id);

  const created = await createOrder({
    user: cashier.user,
    items: [
      { menuItemId: longItem.id, quantity: 1, notes: "No mayo" },
      { menuItemId: coffee.id, quantity: 2 },
    ],
    orderType: "dine_in",
    guestLabel: "Browser guest",
  });
  await recordPayment({
    user: cashier.user,
    orderId: created.id,
    method: "cash",
    amount: Number(created.total),
    tendered: Number(created.total) + 500,
  });

  const beforeOrder = await PosOrder.findByPk(created.id);
  const beforePayments = await Payment.count({ where: { orderId: created.id } });
  const beforeMovements = await StockMovement.count();
  const stored = await PosReceipt.findOne({ where: { orderId: created.id } });

  const server = app.listen(PORT);
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${PORT}`;

  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-gpu"],
  });

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.evaluateOnNewDocument(() => {
      window.__printCalls = 0;
      window.print = () => {
        window.__printCalls += 1;
        window.__printTriggered = true;
      };
    });

    await page.goto(`${base}/login`, { waitUntil: "networkidle0" });
    await page.type("#email", cashier.email);
    await page.type("#password", "Test#12345");
    await Promise.all([
      page.waitForNavigation({ waitUntil: "networkidle0" }),
      page.click("button[type=submit]"),
    ]);
    check("cashier can sign in", page.url().includes("/dashboard"), page.url());

    await page.goto(`${base}/pos/orders/${created.id}`, { waitUntil: "networkidle0" });
    const printLabel = await page.evaluate(() => {
      const node = [...document.querySelectorAll("a")].find(
        (a) => a.textContent.trim() === "Print receipt"
      );
      return node ? node.getAttribute("href") : null;
    });
    check("paid order exposes Print receipt", printLabel === `/pos/orders/${created.id}/receipt?print=1`, String(printLabel));

    await Promise.all([
      page.waitForNavigation({ waitUntil: "networkidle0" }),
      page.click("a[href$='receipt?print=1']"),
    ]);

    await page.waitForFunction(() => window.__printTriggered === true, { timeout: 5000 }).catch(() => {});
    const printState = await page.evaluate(() => ({
      calls: window.__printCalls,
      auto: document.body.getAttribute("data-auto-print"),
      hasButton: Boolean(document.querySelector("[data-print]")),
    }));
    check("print dialog requested automatically", printState.calls === 1, JSON.stringify(printState));
    check("manual print button remains as fallback", printState.hasButton);

    const receiptText = await page.evaluate(() => document.querySelector(".wf-receipt").innerText);
    check("receipt shows stored receipt number", receiptText.includes(stored.receiptNo));
    check("receipt shows items and notes", /Sourdough Club/.test(receiptText) && /No mayo/.test(receiptText));
    const money = (value) =>
      `₱${Number(value).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    check(
      "receipt shows total, tendered and change",
      receiptText.includes(money(stored.total)) &&
        receiptText.includes(money(stored.amountTendered)) &&
        receiptText.includes(money(stored.changeDue)),
      `${money(stored.total)} / ${money(stored.amountTendered)} / ${money(stored.changeDue)}`
    );
    check("receipt hides app chrome", !(await page.$(".wf-sidebar")));

    await page.emulateMediaType("print");
    const printStyles = await page.evaluate(() => {
      const actions = document.querySelector(".wf-receipt-actions");
      const paper = document.querySelector(".wf-receipt-paper");
      const receipt = document.querySelector(".wf-receipt");
      return {
        actions: getComputedStyle(actions).display,
        paper: getComputedStyle(paper).display,
        width: Math.round(receipt.getBoundingClientRect().width),
      };
    });
    check(
      "print media hides buttons and format picker",
      printStyles.actions === "none" && printStyles.paper === "none",
      JSON.stringify(printStyles)
    );

    await page.pdf({ path: "/tmp/receipt-a4.pdf", format: "A4", printBackground: true });
    check("A4 PDF generated", fs.statSync("/tmp/receipt-a4.pdf").size > 2000, `${fs.statSync("/tmp/receipt-a4.pdf").size} bytes`);

    await page.emulateMediaType(null);
    await page.goto(`${base}/pos/orders/${created.id}/receipt?paper=58`, { waitUntil: "networkidle0" });
    await page.emulateMediaType("print");
    const narrow = await page.evaluate(() => {
      const receipt = document.querySelector(".wf-receipt");
      return {
        pageClass: document.body.className,
        width: Math.round(receipt.getBoundingClientRect().width),
        font: getComputedStyle(receipt).fontFamily,
      };
    });
    check("58 mm layout applies", narrow.pageClass.includes("wf-paper-58") && narrow.width <= 220, JSON.stringify(narrow));
    const contentHeight = await page.evaluate(() =>
      Math.ceil(document.querySelector(".wf-receipt").getBoundingClientRect().height)
    );
    await page.pdf({ path: "/tmp/receipt-58.pdf", preferCSSPageSize: true, printBackground: true });
    const pdf58 = fs.readFileSync("/tmp/receipt-58.pdf");
    const pdfText = pdf58.toString("latin1");
    const mediaBox = (pdfText.match(/\/MediaBox\s*\[([^\]]+)\]/) || [])[1] || "";
    const pageCount = (pdfText.match(/\/Type\s*\/Page[^s]/g) || []).length;
    check("58 mm PDF generated", pdf58.length > 1500, `${pdf58.length} bytes`);
    const boxWidth = Number.parseFloat(mediaBox.split(/\s+/)[2]);
    const expectedWidth = (58 / 25.4) * 72;
    check(
      "58 mm page uses the CSS page size and fits one page",
      Math.abs(boxWidth - expectedWidth) < 2 && pageCount === 1,
      `mediaBox=${mediaBox} pages=${pageCount} contentHeight=${contentHeight}px`
    );

    const afterOrder = await PosOrder.findByPk(created.id);
    check(
      "printing created no payment and no stock movement",
      (await Payment.count({ where: { orderId: created.id } })) === beforePayments &&
        (await StockMovement.count()) === beforeMovements,
      ""
    );
    check(
      "printing did not change the paid order",
      afterOrder.status === beforeOrder.status && Number(afterOrder.total) === Number(beforeOrder.total)
    );
    const receiptAfter = await PosReceipt.findOne({ where: { orderId: created.id } });
    check(
      "receipt snapshot unchanged",
      Number(receiptAfter.total) === Number(stored.total) &&
        receiptAfter.updated_at.getTime() === stored.updated_at.getTime()
    );
  } finally {
    await browser.close();
    server.close();
    await cleanupPosFixtures({ employeeIds, userIds, menuItemIds });
    await sequelize.close();
  }

  const failed = results.filter((row) => !row.ok);
  console.log(`\n${results.length - failed.length}/${results.length} browser checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => {
  console.error("VERIFY_FAILED", error);
  process.exit(1);
});
