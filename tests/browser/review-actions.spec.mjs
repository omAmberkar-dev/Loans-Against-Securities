import { test, expect } from "@playwright/test";
import { workflowWorkspace } from "./workflow-workspace.mjs";
import { visualData } from "./visual-data.mjs";
import { installCatalog } from "./catalog-support.mjs";
import { readability } from "./readability.mjs";
import { today } from "../../server/services/index.mjs";
import { RECEIPT_STATUS } from "../../server/services/receipts.mjs";
import { CAPABILITIES } from "../../server/integrations/sap/customer-requests.mjs";

async function inspect(page, info, name) {
  const result = await page.evaluate(readability);
  expect(result.clipped).toEqual([]);
  expect(result.overflow).toBe(false);
  await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
}

for (const width of [390, 1366]) {
  for (const [button, action, status] of [
    ["Approve", "customerRequestApprove", "Approved"],
    ["Reject", "customerRequestReject", "Rejected"],
    ["Pushback", "customerRequestReturn", "Returned"],
    ["Reverse Approval", "customerRequestReverse", "Reversed"],
  ]) {
    test(`${width}px: customer ${button} retains the review after a failed decision`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 1000 });
      const ws = workflowWorkspace(), request = structuredClone(visualData().customerRequest);
      if (status === "Reversed") Object.assign(request, { status: "Approved", sapCustomer: "700000121" });
      ws.state.customerRequests = [request];
      ws.state.customerStore = CAPABILITIES;
      await ws.attach(page, "checker");
      // Reverse is implemented by the SAP controller, outside the local domain dispatcher.
      if (status === "Reversed") await page.route("**/api/command", async route => {
        const body = route.request().postDataJSON();
        if (body.action !== action) return route.fallback();
        ws.calls.push(body);
        if (ws.calls.length === 1) return route.fulfill({ status: 503, json: { error: "Customer decision temporarily unavailable; retry your decision." } });
        expect(body.payload.id).toBe(request.id);
        expect(body.payload.reason).toContain("registration details");
        ws.state.customerRequests[0].status = "Reversed";
        return route.fulfill({ json: { ok: true, id: request.id } });
      });
      await page.goto("/#customers");
      await page.getByRole("button", { name: `Open request ${request.id}`, exact: true }).click();
      const review = page.getByRole("dialog").first();
      const submitName = button === "Reverse Approval" ? "Reverse" : button;
      let form = review;
      if (button !== "Approve") {
        await review.getByRole("button", { name: button, exact: true }).click();
        form = page.getByRole("dialog").last();
        await expect(form.getByRole("button", { name: submitName, exact: true })).toBeDisabled();
        await form.getByRole("button", { name: "Cancel", exact: true }).click();
        expect(ws.calls).toHaveLength(0);
        await review.getByRole("button", { name: button, exact: true }).click();
        form = page.getByRole("dialog").last();
        await form.getByRole("textbox").fill("Please correct the verified registration details before continuing.");
      }
      ws.failNext(action, "Customer decision temporarily unavailable; retry your decision.");
      await form.getByRole("button", { name: submitName, exact: true }).click();
      await expect(form.getByRole("alert").filter({ hasText: "temporarily unavailable" })).toBeVisible();
      await inspect(page, info, `customer-${status.toLowerCase()}-error`);
      await form.getByRole("button", { name: submitName, exact: true }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      expect(ws.state.customerRequests[0].status).toBe(status);
      expect(ws.calls.filter(c => c.action === action)).toHaveLength(2);
      expect(ws.errors).toEqual([]);
      expect(ws.unexpected).toEqual([]);
    });
  }

  for (const decision of ["approve", "reject", "return-customer", "return-maker"]) {
    test(`${width}px: portal ${decision} preserves the original application and retries a refused action`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 1000 });
      const sent = [];
      let fail = true;
      const api = await installCatalog(page, { api: ({ route, p }) => {
        if (p !== "/portal/action") return undefined;
        const body = route.request().postDataJSON(); sent.push(body);
        if (fail) { fail = false; return { status: 503, json: { error: "Portal decision temporarily unavailable; your remarks are retained." } }; }
        return { json: { ok: true } };
      } });
      await page.goto("/visual-catalog?case=portal-record&interactive=1");
      const review = page.getByRole("dialog").first();
      await expect(review.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
      let form = review, submit = "Approve";
      if (decision !== "approve") {
        await review.getByRole("button", { name: decision === "reject" ? "Reject" : "Pushback", exact: true }).click();
        form = page.getByRole("dialog").last();
        if (decision === "return-maker") await form.getByRole("radio", { name: "The LAS maker, to review again", exact: true }).check();
        submit = decision === "reject" ? "Reject" : decision === "return-maker" ? "Return to Maker" : "Return to Customer";
        if (decision === "reject") await expect(form.getByRole("button", { name: submit, exact: true })).toBeDisabled();
        else if (decision === "return-customer") {
          await form.getByRole("button", { name: submit, exact: true }).click();
          expect(sent).toHaveLength(0);
        }
        await form.getByRole("textbox").fill("Please verify and correct the customer registration documents.");
      }
      await form.getByRole("button", { name: submit, exact: true }).click();
      await expect(form.getByRole("alert").filter({ hasText: "temporarily unavailable" })).toBeVisible();
      await inspect(page, info, `portal-${decision}-error`);
      await form.getByRole("button", { name: submit, exact: true }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      expect(sent).toHaveLength(2);
      expect(sent[1].id).toBe(71);
      expect(sent[1].action).toBe(decision.startsWith("return") ? "return" : decision);
      if (decision.startsWith("return")) expect(sent[1].to).toBe(decision.split("-")[1]);
      expect(api.errors).toEqual([]);
      expect(api.blocked).toEqual([]);
    });
  }

  for (const [button, action, status] of [["Reject", "receiptReject", RECEIPT_STATUS.rejected], ["Push Back", "receiptReturn", RECEIPT_STATUS.returned]]) {
    test(`${width}px: receipt ${button} requires a reason and retains it through failure and retry`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 1000 });
      const ws = workflowWorkspace();
      ws.state.receipts = [{ id: "RCT-REVIEW", proposalId: "P2026-001", companyCode: "1000", customerCode: "0700000121", sanctionNo: "100352", disbursementNo: "70000008", date: today(), amount: 2500, utrNo: "REVIEW2026", utrType: "F", purpose: "08", status: RECEIPT_STATUS.awaiting, createdBy: "maker" }];
      await ws.attach(page, "checker");
      await page.locator(".table-link").filter({ hasText: "RCT-REVIEW" }).first().click();
      await page.getByRole("dialog").getByRole("button", { name: button === "Push Back" ? "Pushback" : button, exact: true }).click();
      const form = page.getByRole("dialog").last();
      await form.getByRole("button", { name: button, exact: true }).click();
      expect(ws.calls).toHaveLength(0);
      await form.getByRole("textbox").fill("The receipt reference must be corrected before approval.");
      ws.failNext(action, "Receipt decision temporarily unavailable; your remarks are retained.");
      await form.getByRole("button", { name: button, exact: true }).click();
      await expect(form.getByRole("alert")).toContainText("temporarily unavailable");
      await inspect(page, info, `receipt-${action}-error`);
      await form.getByRole("button", { name: button, exact: true }).click();
      await expect(form).toHaveCount(0);
      expect(ws.state.receipts[0].status).toBe(status);
      expect(ws.calls.filter(c => c.action === action)).toHaveLength(2);
      expect(ws.errors).toEqual([]);
      expect(ws.unexpected).toEqual([]);
    });
  }

  test(`${width}px: populated application edit retains the original id and corrections after refusal`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    const fixture = visualData(), sent = [];
    let fail = true;
    const api = await installCatalog(page, { fixture, api: ({ route, p }) => {
      if (p !== "/command") return undefined;
      const body = route.request().postDataJSON(); sent.push(body);
      if (fail) { fail = false; return { status: 503, json: { error: "Application update temporarily unavailable; entered values are retained." } }; }
      return { json: { ok: true, id: fixture.editApplication.id } };
    } });
    await page.goto("/visual-catalog?case=edit-application&interactive=1");
    const form = page.getByRole("dialog");
    await expect(form.getByRole("textbox", { name: "Collateral value, line 1", exact: true })).toHaveValue("1,000");
    await form.locator('[data-field="requested"] input').fill("400000");
    await form.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(form.getByRole("alert")).toContainText("temporarily unavailable");
    await inspect(page, info, "application-edit-save-error");
    await form.getByRole("button", { name: "Save changes", exact: true }).click();
    await expect(page.getByRole("dialog").last()).not.toHaveAccessibleName("Edit application 10000216");
    expect(sent).toHaveLength(2);
    expect(sent[1].action).toBe("proposalEdit");
    expect(sent[1].payload.id).toBe(fixture.editApplication.id);
    expect(Number(sent[1].payload.requested)).toBe(400000);
    expect(api.errors).toEqual([]);
    expect(api.blocked).toEqual([]);
  });

  test(`${width}px: finance confirmation cancels without posting, displays refusal and retries to the result`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    const fixture = visualData(), posted = [], checks = [];
    let fail = true;
    const api = await installCatalog(page, { fixture, api: ({ route, p }) => {
      if (p === "/sap/invoice-report") return { json: { rows: [{ ...fixture.flow, kind: "Due", invoiced: false, postingStatus: "0", blocked: "" }] } };
      if (p !== "/sap/invoice-posting") return undefined;
      const body = route.request().postDataJSON();
      if (body.testRun) { checks.push(body); return { json: { testRun: true, documents: [], messages: [] } }; }
      posted.push(body);
      if (fail) { fail = false; return { status: 503, json: { error: "Finance posting temporarily unavailable. No document was posted." } }; }
      return { json: { documents: [{ accountingDocument: "1900000012", companyCode: "1000", fiscalYear: "2026" }], messages: [] } };
    } });
    await page.goto("/visual-catalog?case=invoice-viewer");
    await page.getByLabel("Due month from", { exact: true }).fill("2026-11");
    await page.getByLabel("Due month to", { exact: true }).fill("2026-11");
    await page.getByRole("checkbox", { name: "Select every invoice on this page", exact: true }).check();
    await page.getByRole("button", { name: /^Approve Finance/ }).click();
    const form = page.getByRole("dialog");
    await expect(form.getByRole("button", { name: /^Post 1 flow/ })).toBeEnabled();
    await form.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(posted).toHaveLength(0);
    await page.getByRole("button", { name: /^Approve Finance/ }).click();
    await form.getByRole("button", { name: /^Post 1 flow/ }).click();
    await expect(form).toContainText("Finance posting temporarily unavailable");
    await inspect(page, info, "finance-posting-refused");
    await form.getByRole("button", { name: "Done", exact: true }).click();
    await page.getByRole("checkbox", { name: "Select every invoice on this page", exact: true }).check();
    await page.getByRole("button", { name: /^Approve Finance/ }).click();
    await form.getByRole("button", { name: /^Post 1 flow/ }).dblclick();
    await expect(form).toContainText("1900000012");
    await inspect(page, info, "finance-posting-result");
    expect(checks.length).toBeGreaterThanOrEqual(3);
    expect(posted).toHaveLength(2);
    expect(api.errors).toEqual([]);
    expect(api.blocked).toEqual([]);
  });
}
