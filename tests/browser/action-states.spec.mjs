import { test, expect } from "@playwright/test";
import { installCatalog } from "./catalog-support.mjs";
import { workflowWorkspace } from "./workflow-workspace.mjs";
import { readability } from "./readability.mjs";
import { today } from "../../server/services/index.mjs";
import { RECEIPT_STATUS } from "../../server/services/receipts.mjs";

async function check(page, info, name) {
  const result = await page.evaluate(readability);
  expect(result.missing).not.toBe(true);
  expect(result.clipped).toEqual([]);
  expect(result.overflow).toBe(false);
  await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
}
async function choice(page, name, value) {
  await page.getByRole("combobox", { name, exact: true }).click();
  await page.locator(`[role=option][data-value="${value}"]`).click();
}
async function commands(page) {
  const calls = [];
  let fail = true;
  const api = await installCatalog(page, { api: async ({ route, p }) => {
    if (p !== "/command") return undefined;
    const body = route.request().postDataJSON(); calls.push(body);
    await new Promise(resolve => setTimeout(resolve, 120));
    if (fail) { fail = false; return { status: 503, json: { error: "The test service is temporarily unavailable. All entered values are retained for retry." } }; }
    return { json: { ok: true, id: body.payload.id || "NEW-1", srNo: "1000000244" } };
  } });
  return { ...api, calls };
}

for (const width of [390, 1366]) {
  for (const editing of [false, true]) {
    test(`${width}px: drawdown ${editing ? "returned edit" : "create"} validates, preserves input after refusal and submits once on retry`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 1000 });
      const api = await commands(page);
      await page.goto(`/visual-catalog?case=${editing ? "drawdown-edit" : "drawdown-form"}&interactive=1`);
      const dialog = page.getByRole("dialog");
      if (!editing) {
        await dialog.getByRole("button", { name: "Create Drawdown", exact: true }).click();
        expect(api.calls).toHaveLength(0);
        await choice(page, "Product Type", "TERM_LOAN");
        await dialog.locator('input[type="date"]').nth(1).fill("2027-01-01");
        await dialog.getByPlaceholder("e.g. 8.50").fill("12.5");
        await choice(page, "Principal Repayment Type", "02");
      }
      await dialog.getByPlaceholder("e.g. 2.5Cr, 25L, 10T or 1.5M").fill("2L");
      await dialog.getByPlaceholder("e.g. 2.5Cr, 25L, 10T or 1.5M").blur();
      const submit = dialog.getByRole("button", { name: editing ? "Resubmit Drawdown" : "Create Drawdown", exact: true });
      await submit.evaluate(button => { button.click(); button.click(); });
      await expect(dialog.getByRole("alert")).toContainText("temporarily unavailable");
      expect(api.calls).toHaveLength(1);
      await expect(dialog.getByPlaceholder("e.g. 2.5Cr, 25L, 10T or 1.5M")).toHaveValue("2,00,000");
      await check(page, info, `drawdown-${editing ? "edit" : "create"}-error`);
      await submit.click();
      await expect(dialog).toHaveCount(0);
      expect(api.calls).toHaveLength(2);
      expect(api.calls[1].action).toBe(editing ? "drawdownResubmit" : "drawdownRequest");
      expect(api.calls[1].payload.amount).toBe(200000);
      if (editing) expect(api.calls[1].payload.id).toBe("RETURNED-1");
      expect(api.errors).toEqual([]);
      expect(api.blocked).toEqual([]);
    });
  }

  test(`${width}px: admin policy edit preserves values on failure and updates the policy after retry`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    const ws = workflowWorkspace();
    await ws.attach(page, "admin");
    await page.goto("/#settings");
    await page.getByRole("button", { name: "Edit policy", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator('[data-field="equityLtv"] input').fill("55");
    ws.failNext("settingsSave", "Policy service temporarily unavailable");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("Policy service temporarily unavailable");
    await expect(dialog.locator('[data-field="equityLtv"] input')).toHaveValue("55");
    await check(page, info, "policy-edit-error");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(ws.state.settings.equityLtv).toBe(55);
    expect(ws.calls.filter(c => c.action === "settingsSave")).toHaveLength(2);
    expect(ws.errors).toEqual([]);
  });

  test(`${width}px: returned receipt is corrected and resubmitted with its original id`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    const ws = workflowWorkspace();
    ws.state.receipts.push({ id: "RCT-RETURNED", proposalId: "P2026-001", companyCode: "1000", customerCode: "0700000121", customerName: "Browser Test Infrastructure Limited", sanctionNo: "100352", disbursementNo: "70000008", disbursementId: "DRW-1", date: today(), amount: 2500, utrNo: "RETURNED2026", utrType: "F", purpose: "08", status: RECEIPT_STATUS.returned, reason: "Correct the receipt amount", createdBy: "maker", createdAt: today() });
    await ws.attach(page);
    await page.getByRole("button", { name: "Edit & Resubmit", exact: true }).click();
    await page.getByRole("textbox", { name: "Receipt Amount, row 1", exact: true }).fill("3k");
    await page.getByRole("textbox", { name: "Receipt Amount, row 1", exact: true }).blur();
    const submit = page.getByRole("button", { name: /^Resubmit/ });
    await submit.click();
    await expect.poll(() => ws.calls.filter(c => c.action === "receiptResubmit").length).toBe(1);
    await expect.poll(() => ws.state.receipts[0].amount).toBe(3000);
    expect(ws.state.receipts).toHaveLength(1);
    expect(ws.state.receipts[0].id).toBe("RCT-RETURNED");
    expect(ws.state.receipts[0].status).toBe(RECEIPT_STATUS.awaiting);
    expect(ws.errors).toEqual([]);
    expect(ws.unexpected).toEqual([]);
  });

  for (const editing of [false, true]) {
    test(`${width}px: prepayment ${editing ? "returned edit" : "create"} reviews, survives a failed confirmation and retries`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 1000 });
      const api = await commands(page);
      await page.goto(`/visual-catalog?case=${editing ? "prepayment-edit" : "prepayment-form"}&interactive=1`);
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("textbox", { name: "Total Prepayment Amount", exact: true }).fill("1L");
      await dialog.getByRole("textbox", { name: "Total Prepayment Amount", exact: true }).blur();
      await dialog.getByRole("button", { name: "Submit", exact: true }).click();
      await expect(dialog.getByRole("button", { name: editing ? "Resubmit" : "Confirm", exact: true })).toBeVisible();
      await dialog.getByRole("button", { name: "Back to Edit", exact: true }).click();
      await expect(dialog.getByRole("textbox", { name: "Total Prepayment Amount", exact: true })).toHaveValue("1,00,000.00");
      await dialog.getByRole("button", { name: "Submit", exact: true }).click();
      await dialog.getByRole("button", { name: editing ? "Resubmit" : "Confirm", exact: true }).click();
      await expect(dialog.getByRole("alert").filter({ hasText: "temporarily unavailable" })).toBeVisible();
      await check(page, info, `prepayment-${editing ? "edit" : "create"}-error`);
      await dialog.getByRole("button", { name: editing ? "Resubmit" : "Confirm", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      expect(api.calls).toHaveLength(2);
      expect(api.calls[1].action).toBe(editing ? "prepaymentResubmit" : "prepaymentSubmit");
      expect(api.calls[1].payload.prepaymentAmount).toBe(100000);
      if (editing) expect(api.calls[1].payload.id).toBe("PP-1");
      expect(api.errors).toEqual([]);
    });
  }

  for (const decision of ["Reject", "Pushback"]) {
    test(`${width}px: prepayment ${decision} requires remarks, retains them on failure and retries`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 1000 });
      const api = await commands(page);
      await page.goto("/visual-catalog?case=prepayment-review&interactive=1");
      await page.getByRole("button", { name: decision, exact: true }).click();
      const reason = page.getByRole("dialog").last();
      await reason.getByRole("button", { name: decision, exact: true }).click();
      expect(api.calls).toHaveLength(0);
      await reason.getByRole("textbox").fill("Please correct the requested amount before resubmitting.");
      await reason.getByRole("button", { name: decision, exact: true }).click();
      await expect(reason.getByRole("alert")).toContainText("temporarily unavailable");
      await check(page, info, `prepayment-${decision.toLowerCase()}-error`);
      await reason.getByRole("button", { name: decision, exact: true }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      expect(api.calls[1].action).toBe(decision === "Reject" ? "prepaymentReject" : "prepaymentPushBack");
      expect(api.calls[1].payload.id).toBe("PP-1");
      expect(api.calls[1].payload.reason).toBe("Please correct the requested amount before resubmitting.");
      expect(api.errors).toEqual([]);
    });
  }

  test(`${width}px: pending prepayment approval preserves the review after refusal and retries once`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    const api = await commands(page);
    await page.goto("/visual-catalog?case=prepayment-review&interactive=1");
    const approve = page.getByRole("button", { name: "Approve", exact: true });
    await expect(approve).toBeEnabled();
    await approve.click();
    await expect(page.getByRole("alert").filter({ hasText: "temporarily unavailable" })).toBeVisible();
    await check(page, info, "prepayment-approve-error");
    await approve.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(api.calls.map(c => c.action)).toEqual(["prepaymentApprove", "prepaymentApprove"]);
    expect(api.errors).toEqual([]);
  });

  test(`${width}px: unsaved collateral, fee and receipt rows can be added and deleted without posting`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    const api = await installCatalog(page);
    await page.goto("/visual-catalog?case=form-proposal");
    await page.getByRole("button", { name: "Add collateral", exact: true }).click();
    await expect(page.getByRole("checkbox", { name: "Select collateral line 2", exact: true })).toBeVisible();
    await page.getByRole("checkbox", { name: "Select all collateral lines", exact: true }).check();
    await page.getByRole("button", { name: "Delete selected", exact: true }).click();
    await expect(page.getByText(/No collateral added/)).toBeVisible();
    await page.getByRole("button", { name: "Add collateral", exact: true }).click();
    await page.getByRole("tab", { name: "Fees & Charges", exact: true }).click();
    await page.getByRole("textbox", { name: "Amount, fee 1", exact: true }).fill("1000");
    await page.getByRole("checkbox", { name: "Mark fee 1", exact: true }).check();
    await page.getByRole("button", { name: "Delete Marked", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Amount, fee 1", exact: true })).toHaveValue("");
    await expect(page.getByRole("checkbox", { name: "Mark fee 1", exact: true })).not.toBeChecked();
    await check(page, info, "fee-row-add-delete");
    expect(api.blocked).toEqual([]);
    const ws = workflowWorkspace();
    await ws.attach(page);
    await page.getByRole("button", { name: "Add Row", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Receipt Amount, row 2", exact: true })).toBeVisible();
    await page.getByRole("checkbox", { name: "Mark row 2", exact: true }).check();
    await page.getByRole("button", { name: "Delete Marked", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Receipt Amount, row 2", exact: true })).toHaveCount(0);
    expect(ws.calls).toEqual([]);
    expect(ws.errors).toEqual([]);
  });

  test(`${width}px: returned customer request reuses verified contacts and its original id through correction and retry`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    const sent = [];
    let fail = true;
    const api = await installCatalog(page, { api: async ({ route, p, fixture }) => {
      if (p === "/verification") return { json: { verified: true, message: "Verified against the test record", fill: {} } };
      if (p === "/customer-documents") return { json: { records: [{ docNumber: "DMS-1", docType: "D01", fileName: "existing-pan.pdf", size: 1024, docVersion: "1" }] } };
      if (p !== "/vendor-request/submit") return undefined;
      const b = route.request().postDataJSON(); sent.push(b);
      if (fail) { fail = false; return { status: 503, json: { error: "Request could not be reapplied temporarily; your corrections are retained." } }; }
      return { status: 201, json: { requestId: fixture.customerRequest.id, requestNumber: fixture.customerRequest.id, message: "Customer request reapplied successfully" } };
    } });
    await page.goto("/visual-catalog?case=customer-edit");
    const dialog = page.getByRole("dialog").first();
    await expect(dialog.getByRole("button", { name: "Change", exact: true })).toHaveCount(2);
    await dialog.locator('[data-field="gstin"]').getByRole("button", { name: /^Verify/ }).click();
    await dialog.locator('[data-field="pan"]').getByRole("button", { name: /^Verify/ }).click();
    await dialog.locator("#vendorLegalName").fill("Revised Infrastructure Holdings Private Limited");
    await check(page, info, "customer-edit-verified-contact");
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    await dialog.getByRole("button", { name: "Review request", exact: true }).click();
    await dialog.getByRole("checkbox", { name: "The provided information is accurate.", exact: true }).check();
    const agree = dialog.getByRole("checkbox", { name: /I agree to the customer onboarding terms and policies/ });
    if (!await agree.isChecked()) {
      await agree.click();
      const terms = page.getByRole("dialog", { name: "Terms and policies", exact: true });
      await terms.locator(".vr-terms").evaluate(el => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event("scroll")); });
      await terms.getByRole("button", { name: "Yes, I agree", exact: true }).click();
    }
    await dialog.getByRole("button", { name: "Reapply to checker", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("corrections are retained");
    await check(page, info, "customer-resubmit-error");
    await dialog.getByRole("button", { name: "Reapply to checker", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText("Request sent");
    expect(sent).toHaveLength(2);
    expect(sent[1].requestId).toBe("CR10000242");
    expect(sent[1].values.vendorLegalName).toBe("Revised Infrastructure Holdings Private Limited");
    expect(sent[1].values).not.toHaveProperty("confirmAccountNumber");
    expect(api.errors).toEqual([]);
  });

  for (const decision of ["Approve", "Reject", "Pushback"]) {
    test(`${width}px: drawdown approval ${decision} survives failure and completes the confirmed decision`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 1000 });
      const api = await commands(page);
      await page.goto("/visual-catalog?case=drawdown-approval&interactive=1");
      const review = page.getByRole("dialog").first();
      await expect(review).toBeVisible();
      await check(page, info, `drawdown-review-${decision.toLowerCase()}`);
      await review.getByRole("button", { name: decision, exact: true }).click();
      if (decision !== "Approve") {
        const remarks = page.getByRole("dialog").last();
        await remarks.getByRole("button", { name: decision, exact: true }).click();
        expect(api.calls).toHaveLength(0);
        await remarks.getByRole("textbox").fill("Please correct the transaction information before resubmitting.");
        await remarks.getByRole("button", { name: decision, exact: true }).click();
        await expect(remarks.getByRole("alert")).toContainText("temporarily unavailable");
        await check(page, info, `drawdown-${decision.toLowerCase()}-error`);
        await remarks.getByRole("button", { name: decision, exact: true }).click();
      } else {
        await expect(review).toContainText("temporarily unavailable");
        await review.getByRole("button", { name: "Approve", exact: true }).click();
      }
      await expect(page.getByRole("dialog")).toHaveCount(0);
      expect(api.calls).toHaveLength(2);
      expect(api.calls[1].action).toBe("requestDecide");
      expect(api.calls[1].payload.decision).toBe(decision);
      expect(api.calls[1].payload.id).toBe(api.fixture.pendingDrawdown.requestId);
      expect(api.errors).toEqual([]);
    });
  }

  test(`${width}px: approved-security create/edit retain values after refusal and non-admins see its saved display`, async ({ page, context }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    const ws = workflowWorkspace();
    await ws.attach(page, "admin");
    await page.goto("/#masterdata");
    await page.getByRole("button", { name: "Add security", exact: true }).click();
    const dialog = page.getByRole("dialog");
    for (const [field, value] of Object.entries({ name: "Regression approved security", isin: "INE9RG000001", classId: "400999", price: "1000", issuer: "Regression issuer" }))
      await dialog.locator(`[data-field="${field}"] input`).fill(value);
    await choice(page, "Asset class", "Equity");
    ws.failNext("securitySave", "Security master temporarily unavailable");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("Security master temporarily unavailable");
    await check(page, info, "security-create-error");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const saved = ws.state.securities.find(s => s.name === "Regression approved security");
    expect(saved.price).toBe(1000);
    await page.locator(".panel").filter({ has: page.getByRole("button", { name: "Add security", exact: true }) }).getByPlaceholder(/^Search /).fill("Regression approved security");
    const row = page.locator("tbody tr").filter({ hasText: "Regression approved security" });
    await row.locator("button.table-link").first().click();
    await expect(dialog).toHaveAccessibleName("Update security & market price");
    await dialog.locator('[data-field="price"] input').fill("1100");
    ws.failNext("securitySave", "Price update temporarily unavailable");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("Price update temporarily unavailable");
    await check(page, info, "security-edit-error");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(ws.state.securities.find(s => s.id === saved.id).price).toBe(1100);
    const viewer = await context.newPage();
    await viewer.setViewportSize({ width, height: 1000 });
    await ws.attach(viewer, "checker");
    await viewer.goto("/#masterdata");
    await viewer.getByRole("textbox", { name: "Search Securities", exact: true }).fill("Regression approved security");
    await viewer.locator("tbody tr").filter({ hasText: "Regression approved security" }).locator("button.table-link").first().click();
    await expect(viewer.getByRole("dialog")).toHaveAccessibleName("Regression approved security");
    await check(viewer, info, "security-display-saved");
    expect(ws.calls.filter(c => c.action === "securitySave")).toHaveLength(4);
    expect(ws.errors).toEqual([]);
  });
}

for (const role of ["maker", "checker", "auditor", "operations"]) {
  for (const width of [390, 1366]) {
    test(`${width}px: every navigation page available to ${role} renders without errors`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      const ws = workflowWorkspace();
      await ws.attach(page, role);
      const { NAV } = await import("../../src/layout/navigation.js");
      const available = await page.locator(".sidebar nav button").allTextContents();
      const routes = NAV.filter(([, label]) => available.some(text => text.includes(label)));
      expect(routes.length).toBeGreaterThan(10);
      for (const [id] of routes) {
        await page.goto(`/#${id}`);
        await expect(page.locator(".page-heading h1")).toBeVisible();
        await expect(page.locator(".content .loader")).toHaveCount(0);
        await expect(page.locator(".page-error,.global-error")).toHaveCount(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThan(3);
      }
      if (role !== "admin") {
        await page.goto("/#settings");
        await expect(page.getByRole("button", { name: "Edit policy", exact: true })).toHaveCount(0);
      }
      expect(ws.errors).toEqual([]);
      expect(ws.unexpected).toEqual([]);
    });
  }
}
