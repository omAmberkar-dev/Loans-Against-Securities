import { test, expect } from "@playwright/test";
import { command, snapshot, today } from "../../server/services/index.mjs";
import { workflowWorkspace } from "./workflow-workspace.mjs";

async function choose(page, name, code) {
  await page.getByRole("combobox", { name, exact: true }).click();
  await page.locator(`[role=option][data-value="${code}"]`).click();
}

test("application collateral cap, fees, confirmation and independent checker approval survive a failed SAP response", async ({ page, context }) => {
  const ws = workflowWorkspace(), writes = [];
  const master = [{ id: "Stock/400106", entitySet: "Stock", securityClass: "400106", productType: "23C", longName: "Browser Test Equity", isin: "INE040A01034", ltvPercent: 50, lendable: true }];
  const bp = { partner: "0700000121", name: "Browser Test Infrastructure Limited", category: "2", customerType: "Organization" };
  let application, pledged = false, failApproval = true;
  async function attach(target, role) {
    await ws.attach(target, role);
    await target.route("**/api/**", async (route) => {
      const url = new URL(route.request().url()), path = url.pathname.slice(4);
      if (!url.pathname.startsWith("/api/")) return route.fallback();
      const reply = (json, status = 200) => route.fulfill({ status, json });
      if (path === "/state") return reply({ ...snapshot(ws.state), pledging: { source: "test", records: application && pledged ? [{ companyCode: "1000", sanctionNo: application.sapSrNo, lines: application.collateralLines.map((l) => ({ security: l.securityClass, quantity: l.quantity, status: "02", statusDesc: "Pledged" })) }] : [] } });
      if (path === "/sap/collateral-master") return reply({ records: master });
      if (path === "/sap/sanction-collateral-types") return reply({ records: [{ code: "23C", name: "Collateral: Equity", category: "10" }] });
      if (path === "/sap/fee-flow-types") return reply({ records: [{ code: "1901", name: "Loan: Processing Fees" }] });
      if (path === "/fsdb/rates") return reply({ rates: [{ isin: master[0].isin, symbol: "TEST", name: master[0].longName, price: 1000, time: `${today()}T06:30:00Z`, timeIst: `${today()} 12:00:00`, valuationDate: today(), source: "test" }], unavailable: [] });
      if (path === "/command") {
        const b = route.request().postDataJSON();
        writes.push({ role, ...b });
        if (b.action === "proposalAdvance" && failApproval) { failApproval = false; return reply({ error: "SAP facility creation failed. Retry after checking the facility terms." }, 503); }
        try {
          const result = command(ws.state, { username: role, role }, b.action, b.payload, { businessPartner: bp, collateralMaster: master, lasSanction: { srNo: "10000099", companyCode: "1000" }, facility: { number: "100999", companyCode: "1000", messages: [] } });
          if (b.action === "proposalCreate") application = ws.state.proposals.find((p) => p.id === result.id);
          return reply({ ok: true, ...result, ...(b.action === "proposalCreate" ? { pledging: { initiated: true } } : { sanctionNo: application.sanctionNo }) });
        } catch (e) { return reply({ error: e.message }, e.status || 400); }
      }
      return route.fallback();
    });
  }
  await attach(page, "maker");
  await page.goto("/#proposals");
  await page.reload();
  await page.getByRole("button", { name: "New application", exact: true }).click();
  const form = page.getByRole("dialog", { name: "New loan application", exact: true });
  await choose(page, "Company code", "1000");
  await choose(page, "Customer", bp.partner);
  await form.locator('[data-field="penalCharges"] input').fill("0");
  await choose(page, "Security, line 1", "Stock/400106");
  await page.getByRole("textbox", { name: "Quantity, line 1", exact: true }).fill("100");
  const amount = form.locator('[data-field="requested"] input');
  await expect(amount).toHaveValue("50,000");
  await amount.fill("60000");
  await form.getByRole("button", { name: "Save and Initiate Pledging", exact: true }).click();
  await expect(form.getByRole("alert").first()).toContainText("Cannot exceed");
  expect(writes).toHaveLength(0);
  await amount.fill("40000");
  await form.getByRole("tab", { name: "Fees & Charges", exact: true }).click();
  await choose(page, "Flow Type, fee 1", "1901");
  await page.getByRole("textbox", { name: "Amount, fee 1", exact: true }).fill("1k");
  await form.getByRole("button", { name: "Save and Initiate Pledging", exact: true }).click();
  const confirmation = page.getByRole("dialog", { name: "Save and initiate pledging", exact: true });
  await expect(confirmation).toBeVisible();
  expect(writes).toHaveLength(0);
  await confirmation.getByRole("button", { name: "Confirm and Initiate Pledging", exact: true }).dblclick();
  await expect(form).toHaveCount(0);
  expect(writes.filter((w) => w.action === "proposalCreate")).toHaveLength(1);
  expect(application.maxLoanAmount).toBe(50000);
  expect(application.sanction).toBe(40000);
  expect(application.fees[0].amount).toBe(1000);
  await expect(page.getByRole("dialog").last()).toContainText("10000099");

  const checker = await context.newPage();
  await attach(checker, "checker");
  await checker.goto("/#proposals/pending");
  await checker.reload();
  await expect(checker.locator(".data-table tbody")).not.toContainText("10000099");
  pledged = true;
  await checker.reload();
  await checker.locator(".table-link").filter({ hasText: "10000099" }).first().click();
  const review = checker.getByRole("dialog").first();
  await review.getByRole("button", { name: "Approve", exact: true }).click();
  const failure = checker.getByRole("dialog", { name: "Approval failed", exact: true });
  await expect(failure).toContainText("SAP facility creation failed");
  expect(application.stage).toBe(10);
  await failure.getByRole("button", { name: "Close dialog", exact: true }).click();
  await review.getByRole("button", { name: "Approve", exact: true }).dblclick();
  await expect(checker.getByRole("dialog")).toHaveCount(0);
  expect(application.sanctionNo).toBe("100999");
  expect(application.approvedBy).toBe("checker");
  expect(writes.filter((w) => w.action === "proposalAdvance")).toHaveLength(2);
  expect(ws.errors).toEqual([]);
  expect(ws.unexpected).toEqual([]);
});
