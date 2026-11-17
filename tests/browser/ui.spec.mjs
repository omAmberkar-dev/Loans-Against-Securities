import { test, expect } from "@playwright/test";
import { seed } from "./workspace-data.mjs";
import { snapshot } from "../../server/services/index.mjs";
import { readSanctions } from "../helpers/sample-sanctions.mjs";
import { seed as emptyWorkspace } from "../../server/workspace/seed.mjs";
import { NAV } from "../../src/layout/navigation.js";
import { auditSurface } from "./layoutAudit.mjs";

const dialogHtml = html => html
  .replace(/\/src\/local-api\/install\.js(?:\?[^"']*)?/, "/tests/browser/fixtures/dialogs.jsx")
  .replace(/<script\b[^>]*src=["']\/src\/main\.jsx(?:\?[^"']*)?["'][^>]*><\/script>/, "");

// All API traffic is intercepted. These checks never change SAP or contact customers.
async function workspace(page, { role = "admin", theme = "light", empty = false } = {}) {
  const state = empty ? emptyWorkspace() : seed();
  const data = snapshot(state);
  const errors = [];
  page.on("pageerror", (error) => { errors.push(error.message); console.log("BROWSER ERROR:", error.message); });
  page.on("console", (message) => { if (message.type() === "error") console.log("BROWSER CONSOLE:", message.text()); });
  await page.addInitScript((theme) => localStorage.setItem("las-theme", theme), theme);
  await page.route("**/src/local-api/install.js", (route) => route.fulfill({ contentType: "text/javascript", body: "/* Browser test: intercepted API only. */" }));
  await page.route("**/api/**", async (route) => {
    if (!new URL(route.request().url()).pathname.startsWith("/api/")) return route.fallback();
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, "");
    let result = { records: [] };
    if (path === "/me") result = { user: { username: role, role } };
    else if (path === "/state") result = data;
    else if (path === "/sap-config") result = { mode: "server", relayUrl: "", transport: {}, services: {} };
    else if (path === "/sap/connection") result = { reachable: true };
    else if (path === "/sanctions") result = readSanctions(state);
    else if (path === "/table-layouts") result = { tables: {} };
    else if (path === "/sap/company-codes") result = { records: [{ code: "1000", name: "NIIF Infrastructure Finance Limited" }] };
    else if (path === "/sap/business-partners") result = { records: [{ partner: "1000000001", name: "Example Infrastructure Holdings Private Limited", category: "2" }] };
    else if (path.includes("product-types")) result = { records: [{ code: "23A", name: "Loan Txn: LAS", category: "550" }, { code: "23B", name: "Collateral: Mutual Funds", category: "20" }, { code: "23C", name: "Collateral: Equity", category: "10" }] };
    else if (path === "/sap/sanction-collateral-types") result = { records: [{ code: "23C", name: "Collateral: Equity", category: "10" }, { code: "23B", name: "Collateral: Mutual Funds", category: "20" }] };
    else if (path === "/sap/collateral-master") result = { records: [{ id: "Bond/200300", entitySet: "Bond", securityClass: "200300", productType: "23C", longName: "Example Infrastructure Holdings Private Limited", shortName: "Example Infra", isin: "INE002A07018", ltvPercent: 50, lendable: true }] };
    else if (path === "/fsdb/tickers") result = { tickers: [] };
    else if (path === "/sap/fee-flow-types") result = { records: [{ code: "1901", name: "Loan: Processing Fees" }] };
    else if (path === "/collateral-monitoring/live") result = { loans: [], errors: [], date: "2026-11-16" };
    else if (path === "/collateral-monitoring") result = { events: [], runs: [] };
    else if (path === "/limit-monitoring/eod") result = { alerts: [], runs: [] };
    else if (path === "/limit-monitoring/report-run") return route.fulfill({ json: { ok: true, alerts: [] } });
    else if (path.includes("customer-requests")) result = { records: [], requests: [] };
    else if (path.includes("portal-applications")) result = { records: [], applications: [] };
    // An unexpected write is a test failure, never forwarded to a real backend.
    if (route.request().method() === "POST") {
      errors.push(`Unexpected write: ${path}`);
      return route.fulfill({ status: 409, json: { error: "Writes are disabled in visual tests." } });
    }
    await route.fulfill({ json: result });
  });
  await page.goto("/#overview");
  await expect(page.locator(".content")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return errors;
}

const pages = ["overview", "lifecycle", "customers", "collateralmaster", "proposals", "pledging", "loans", "collections", "allocations", "invoicing", "prepayment", "prepaymentapproval", "masterdata", "limits", "accounting", "reports", "settings"];

async function capture(page, info, name, fullPage = false) {
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage });
  await info.attach(name, { path, contentType: "image/png" });
}

test("customer action keeps autofocus without showing an untouched validation error", async ({ page }) => {
  await page.route("**/dialog-fixture", async route => {
    const response = await route.fetch({ url: "http://127.0.0.1:3026/" });
    const body = (await response.text())
      .replace(/\/src\/local-api\/install\.js(?:\?[^"']*)?/, "/tests/browser/fixtures/dialogs.jsx")
      .replace(/<script\b[^>]*src=["']\/src\/main\.jsx(?:\?[^"']*)?["'][^>]*><\/script>/, "");
    await route.fulfill({ response, body });
  });
  await page.goto("/dialog-fixture");
  const opener = page.getByRole("button", { name: "Open customer action", exact: true });
  await opener.click();
  await expect(page.locator(".cq-modal textarea")).toBeFocused();
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(opener).toBeFocused();
});

for (const [width, height] of [[390, 844], [768, 1024], [1366, 768], [1920, 1080]]) {
  for (const theme of ["light", "dark"]) {
    test(`${width}px ${theme}: every page stays within the viewport`, async ({ page }, info) => {
      await page.setViewportSize({ width, height });
      const errors = await workspace(page, { theme });
      const findings = [];
      for (const route of pages) {
        await page.goto(`/#${route}`);
        await expect(page.locator(".sidebar nav button.active")).toContainText(NAV.find(([id]) => id === route)[1]);
        await expect(page.locator(".content")).toBeVisible();
        await expect(page.locator(".page-heading h1")).toBeVisible();
        if (route === "overview") {
          await expect(page.locator(".composition .donut b")).not.toBeEmpty();
          for (const value of await page.locator(".composition p b").allTextContents()) expect(value.trim()).not.toBe("");
        }
        await page.locator(".page-heading h1").evaluate((el) => el.getBoundingClientRect());
        const layout = await page.evaluate(() => ({
          overflow: document.documentElement.scrollWidth - innerWidth,
          heading: parseFloat(getComputedStyle(document.querySelector("h1")).fontSize),
          error: document.querySelector(".page-error")?.textContent,
          clippedControls: [...document.querySelectorAll(".table-tools button, .table-tools select, .cq-toolbar button, .table-footer button")].filter((el) => {
            const r = el.getBoundingClientRect();
            const box = el.closest(".table-tools, .cq-toolbar, .table-footer").getBoundingClientRect();
            return r.width && (r.right > Math.min(innerWidth, box.right) + 2 || r.left < box.left - 2);
          }).map((el) => el.textContent || el.getAttribute("aria-label")),
          offenders: [...document.querySelectorAll(".content *")].filter((el) => {
            const r = el.getBoundingClientRect();
            return r.width && r.right > innerWidth + 2 && !el.closest(".table-wrap, .table-scroll, .sidebar, [hidden]");
          }).slice(0, 8).map((el) => `${el.tagName}.${el.className}`),
        }));
        if (layout.overflow > 2 || layout.heading !== (width <= 600 ? 21 : 23) || layout.error || layout.clippedControls.length) findings.push({ route, ...layout });
        const fonts = await page.evaluate(auditSurface);
        if (fonts.fontIssues.length) findings.push({ route, fontIssues: fonts.fontIssues });
        if (["overview", "lifecycle", "reports", "settings"].includes(route)) await capture(page, info, route, true);
      }
      expect(findings, JSON.stringify(findings, null, 2)).toEqual([]);
      expect(errors).toEqual([]);
    });
  }
}

test("sanction form: validation, tabs, footer and keyboard remain usable", async ({ page }) => {
  const errors = await workspace(page, { role: "maker" });
  await page.goto("/#proposals");
  await page.getByRole("button", { name: /New application/i }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Save and Initiate Pledging", exact: true }).click();
  await expect(dialog.locator("[role=alert]").first()).toBeVisible();
  await page.getByRole("tab", { name: "Fees & Charges" }).click();
  await expect(page.getByRole("tabpanel", { name: "Fees & Charges" })).toBeVisible();
  await page.getByRole("tab", { name: "Basic Details" }).click();
  await page.getByRole("combobox", { name: /Company Code/i }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("empty workspace and mobile navigation stay usable", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = await workspace(page, { empty: true });
  await page.getByRole("button", { name: "Toggle navigation" }).click();
  await expect(page.locator(".sidebar")).toHaveClass(/open/);
  await page.locator(".sidebar").getByRole("button", { name: /Applications & sanctions/ }).click();
  await expect(page.locator(".sidebar")).not.toHaveClass(/open/);
  await expect(page.locator(".page-heading h1")).toContainText("Applications");
  expect(errors).toEqual([]);
});

for (const width of [390, 768, 1366]) {
  for (const theme of ["light", "dark"]) {
    test(`${width}px ${theme}: application and customer dialogs fit with accessible actions`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 768 });
      const errors = await workspace(page, { role: "maker", theme });
      await page.goto("/#proposals");
      await page.getByRole("button", { name: /New application/i }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await capture(page, info, "application-form");
      const bounds = await dialog.boundingBox();
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(768);
      await expect(dialog.getByRole("button", { name: "Save and Initiate Pledging", exact: true })).toBeInViewport();
      await dialog.getByRole("button", { name: "Close dialog" }).click();
      await page.goto("/#customers");
      await page.getByRole("button", { name: /New customer|\+ Customer/i }).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await capture(page, info, "customer-form");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
      expect(errors).toEqual([]);
    });
  }
}

test("table search, sorting, empty state and CSV retain the displayed data", async ({ page }) => {
  const errors = await workspace(page);
  const search = page.getByRole("textbox", { name: /^Search applications$/i });
  const table = page.locator(".data-table").filter({ has: search });
  await search.fill("Anil Gupta");
  await expect(table.locator(".table-count")).toHaveText("2 Records", { ignoreCase: true });
  await expect(table.locator("tbody")).toContainText("P2026-001");
  await expect(table.locator("tbody")).not.toContainText("Meera Shah");
  const customer = table.getByRole("columnheader", { name: /^Customer$/i });
  await customer.getByRole("button").click();
  await expect(customer).toHaveAttribute("aria-sort", "ascending");
  const download = page.waitForEvent("download");
  await table.getByRole("button", { name: /^Export applications$/i }).click();
  const exported = await download;
  expect(exported.suggestedFilename()).toMatch(/applications.*\.csv/i);
  const chunks = [];
  for await (const chunk of await exported.createReadStream()) chunks.push(chunk);
  const csv = Buffer.concat(chunks).toString("utf8");
  expect(csv).toContain("Anil Gupta");
  expect(csv).not.toContain("Meera Shah");
  await search.fill("does-not-exist-12345");
  await expect(table.locator(".table-count")).toContainText("0");
  await expect(table).toContainText("No applications found");
  await search.fill("");
  await expect(table.locator(".table-count")).toContainText("6");
  expect(errors).toEqual([]);
});

for (const width of [390, 1366, 1920]) {
  for (const theme of ["light", "dark"]) {
    test(`${width}px ${theme}: table links, badges, actions and inputs use the shared type scale`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((theme) => document.documentElement.dataset.theme = theme, theme);
      await page.route("**/dialog-fixture*", async (route) => {
        const response = await route.fetch({ url: "http://127.0.0.1:3026/" });
        const html = await response.text();
        await route.fulfill({ response, body: dialogHtml(html) });
      });
      await page.goto("/dialog-fixture?grid=1");
      await expect(page.getByRole("dialog")).toBeVisible();
      const audit = await page.evaluate(auditSurface);
      expect(audit.textNodes).toBeGreaterThan(15);
      expect(audit.fontIssues).toEqual([]);
      expect(audit.dialog.overflow).toBeLessThanOrEqual(2);
      if (width >= 1180) {
        expect(audit.dialog.width).toBeGreaterThanOrEqual(1100);
        expect(audit.scrolls).toEqual([]);
      }
      await capture(page, info, "table-typography");
    });
  }
}

for (const width of [390, 1366]) {
  test(`${width}px: focus stays in visible sections and the innermost modal`, async ({ page }) => {
    await page.setViewportSize({ width, height: 768 });
    await page.route("**/dialog-fixture", async (route) => {
      const response = await route.fetch({ url: "http://127.0.0.1:3026/" });
      const html = await response.text();
      await route.fulfill({ response, body: dialogHtml(html) });
    });
    await page.goto("/dialog-fixture");
    await page.getByRole("button", { name: "Open review", exact: true }).click();
    const parent = page.getByRole("dialog", { name: "Review a long application with supporting details", exact: true });
    await expect(parent).toBeVisible();
    await page.getByRole("button", { name: "Cancel review", exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(parent.getByRole("button", { name: "Close dialog" })).toBeFocused();
    await page.getByRole("button", { name: "Switch section" }).click();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("textbox", { name: "Private notes" })).toBeFocused();
    await page.getByRole("button", { name: "Open confirmation", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Confirm review", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Open confirmation", exact: true })).toBeFocused();
    expect(await page.evaluate(() => document.body.style.overflow)).toBe("hidden");
    await page.getByRole("combobox", { name: "Security", exact: true }).click();
    const box = await page.locator(".combo-panel").boundingBox();
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(768);
    await page.keyboard.type("Security 12");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("combobox", { name: "Security", exact: true })).toContainText("Security 12");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Open review", exact: true })).toBeFocused();
    expect(await page.evaluate(() => document.body.style.overflow)).toBe("");
  });
}
