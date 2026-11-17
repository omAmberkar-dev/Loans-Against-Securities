import { test, expect } from "@playwright/test";
import { readdir } from "node:fs/promises";
import { compact } from "../../src/utils/format.js";
import { NAV } from "../../src/layout/navigation.js";
import { auditSurface } from "./layoutAudit.mjs";
import { readability } from "./readability.mjs";

// Opt in explicitly. Only reads, local sign-in and the read-only valuation calculation
// may reach a service. Job execution, messages and business mutations are blocked.
// Screenshots and counts stay in the ignored, local test-results directory.
test.skip(process.env.LAS_LIVE_SAP_UI !== "1", "Set LAS_LIVE_SAP_UI=1 to inspect live SAP data read-only.");
test.use({ baseURL: "http://127.0.0.1:3016", trace: "off", screenshot: "off" });

test("live SAP: populated pages, record previews and responsive layouts", async ({ page, request }, info) => {
  test.setTimeout(240000);
  const login = await request.post("http://127.0.0.1:3017/api/login", {
    headers: { Origin: "http://127.0.0.1:3016" },
    data: { username: "admin", password: process.env.LAS_DEMO_PASSWORD || "LasDemo!2026" },
  });
  expect(login.ok(), "Local LAS sign-in must succeed").toBeTruthy();
  const { token } = await login.json();
  expect(token, "The backend must provide a tab session token").toBeTruthy();
  await page.addInitScript((token) => sessionStorage.setItem("las-session-token", token), token);
  const errors = [], blockedWrites = [], sapResponses = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.port === "3001") sapResponses.push({ path: url.pathname, status: response.status() });
  });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "POST" && url.origin === "http://127.0.0.1:3017" && url.pathname === "/api/collateral-monitoring/live-value") return route.continue();
    if (!["GET", "HEAD", "OPTIONS"].includes(route.request().method())) {
      blockedWrites.push(new URL(route.request().url()).pathname);
      return route.fulfill({ status: 409, json: { error: "Read-only UI audit: this action is disabled." } });
    }
    return route.continue();
  });
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto("/#overview");
  await expect(page.locator(".content"), "Live SAP workspace must load").toBeVisible({ timeout: 150000 });
  await page.evaluate(() => document.fonts.ready);
  const devPage = await page.evaluate(() => [...document.scripts].some(script => /\/src\/main\.jsx(?:\?|$)/.test(script.src)));
  const routerFile = devPage ? null : (await readdir("dist/assets")).find((name) => /^router-.*\.js$/.test(name));
  const routerModule = devPage ? "/src/local-api/router.js" : `/assets/${routerFile}`;
  expect(devPage || routerFile, "The page's SAP router must be available in dev and built mode").toBeTruthy();
  const summary = await page.evaluate(async (routerModule) => {
    const { runLocal } = await import(routerModule);
    const response = await runLocal("GET", "/state");
    if (!response.ok) throw new Error(`Live workspace read failed: HTTP ${response.status}`);
    const state = await response.json();
    const counts = Object.fromEntries(["customers", "customerRequests", "proposals", "loans", "receipts", "requests", "invoices"].map((key) => [key, state[key]?.length || 0]));
    const invalidNumbers = [];
    function check(value, path = "workspace") {
      if (typeof value === "number" && !Number.isFinite(value)) invalidNumbers.push(path);
      else if (Array.isArray(value)) value.forEach((row, i) => check(row, `${path}[${i}]`));
      else if (value && typeof value === "object") Object.entries(value).forEach(([key, row]) => check(row, `${path}.${key}`));
    }
    check(state);
    const sanctions = state.sanctions?.records || [];
    const completeLines = (s) => s.CollateralLines?.length && s.CollateralLines.every((line) => line.Quantity != null && line.CollateralValue != null && Number.isFinite(Number(line.Quantity)) && Number.isFinite(Number(line.CollateralValue)));
    const collateralMismatches = sanctions.filter((s) => completeLines(s) && s.CollateralValue != null && Math.abs(s.CollateralLines.reduce((sum, line) => sum + Number(line.Quantity) * Number(line.CollateralValue), 0) - Number(s.CollateralValue)) > 0.02).length;
    const maxLoanMismatches = sanctions.filter((s) => completeLines(s) && s.MaxLoanAmount != null && s.CollateralLines.every((line) => line.MaxLoanAmount != null) && Math.abs(s.CollateralLines.reduce((sum, line) => sum + Number(line.MaxLoanAmount), 0) - Number(s.MaxLoanAmount)) > 0.02).length;
    return {
      counts,
      invalidNumbers,
      availableDrawingPower: Object.values(state.drawingPower || {}).reduce((sum, value) => sum + value, 0),
      unvaluedFacilities: state.proposals.filter((p) => p.stage === 80 && !state.collateral.some((c) => c.proposalId === p.id && c.status === "Pledged")).length,
      sourceDataChecks: { collateralSummaryMismatches: collateralMismatches, maxLoanSummaryMismatches: maxLoanMismatches, termsOver100Years: sanctions.filter((s) => Number(s.Term) > 1200).length },
      sources: Object.keys(state).filter((key) => /source|error|warning/i.test(key)),
    };
  }, routerModule);
  expect(summary.counts.proposals + summary.counts.customers, "The workspace must contain SAP records").toBeGreaterThan(0);
  expect(summary.invalidNumbers).toEqual([]);
  const findings = [], surfaces = [];
  async function audit(label, width) {
    const result = await page.evaluate(auditSurface);
    surfaces.push({ label, width, ...result });
    if (result.fontIssues.length) findings.push({ label, width, fontIssues: result.fontIssues });
    if (result.dialog && (result.dialog.overflow > 2 || (width >= 1180 && result.scrolls.length))) findings.push({ label, width, dialog: result.dialog, scrolls: result.scrolls });
  }
  const routes = ["overview", "lifecycle", "customers", "collateralmaster", "proposals", "pledging", "loans", "collections", "allocations", "invoicing", "prepayment", "prepaymentapproval", "masterdata", "limits", "accounting", "reports", "settings"];
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const route of routes) {
      await page.goto(`/#${route}`);
      await expect(page.locator(".sidebar nav button.active")).toContainText(NAV.find(([id]) => id === route)[1]);
      await expect(page.locator(".page-heading h1")).toBeVisible();
      // The SAP tunnel keeps a connection open, so networkidle is not a page-ready signal.
      await expect(page.locator(".content .loader")).toHaveCount(0, { timeout: 45000 });
      await expect(page.locator(".page-heading h1")).toHaveCSS("font-size", width <= 600 ? "21px" : "23px");
      if (route === "overview") {
        await expect(page.locator(".stats .stat").filter({ hasText: "Available drawing power" }).locator("strong")).toHaveText(compact(summary.availableDrawingPower));
        if (summary.unvaluedFacilities) await expect(page.locator(".stats .stat").filter({ hasText: "Margin shortfalls" })).toContainText("awaiting valuation");
      }
      const result = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - innerWidth,
        errorPanels: [...document.querySelectorAll(".page-error, .global-error, .content [role=alert]")].filter((el) => el.getBoundingClientRect().width).map((el) => el.textContent.slice(0, 250)),
        invalidText: /\bNaN\b|\bInfinity\b|\bundefined\b/.test(document.querySelector(".content").innerText),
      }));
      if (result.overflow > 2 || result.invalidText || result.errorPanels.length) findings.push({ width, route, ...result });
      await audit(route, width);
      if (["overview", "proposals", "loans", "collections", "limits"].includes(route)) await page.screenshot({ path: info.outputPath(`live-${route}-${width}.png`), fullPage: true });
      if (route === "proposals") {
        const record = page.locator(".data-table tbody button.table-link").first();
        if (await record.count()) {
          await record.click();
          const dialog = page.getByRole("dialog").last();
          await expect(dialog).toBeVisible({ timeout: 30000 });
          await expect(dialog.locator(".modal-head h2")).toHaveCSS("font-size", "15px");
          await page.screenshot({ path: info.outputPath(`live-application-preview-${width}.png`) });
          await audit("application-preview", width);
          const box = await dialog.boundingBox();
          if (box.x < 0 || box.x + box.width > width + 2) findings.push({ width, route: "application-preview", overflow: true });
          const facilityLink = dialog.getByRole("button", { name: /^Display SAP facility/ }).first();
          if (await facilityLink.count()) {
            await facilityLink.click();
            await expect(page.getByRole("dialog")).toHaveCount(2);
            const nested = page.getByRole("dialog").last();
            await expect(nested.locator(".loader")).toHaveCount(0, { timeout: 30000 });
            await page.screenshot({ path: info.outputPath(`live-facility-preview-${width}.png`) });
            await audit("facility-structure", width);
            if (width >= 1180) {
              for (const title of ["Credit Line", "Other Flows", "Cash Flow", "Drawdowns", "Status"]) {
                await nested.locator(".tabs button").filter({ hasText: title }).first().click();
                await expect(nested.locator(".loader")).toHaveCount(0, { timeout: 30000 });
                await audit(`facility-${title}`, width);
              }
            }
            const nestedBox = await nested.boundingBox();
            if (nestedBox.x < 0 || nestedBox.x + nestedBox.width > width + 2) findings.push({ width, route: "facility-preview", overflow: true });
            const failure = nested.locator("[role=alert]");
            if (await failure.count()) findings.push({ width, route: "facility-preview", errors: await failure.allTextContents() });
            await nested.getByRole("button", { name: "Close dialog", exact: true }).click();
            await expect(page.getByRole("dialog")).toHaveCount(1);
          }
          await dialog.getByRole("button", { name: "Close dialog", exact: true }).click();
        }
        if (width >= 1180) {
          await page.getByRole("button", { name: "New application", exact: true }).click();
          await audit("sanction-entry", width);
          await page.getByRole("tab", { name: "Fees & Charges", exact: true }).click();
          await audit("sanction-fees", width);
          await page.getByRole("dialog").last().getByRole("button", { name: "Close dialog", exact: true }).click();
        }
        // Populated edit forms have different failure states from an empty New form.
        const pendingTab = page.locator(".content .tabs button").filter({ hasText: /^Pending/ }).first();
        if (await pendingTab.count()) {
          await pendingTab.click();
          const pendingRecord = page.locator(".data-table tbody button.table-link").first();
          if (await pendingRecord.count()) {
            await pendingRecord.click();
            const edit = page.getByRole("dialog").last().getByRole("button", { name: "Edit", exact: true });
            if (await edit.count()) {
              await edit.click();
              const editor = page.getByRole("dialog").last();
              await expect(editor).toHaveAccessibleName(/^Edit application/);
              await expect(editor.locator('input[aria-busy="true"]')).toHaveCount(0, { timeout: 30000 });
              expect((await page.evaluate(readability)).clipped).toEqual([]);
              await audit("sanction-edit-populated", width);
              await page.screenshot({ path: info.outputPath(`live-edit-application-${width}.png`), fullPage: true });
              await editor.getByRole("tab", { name: "Fees & Charges", exact: true }).click();
              await audit("sanction-edit-fees", width);
            }
            await page.getByRole("dialog").last().getByRole("button", { name: "Close dialog", exact: true }).click();
          }
        }
      }
      if (route === "loans" && width >= 1180) {
        await page.locator("button.ld-add").first().click();
        await audit("drawdown-entry", width);
        await page.getByRole("dialog").last().getByRole("tab", { name: "Fees & Charges", exact: true }).click();
        await audit("drawdown-fees", width);
        await page.getByRole("dialog").last().getByRole("button", { name: "Close dialog", exact: true }).click();
        await page.locator(".content .tabs button").filter({ hasText: "List of Drawdowns" }).first().click();
        await page.getByRole("button", { name: /^Display SAP transaction/ }).first().click();
        const deal = page.getByRole("dialog").last();
        await expect(deal.locator(".loader")).toHaveCount(0, { timeout: 30000 });
        for (const title of ["Structure", "Administr.", "Other Flows", "Payment Details", "Cash Flow", "Status"]) {
          const tab = deal.getByRole("tab", { name: title, exact: true });
          if (await tab.count()) {
            await tab.click();
            await audit(`transaction-${title}`, width);
          }
        }
        await deal.getByRole("button", { name: "Close dialog", exact: true }).click();
      }
      if (route === "customers" && width >= 1180) {
        await page.locator(".content tbody button").first().click();
        await expect(page.getByRole("dialog").last()).toBeVisible();
        await audit("customer-preview", width);
        await page.getByRole("dialog").last().getByRole("button", { name: "Close dialog", exact: true }).click();
      }
      if (route === "allocations" && width >= 1180) {
        const breakdown = page.getByRole("button", { name: /^Allocation of receipt/ }).first();
        if (await breakdown.count()) {
          await breakdown.click();
          await expect(page.getByRole("dialog").last()).toBeVisible();
          await audit("receipt-allocation", width);
          await page.getByRole("dialog").last().getByRole("button", { name: "Close dialog", exact: true }).click();
        }
      }
    }
  }
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const report of ["dpd", "collateral-list", "sanction-list", "drawdown-list", "receipt-list", "collection-list", "allocation-list"]) {
      await page.goto(`/#reports/${report}`);
      await expect(page.getByRole("button", { name: "Back to Reports & audit", exact: true })).toBeVisible();
      await expect(page.locator(".content .loader")).toHaveCount(0, { timeout: 45000 });
      if (report === "dpd") {
        // DPD is a read-only test run; its SAP action is GET and persists nothing.
        await page.getByLabel("Key Date", { exact: true }).fill(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }));
        await page.getByRole("button", { name: "Generate Report", exact: true }).click();
        await expect(page.locator(".content .loader")).toHaveCount(0, { timeout: 45000 });
      } else {
        await page.getByRole("button", { name: "Apply", exact: true }).click();
      }
      const result = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - innerWidth,
        errors: [...document.querySelectorAll(".content [role=alert]")].filter((el) => el.getBoundingClientRect().width).map((el) => el.textContent.slice(0, 300)),
        invalidText: /\bNaN\b|\bInfinity\b|\bundefined\b/.test(document.querySelector(".content").innerText),
      }));
      if (result.overflow > 2 || result.errors.length || result.invalidText) findings.push({ width, report, ...result });
      await audit(`report-${report}`, width);
      if (width >= 1180) await page.screenshot({ path: info.outputPath(`live-report-${report}.png`), fullPage: true });
      await page.getByRole("button", { name: "Back to Reports & audit", exact: true }).click();
      await expect(page.locator(".report-tile")).toHaveCount(7);
    }
  }
  const evidence = { ...summary, sapResponses: sapResponses.length, sapErrors: sapResponses.filter((r) => r.status >= 400), blockedWrites: [...new Set(blockedWrites)], surfaces, findings, errors };
  await info.attach("live-sap-summary", { body: JSON.stringify(evidence, null, 2), contentType: "application/json" });
  console.log("LIVE SAP SUMMARY:", JSON.stringify(evidence));
  expect(findings).toEqual([]);
  expect(errors).toEqual([]);
});
