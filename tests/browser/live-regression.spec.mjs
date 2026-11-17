import { test, expect } from "@playwright/test";

/*
 * Live end-to-end regression (human, 2026-11-17: "create test case and perform 1 regression
 * through playwright till drawdown after that test the payment monitor also"). One customer,
 * through every role, against the running LAS screens (FE_PORT 3016), backend (PORT 3017) and SAP
 * DS4 over the relay. It WRITES TO SAP: a customer request and business partner, a sanction, a
 * drawdown deal and (only with LAS_LIVE_F110=1) a real F110 payment. Opt in:
 *
 *   LAS_LIVE_REGRESSION=1 npx playwright test live-regression --headed
 *
 *   LAS_LIVE_F110=1        also confirm Initiate Payment (a real F110 run); otherwise the sheet is
 *                          checked and cancelled
 *   LAS_STUB_FSDB=1        answer /api/fsdb/* with fixed prices (when .env has no FSDB_RATES_CODE)
 *   LAS_PLEDGE_WAIT_MIN=n  minutes to wait for TPI to mark the collateral Pledged (default 30):
 *                          pledging happens in TPI's own system, outside LAS
 *
 * Only what a test cannot receive or does not own is answered in the browser: the email and
 * WhatsApp codes, the PAN / GSTIN / demat checks (and their backend re-check), and, if asked, FSDB
 * prices. Every SAP read and write is real.
 *
 *   TC-01 Maker onboards an Organization (contact, GSTIN → PAN, CIN, demat, address, bank, PAN doc)
 *   TC-02 Checker approves the request: SAP creates the business partner
 *   TC-03 Maker raises the application (HDFC Bank × 100) and initiates TPI pledging
 *   TC-04 TPI pledges it; the checker sees it under Pending and approves: SAP sanction (facility)
 *   TC-05 Maker raises a Term Loan drawdown (₹50,000, Bullet, 10% fixed, one year)
 *   TC-06 Checker approves the drawdown: SAP creates the TRM deal and posts its flows (TBB1)
 *   TC-07 Payment Monitor: the deal's disbursement line is under To be posted with its TBB1 line;
 *         Initiate Payment shows the sheet; with LAS_LIVE_F110=1 F110 pays it and it moves to Posted
 */
test.skip(process.env.LAS_LIVE_REGRESSION !== "1", "Set LAS_LIVE_REGRESSION=1 to run the live SAP regression (it writes to SAP).");
test.use({ baseURL: "http://127.0.0.1:3016", trace: "retain-on-failure", screenshot: "only-on-failure" });
test.describe.configure({ mode: "serial" });

const API = "http://127.0.0.1:3017";
const PASSWORD = process.env.LAS_DEMO_PASSWORD || "LasDemo!2026";
const DEMAT = { dematId: "IN30123464259713", dpId: "IN301234", boId: "IN30123464259713" };
const PRICES = { INE040A01034: ["HDFCBANK", "HDFC BANK LTD", 1950], INE002A01018: ["RELIANCE", "RELIANCE INDUSTRIES LTD", 1480] };
const PDF = Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF");

/* A unique Organization: its PAN (4th letter C) inside a GSTIN with a correct check digit. */
function newCustomer() {
  const ts = Date.now().toString().slice(-6);
  const letters = (n) => Array.from({ length: n }, () => "ABCDEFGHIJKLMNOPQRSTUVWXYZ"[Math.floor(Math.random() * 26)]).join("");
  const pan = `${letters(3)}CP${1000 + Math.floor(Math.random() * 9000)}${letters(1)}`;
  const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const head = `27${pan}1Z`;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = chars.indexOf(head[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(p / 36) + (p % 36);
  }
  return {
    ts,
    pan,
    gstin: head + chars[(36 - (sum % 36)) % 36],
    cin: `U65999MH2015PTC${ts}`,
    email: `las.regression.${ts}@example.com`,
    phone: `97${ts}22`,
    name: `Playwright Regression ${ts} Pvt Ltd`,
  };
}

const run = { customer: newCustomer() };
let page;

async function signIn(role) {
  const r = await page.request.post(`${API}/api/login`, { headers: { Origin: "http://127.0.0.1:3016" }, data: { username: role, password: PASSWORD } });
  expect(r.ok(), `${role} sign-in`).toBeTruthy();
  const { token } = await r.json();
  if (!page.url().startsWith("http://127.0.0.1:3016")) await page.goto("/");
  await page.evaluate((t) => sessionStorage.setItem("las-session-token", t), token);
}
async function open(role, hash) {
  await signIn(role);
  await page.goto(`/#${hash}`);
  await page.reload();
  await expect(page.locator("main")).toBeVisible({ timeout: 150000 });
}
const pick = async (field, value) => {
  await page.locator(`[data-field="${field}"] [role=combobox]`).click();
  await page.locator(`[role=option][data-value="${value}"]`).click();
};
/* The toast a step ends on, success or not. */
async function toast(pattern, timeout = 240000) {
  const t = page.locator("[role=status], [role=alert]").filter({ hasText: pattern }).first();
  await expect(t).toBeVisible({ timeout });
  return t.innerText();
}
/* "Approved, with a problem" (the customer e-mail, when SMTP is not set up) is reported, not failed. */
async function dismissMailProblem(info) {
  const d = page.getByRole("dialog").filter({ hasText: /with a problem/ });
  if (await d.count()) {
    info.annotations.push({ type: "warning", description: (await d.innerText()).replace(/\s+/g, " ") });
    await d.getByRole("button", { name: "OK" }).click();
  }
}

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1920, height: 900 } });
  const verified = new Set();
  await page.route(`${API}/api/vendor-request/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    const m = path.match(/\/(email|phone)-verification\/(send|verify-otp|status)$/);
    if (m) {
      const [, kind, action] = m;
      if (action === "send")
        return route.fulfill({ json: { success: true, verification_id: `pw-${kind}`, resend_available_at: new Date(Date.now() + 60000).toISOString() } });
      if (action === "verify-otp") {
        verified.add(kind);
        return route.fulfill({ json: { success: true, status: "verified" } });
      }
      return route.fulfill({ json: { success: true, status: verified.has(kind) ? "verified" : "pending", email: run.customer.email } });
    }
    if (path.endsWith("/vendor-request/checks")) return route.fulfill({ json: { ok: true } });
    return route.fallback();
  });
  await page.route(`${API}/api/verification`, (route) => route.fulfill({ json: { verified: true, message: "Verified (Playwright stub).", fill: {} } }));
  if (process.env.LAS_STUB_FSDB === "1")
    await page.route(`${API}/api/fsdb/**`, (route) => {
      const u = new URL(route.request().url());
      const isins = u.searchParams.getAll("isin").map((s) => s.toUpperCase());
      const day = u.searchParams.get("date") || new Date().toISOString().slice(0, 10);
      const rate = (i) => ({ isin: i, symbol: PRICES[i][0], name: PRICES[i][1], price: PRICES[i][2], source: "FSDB (Playwright stub)", time: `${day}T09:30:00Z`, timeIst: `${day} 15:00:00`, valuationDate: day });
      const known = isins.filter((i) => PRICES[i]);
      if (u.pathname.endsWith("/tickers")) return route.fulfill({ json: { tickers: known.map((i) => ({ isin: i, symbol: PRICES[i][0], exchange: "NSE" })) } });
      if (u.pathname.endsWith("/rate")) return PRICES[isins[0]] ? route.fulfill({ json: rate(isins[0]) }) : route.fulfill({ status: 404, json: { error: "No price" } });
      return route.fulfill({ json: { rates: known.map(rate), unavailable: isins.filter((i) => !PRICES[i]).map((i) => ({ isin: i, error: `Valuation unavailable for ${i}` })) } });
    });
});
test.afterAll(async () => {
  console.log("Live regression records:", JSON.stringify(run, null, 2));
  await page?.close();
});

test("TC-01 maker onboards an Organization customer", async () => {
  test.setTimeout(240000);
  const c = run.customer;
  await open("maker", "customers");
  await page.getByRole("button", { name: "Add New Customer" }).click();
  const d = page.getByRole("dialog", { name: "Request customer account", exact: true });
  await page.locator("#vendorEmail").fill(c.email);
  await page.getByRole("button", { name: "Send a verification code to this email address", exact: true }).click();
  await page.getByRole("textbox", { name: "6-digit verification code", exact: true }).fill("123456");
  await d.getByRole("button", { name: "Confirm code", exact: true }).click();
  await page.locator("#vendorPhone").fill(c.phone);
  await page.getByRole("button", { name: "Send a verification code to this number on WhatsApp", exact: true }).click();
  await page.getByRole("textbox", { name: "6-digit WhatsApp code", exact: true }).fill("123456");
  await d.getByRole("button", { name: "Confirm code", exact: true }).click();
  await expect(page.locator("#vendorPhone")).toHaveAttribute("readonly", "");
  await pick("vendorType", "Organization");
  await page.locator("#gstin").fill(c.gstin);
  await page.getByRole("button", { name: "Verify GSTIN", exact: true }).click();
  await expect(page.locator("#pan"), "The PAN is read from the GSTIN").toHaveValue(c.pan);
  await page.locator("#vendorLegalName").fill(c.name);
  await page.locator("#yearEstablished").fill("2015");
  await page.locator("#registrationNumber").fill(c.cin);
  await page.locator("#cin").fill(c.cin);
  // TPI refuses pledging without a demat number, so the customer needs one (finding F-03).
  for (const [id, v] of Object.entries(DEMAT)) await page.locator(`#${id}`).fill(v);
  await pick("depository", "NSDL");
  await d.getByRole("button", { name: "Continue", exact: true }).click();
  await page.locator("#registeredAddress1").fill("Unit 7, Playwright Business Park, Andheri East");
  await page.locator("#registeredPostalCode").fill("400093");
  await page.waitForTimeout(1500);
  if (!(await page.locator("#registeredCity").inputValue())) await page.locator("#registeredCity").fill("Mumbai");
  if (/Select/.test(await page.locator('[data-field="registeredState"] [role=combobox]').innerText())) await pick("registeredState", "Maharashtra");
  await d.getByRole("button", { name: "Continue", exact: true }).click();
  const account = `50100${c.ts}001`;
  for (const [id, v] of Object.entries({ accountHolderName: c.name, bankName: "HDFC Bank", ifsc: "HDFC0000060", accountNumber: account, confirmAccountNumber: account, branchName: "Andheri East" }))
    await page.locator(`#${id}`).fill(v);
  await page.locator('[data-type="D01"] input[type=file]').setInputFiles({ name: "regression-pan.pdf", mimeType: "application/pdf", buffer: PDF });
  await d.getByRole("button", { name: "Review request", exact: true }).click();
  await expect(d).toContainText("Confirm declarations");
  await expect(d).toContainText(c.gstin);
  await d.getByRole("checkbox", { name: "The provided information is accurate.", exact: true }).check();
  await d.getByRole("checkbox", { name: /I agree to the customer onboarding terms and policies/ }).click();
  const terms = page.getByRole("dialog", { name: "Terms and policies", exact: true });
  await terms.locator(".vr-terms").evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    el.dispatchEvent(new Event("scroll"));
  });
  await terms.getByRole("button", { name: "Yes, I agree", exact: true }).click();
  await d.getByRole("button", { name: "Send request", exact: true }).click();
  await expect(d).toContainText("Request sent", { timeout: 90000 });
  run.requestNo = (await d.innerText()).match(/Customer RAQ No\.\s+(\d+)/)?.[1];
  expect(run.requestNo, "SAP numbers the customer request").toBeTruthy();
  await expect(d).toContainText(/document change was saved in SAP/, { timeout: 60000 });
  await d.getByRole("button", { name: "Back to customers", exact: true }).click();
});

test("TC-02 checker approves the customer: SAP creates the business partner", async () => {
  test.setTimeout(240000);
  await open("checker", "customers");
  await page.getByRole("button", { name: `Open request ${run.requestNo}` }).click({ timeout: 60000 });
  const d = page.getByRole("dialog").first();
  await expect(d).toContainText(run.customer.pan);
  await expect(d).toContainText(DEMAT.dematId);
  await d.getByRole("button", { name: "Approve", exact: true }).click();
  run.bp = (await toast(/Successfully created — Customer Id \d+/)).match(/Customer Id (\d+)/)[1];
});

test("TC-03 maker raises the application and initiates TPI pledging", async () => {
  test.setTimeout(240000);
  await open("maker", "proposals");
  await page.getByRole("button", { name: "New Application" }).click({ timeout: 60000 });
  const d = page.getByRole("dialog").first();
  await d.locator('[data-field="partner"] [role=combobox]').click();
  await page.locator("[role=listbox] input, input[type=search]").first().fill(run.bp).catch(() => {});
  await page.locator("[role=option]", { hasText: run.bp }).first().click();
  await expect(d.locator('[data-field="customerType"] input')).toHaveValue("Organization");
  const row = d.locator("tbody tr").first();
  await row.locator("[role=combobox]").nth(1).click();
  await page.getByRole("option", { name: "HDFC BANK LTD" }).click();
  const qty = row.locator("input:not([type=checkbox])").first();
  await qty.fill("100");
  await qty.press("Tab");
  await expect(d.locator('[data-field="maxLoanAmount"] input'), "Max loan = 100 × FSDB price × LTV").not.toHaveValue("", { timeout: 30000 });
  await d.locator('[data-field="requested"] input').fill("90000");
  await d.locator('[data-field="penalCharges"] input').fill("2");
  await d.getByRole("button", { name: "Save and Initiate Pledging" }).click();
  await page.getByRole("button", { name: "Confirm and Initiate Pledging" }).click();
  const preview = page.getByRole("dialog").filter({ hasText: /^Application \d+/ }).first();
  await expect(preview).toContainText(/Initiated|Awaiting pledging/, { timeout: 120000 });
  run.application = (await preview.innerText()).match(/Application (\d+)/)[1];
  await page.keyboard.press("Escape");
});

test("TC-04 TPI pledges; the checker approves the sanction", async () => {
  const waitMin = Number(process.env.LAS_PLEDGE_WAIT_MIN || 30);
  test.setTimeout((waitMin + 6) * 60000);
  // Pledging is TPI's: wait for its record to read 02 Pledged (someone pledges it in TPI meanwhile).
  await expect
    .poll(
      async () => {
        await signIn("checker");
        const token = await page.evaluate(() => sessionStorage.getItem("las-session-token"));
        const r = await page.request.get(`${API}/api/svc/tpi-pledging?fresh=1`, { headers: { Authorization: `Bearer ${token}`, Origin: "http://127.0.0.1:3016" } });
        const rec = (await r.json()).list?.records?.find((x) => String(x.sanctionNo).replace(/^0+/, "") === run.application);
        return rec?.lines?.every((l) => l.status === "02") ? "pledged" : rec ? "initiated" : "missing";
      },
      { message: `Pledge application ${run.application} in TPI`, timeout: waitMin * 60000, intervals: [30000] },
    )
    .toBe("pledged");
  await open("checker", "proposals");
  await page.locator("main").getByRole("button", { name: /^Pending/ }).first().click();
  await page.locator("main").getByText(run.application, { exact: true }).first().click({ timeout: 60000 });
  const d = page.getByRole("dialog").first();
  await expect(d).toContainText("Pledged in TPI");
  await d.getByRole("button", { name: "Approve", exact: true }).click();
  run.sanction = (await toast(/Successfully approved — Sanction No\. \d+/)).match(/Sanction No\. (\d+)/)[1];
  await dismissMailProblem(test.info());
});

test("TC-05 maker raises a Term Loan drawdown", async () => {
  test.setTimeout(240000);
  await open("maker", "loans");
  await page.locator("main tr", { hasText: run.sanction }).getByRole("button", { name: "Drawdown" }).click({ timeout: 90000 });
  const d = page.getByRole("dialog").first();
  await expect(d).toContainText(run.bp);
  const field = (label) => d.locator("label, .field").filter({ has: page.getByText(label, { exact: true }) }).first();
  await field("Product Type *").locator("[role=combobox]").click();
  await page.getByRole("option", { name: "Term Loan", exact: true }).click();
  await field("Drawdown Amount *").locator("input").fill("50000");
  const end = new Date();
  end.setFullYear(end.getFullYear() + 1);
  await field("End Date *").locator("input").fill(end.toISOString().slice(0, 10));
  await field("Interest Rate (%) *").locator("input").fill("10");
  await field("Principal Repayment Type *").locator("[role=combobox]").click();
  await page.getByRole("option", { name: "Bullet", exact: true }).click();
  await d.getByRole("button", { name: "Create Drawdown" }).click();
  run.drawdownRequest = (await toast(/Successfully created — Drawdown Request No\. \d+/)).match(/No\. (\d+)/)[1];
});

test("TC-06 checker approves the drawdown: SAP deal and TBB1 flows", async () => {
  test.setTimeout(360000);
  await open("checker", "loans");
  await page.getByRole("button", { name: /^Approval queue/i }).click({ timeout: 90000 });
  await page.locator("main").getByText(run.drawdownRequest, { exact: true }).first().click({ timeout: 60000 });
  const d = page.getByRole("dialog").first();
  await expect(d).toContainText("50,000");
  const posted = page.waitForResponse((r) => /TreasuryFlow\/.*PostFlow/i.test(decodeURIComponent(r.url())), { timeout: 300000 });
  await d.getByRole("button", { name: "Approve", exact: true }).click();
  expect((await posted).ok(), "SAP posts the deal's flows (TBB1)").toBeTruthy();
  run.deal = (await toast(/Successfully approved — Drawdown No\. \d+/, 300000)).match(/Drawdown No\. (\d+)/)[1];
  await dismissMailProblem(test.info());
});

test("TC-07 Payment Monitor: To be posted, Initiate Payment (F110), Posted", async () => {
  const f110 = process.env.LAS_LIVE_F110 === "1";
  test.setTimeout(360000);
  await open("checker", "paymentmonitor");
  const line = page.locator("main tr", { hasText: run.deal });
  await expect(line, "The new deal's disbursement waits under To be posted").toBeVisible({ timeout: 90000 });
  await expect(line).toContainText("50,000.00");
  await expect(line).toContainText(`Customer ${run.bp}`);
  run.tbb1 = (await line.innerText()).match(/\d{9,10} \/ \d{4} \/ \d+/)?.[0];
  expect(run.tbb1, "The TBB1 document line F110 will pay").toBeTruthy();
  await line.locator("input[type=checkbox]").check();
  await expect(page.locator(".pm-post-bar")).toContainText("1 transaction selected");
  await page.getByRole("button", { name: "Initiate Payment" }).click();
  const sheet = page.getByRole("dialog", { name: /Initiate Payment/ });
  await expect(sheet).toContainText(run.deal);
  await expect(sheet).toContainText(run.tbb1);
  await expect(sheet).toContainText(`Customer ${run.bp}`);
  if (!f110) {
    await sheet.getByRole("button", { name: "Cancel" }).click();
    test.info().annotations.push({ type: "info", description: "F110 not run: set LAS_LIVE_F110=1 for a real payment." });
    return;
  }
  await sheet.getByRole("button", { name: "Initiate Payment", exact: true }).click();
  await toast(/Payment request accepted/);
  await page.getByText(/^Posted \(\d+\)$/).click();
  const paid = page.locator("main tr", { hasText: run.deal });
  await expect(paid, "F110 paid the line: it shows under Posted").toBeVisible({ timeout: 120000 });
  run.f110 = (await paid.innerText()).match(/\b20\d{8} \/ \d{4}\b/)?.[0];
  expect(run.f110, "The F110 payment document").toBeTruthy();
});
