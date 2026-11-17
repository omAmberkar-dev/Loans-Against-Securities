import { test, expect } from "@playwright/test";
import { visualData } from "./visual-data.mjs";
import { readability } from "./readability.mjs";

const longError = "FSDB market prices are not set up: environment variable FSDB_RATES_CODE is empty. Put the FSDB rates key in .env and restart the LAS server.";

async function catalog(page, { missingLtv = false, dealError = false } = {}) {
  const fixture = visualData(), errors = [], writes = [];
  let rates = 0, resolvePrice;
  const gate = new Promise(resolve => { resolvePrice = resolve; });
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/visual-catalog*", async route => {
    const response = await route.fetch({ url: "http://127.0.0.1:3026/" });
    const body = (await response.text()).replace(/\/src\/local-api\/install\.js(?:\?[^"']*)?/, "/tests/browser/fixtures/modalCatalog.jsx").replace(/<script\b[^>]*src=["']\/src\/main\.jsx(?:\?[^"']*)?["'][^>]*><\/script>/, "");
    await route.fulfill({ response, body });
  });
  await page.route("**/visual-data.json", route => route.fulfill({ json: fixture }));
  await page.route("**/api/**", async route => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) return route.fallback();
    const p = url.pathname.slice(4), json = body => route.fulfill({ json: body });
    if (route.request().method() !== "GET") { writes.push(p); return route.fulfill({ status: 409, json: { error: "UI regression: writes disabled" } }); }
    if (p === "/sap/collateral-master") return json({ records: [{ ...fixture.master, ...(missingLtv && { ltvPercent: null }) }] });
    if (/product-types|sanction-collateral-types/.test(p)) return json({ records: [{ code: "23C", label: "Equity", category: "10" }] });
    if (p === "/sap/fee-flow-types") return json({ records: [{ code: "1901", name: "Processing fees" }] });
    if (p === "/sap/trm-deal") return dealError ? route.fulfill({ status: 503, json: { error: "SAP transaction could not be read. Reconnect the VPN and retry." } }) : json({ source: "position", deal: fixture.trmDeal });
    if (p === "/fsdb/rates") {
      rates++;
      if (rates === 1) { await gate; return route.fulfill({ status: 503, json: { error: longError } }); }
      return json({ rates: [{ isin: fixture.master.isin, price: 1500, valuationDate: "2026-11-13", timeIst: "2026-11-13 12:00:00" }], unavailable: [] });
    }
    return json({ records: [], tickers: [], tables: {} });
  });
  return { errors, writes, releasePrice: resolvePrice };
}

for (const [width, theme] of [[390, "light"], [768, "light"], [1366, "light"], [1920, "light"], [1366, "dark"]]) {
  test(`${width}px ${theme}: populated edit application handles price loading, long failure and retry without moving columns`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.addInitScript(theme => document.addEventListener("DOMContentLoaded", () => { document.documentElement.dataset.theme = theme; }), theme);
    const api = await catalog(page);
    await page.goto("/visual-catalog?case=edit-application");
    const dialog = page.getByRole("dialog"), table = dialog.locator(".table-wrap").first();
    await expect(dialog).toHaveAccessibleName("Edit application 10000216");
    await expect(page.getByRole("status", { name: "Reading the FSDB price, line 1" })).toBeVisible();
    const originalWidth = await table.locator("table").evaluate(el => el.getBoundingClientRect().width);
    api.releasePrice();
    const alert = dialog.getByRole("alert", { name: "Valuation, line 1" });
    await expect(alert).toContainText(longError);
    await expect(dialog.getByRole("textbox", { name: "Quantity, line 1", exact: true })).toHaveValue("1000");
    const result = await page.evaluate(readability);
    expect(result.clipped).toEqual([]);
    expect(result.overflow).toBe(false);
    const errorWidth = await table.locator("table").evaluate(el => el.getBoundingClientRect().width);
    expect(Math.abs(errorWidth - originalWidth)).toBeLessThan(2);
    // A long error must not create desktop horizontal scrolling or overlap other cells.
    if (width >= 1180) expect(await table.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThan(3);
    await expect(alert).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath("edit-price-unavailable.png"), fullPage: true });
    await alert.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(dialog.getByRole("textbox", { name: "Collateral value, line 1", exact: true })).toHaveValue("1,500");
    await expect(dialog.getByRole("textbox", { name: "Quantity, line 1", exact: true })).toHaveValue("1000");
    await expect(dialog.getByRole("button", { name: "Refresh rates", exact: true })).toBeInViewport({ ratio: 1 });
    await page.getByRole("tab", { name: "Fees & Charges" }).click();
    await page.getByRole("tab", { name: "Basic Details" }).click();
    await expect(dialog.getByRole("textbox", { name: "Collateral value, line 1", exact: true })).toHaveValue("1,500");
    expect((await page.evaluate(readability)).clipped).toEqual([]);
    await page.screenshot({ path: info.outputPath("edit-price-recovered.png"), fullPage: true });
    expect(api.errors).toEqual([]);
    expect(api.writes).toEqual([]);
  });
}

for (const width of [390, 1366]) {
  test(`${width}px: missing collateral LTV remains readable and save is refused`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    const api = await catalog(page, { missingLtv: true });
    await page.goto("/visual-catalog?case=edit-application");
    api.releasePrice();
    await expect(page.getByText(/Security class 400106 has no LTV/).first()).toBeVisible();
    await page.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: /no LTV/ }).first()).toBeVisible();
    expect((await page.evaluate(readability)).clipped).toEqual([]);
    await page.screenshot({ path: info.outputPath("edit-missing-ltv.png"), fullPage: true });
    expect(api.errors).toEqual([]);
    expect(api.writes).toEqual([]);
  });
}

test("drawdown FTR uses a smaller stable width on every tab and keeps its cash flow readable", async ({ page }, info) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const api = await catalog(page);
  await page.goto("/visual-catalog?case=trm-deal");
  const dialog = page.getByRole("dialog");
  await expect(page.getByRole("tab", { name: "Structure", exact: true })).toBeVisible();
  const tabs = dialog.getByRole("tab");
  for (let i = 0; i < await tabs.count(); i++) {
    await tabs.nth(i).click();
    const size = await dialog.boundingBox();
    expect(size.width).toBe(1360);
    const result = await page.evaluate(readability);
    expect(result.clipped).toEqual([]);
    expect(result.scrolls).toEqual([]);
    await dialog.screenshot({ path: info.outputPath(`ftr-tab-${i}.png`) });
  }
  expect(api.errors).toEqual([]);
  expect(api.writes).toEqual([]);
});

test("drawdown FTR service failure shows readable Retry at the same smaller width", async ({ page }, info) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const api = await catalog(page, { dealError: true });
  await page.goto("/visual-catalog?case=trm-deal");
  await expect(page.getByRole("alert")).toContainText("Reconnect the VPN");
  expect((await page.getByRole("dialog").boundingBox()).width).toBe(1360);
  expect((await page.evaluate(readability)).clipped).toEqual([]);
  await page.screenshot({ path: info.outputPath("ftr-unavailable.png"), fullPage: true });
  expect(api.errors).toEqual([]);
  expect(api.writes).toEqual([]);
});
