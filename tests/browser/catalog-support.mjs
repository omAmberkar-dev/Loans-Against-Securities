import { visualData } from "./visual-data.mjs";
import { invoicePdf } from "../../src/pages/collections/invoicePdf.js";

// Every service call stays in the browser test. Optional handlers model persisted
// test records, so action tests can verify payloads and reloads without SAP writes.
export async function installCatalog(page, { fixture = visualData(), theme = "light", api } = {}) {
  const errors = [], blocked = [], tables = {};
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(theme => {
    const apply = () => { document.documentElement.dataset.theme = theme; };
    if (document.documentElement) apply();
    else document.addEventListener("DOMContentLoaded", apply, { once: true });
  }, theme);
  await page.route("**/visual-catalog*", async route => {
    const response = await route.fetch({ url: "http://127.0.0.1:3026/" });
    const body = (await response.text())
      .replace(/\/src\/local-api\/install\.js(?:\?[^"']*)?/, "/tests/browser/fixtures/modalCatalog.jsx")
      .replace(/<script\b[^>]*src=["']\/src\/main\.jsx(?:\?[^"']*)?["'][^>]*><\/script>/, "");
    await route.fulfill({ response, body });
  });
  await page.route("**/visual-data.json", route => route.fulfill({ json: fixture }));
  await page.route("**/api/**", async route => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) return route.fallback();
    const p = url.pathname.slice(4), method = route.request().method();
    const custom = await api?.({ route, p, method, fixture });
    if (custom !== undefined) return route.fulfill(custom);
    const json = body => route.fulfill({ json: body });
    if (p === "/table-layouts") {
      if (method !== "GET") { const body = route.request().postDataJSON(); tables[body.id] = { layouts: body.layouts, selected: body.selected }; }
      return json({ tables });
    }
    if (p === "/sap/invoice-posting") return json({ testRun: true, documents: [], messages: [] });
    if (method !== "GET") { blocked.push(`${method} ${p}`); return route.fulfill({ status: 409, json: { error: "Catalog: unexpected operation disabled" } }); }
    if (p === "/sap/company-codes") return json({ records: [{ code: "1000", name: "Western Infrastructure Finance Limited" }] });
    if (p === "/sap/business-partners") return json({ records: [{ partner: "0700000121", name: fixture.name, category: "2", customerType: "Organization" }] });
    if (p === "/sap/customer-details") return json({ partner: "700000121", name: fixture.name, category: "2", country: "IN", city: "Mumbai", street: "Corporate Business Park, Andheri East", postalCode: "400093" });
    if (p === "/sap/collateral-master") return json({ records: [fixture.master] });
    if (p === "/sap/trm-deal") return json({ source: "position", deal: fixture.trmDeal });
    if (p === "/sap/trm-facility") return json({ facility: { facility: "100352", companyCode: "1000", partner: "700000121", productType: "LAS", transactionType: "100", creditLineAmount: 20000000, currency: "INR", contractDate: "2026-01-01", startTerm: "2026-01-01", endTerm: "2999-12-31", valuationClass: "Loans and receivables", portfolio: "LAS", activeStatus: "1", activityCategory: "20", creditLineValidFrom: "2026-01-01", creditLineCount: 1 }, creditLines: [], flows: fixture.trmDeal._Flow.filter(f => f.FinTransFlowCategory === "90") });
    if (/product-types|sanction-collateral-types/.test(p)) return json({ records: [{ code: "23C", label: "Equity", name: "Equity", category: "10", creatable: true }, { code: "23B", label: "Mutual Fund", name: "Mutual Fund", category: "20", creatable: true }, { code: "23A", name: "LAS", category: "550" }] });
    if (p === "/sap/fee-flow-types") return json({ records: [{ code: "1901", name: "Loan: Processing Fees" }] });
    if (p === "/fsdb/rates") return json({ rates: [{ isin: fixture.master.isin, price: 1000, timeIst: "2026-11-17 12:00:00", valuationDate: "2026-11-17", source: "test" }], unavailable: [] });
    if (p === "/sap/treasury-flows") return json({ flows: [{ ...fixture.flow, direction: "+", deal: "70000008" }] });
    if (p === "/sap/invoice-report") return json({ source: "sap", rows: [{ ...fixture.flow, id: "INVOICE-VIEWER-1", companyCode: "1000", customer: "700000121", customerName: fixture.name, sanctionNo: "100352", drawdownNo: "10000061", disbursementNo: "70000008", kind: "Due", dueDate: "2026-11-16", amount: 1500000, currency: "INR", cgst: 0, sgst: 0, igst: 0, gstFlows: [], interestRate: 12.5, calcMethod: "ACT/365", postingStatus: "2", invoiced: true, invoiceNo: "INV-2026-100352", documents: [{ accountingDocument: "1900000012", fiscalYear: "2026" }] }] });
    if (p === "/portal/application") return json(fixture.portal);
    if (p === "/portal/document") return route.fulfill({ contentType: "application/pdf", body: Buffer.from(invoicePdf({ date: "2026-11-17", invoiceNo: "REGRESSION-DOCUMENT", currency: "INR", customer: { partner: "700000121", name: fixture.name }, lines: [] })) });
    if (p === "/portal/return-reasons") return json([{ reason_code: "PAN", section: "Identity and registration", reason_label: "PAN details do not match the legal entity" }, { reason_code: "BANK", section: "Banking information", reason_label: "Bank account holder details require correction" }]);
    if (p === "/customer-documents/types") return json({ types: [{ code: "D01", label: "PAN card", max: 1, required: true }] });
    if (p === "/sap/invoice-posting") return json({ testRun: true, documents: [], messages: [] });
    return json({ records: [], flows: [], tickers: [] });
  });
  return { fixture, errors, blocked, tables };
}

export async function openCatalogCase(page, name) {
  if (name === "portal-document") await page.getByRole("button", { name: /^Customer supporting PAN document.pdf/ }).click();
  if (name === "invoice-viewer") {
    await page.getByLabel("Due month from", { exact: true }).fill("2026-11");
    await page.getByLabel("Due month to", { exact: true }).fill("2026-11");
    await page.getByRole("tab", { name: /^Invoiced/ }).click();
    await page.getByRole("button", { name: /^Invoice PDF / }).click();
  }
  if (name === "collateral-create") await page.getByRole("button", { name: "New collateral", exact: true }).click();
  if (name === "collateral-edit") await page.getByRole("button", { name: "Edit", exact: true }).first().click();
  if (name === "security-lookup") await page.getByRole("button").first().click();
  if (name === "drawdown-memo") await page.getByRole("button", { name: /Drawdown memo/i }).click();
  if (name === "policy-edit") await page.getByRole("button", { name: "Edit policy", exact: true }).click();
  if (name === "notifications") await page.getByRole("button", { name: /^Notifications/ }).click();
  if (name === "layout-delete") {
    await page.getByRole("button", { name: "Save Layout", exact: true }).click();
    await page.getByRole("textbox", { name: "Layout name", exact: true }).fill("Layout for deletion");
    await page.getByRole("dialog").getByRole("button", { name: "Save Layout", exact: true }).click();
    await page.getByRole("button", { name: "Delete layout", exact: true }).click();
  }
}
