import { test, expect } from "@playwright/test";
import { today } from "../../server/services/index.mjs";
import { workflowWorkspace } from "./workflow-workspace.mjs";
import { auditSurface } from "./layoutAudit.mjs";

async function choose(page, name, code) {
  await page.getByRole("combobox", { name, exact: true }).click();
  await page.locator(`[role=option][data-value="${code}"]`).click();
}
async function fillReceipt(page, { utr = "BROWSERTEST2026", amount = "2.5k", purpose = "08", row = 1 } = {}) {
  if (row === 1) await choose(page, "Company code", "1000");
  await choose(page, `Customer, row ${row}`, "0700000121");
  await choose(page, `Sanction, row ${row}`, "100352");
  await choose(page, `Disbursement No., row ${row}`, "DRW-1");
  await choose(page, `UTR Type, row ${row}`, "F");
  await page.getByRole("textbox", { name: `UTR No., row ${row}`, exact: true }).fill(utr);
  await page.getByLabel(`Receipt Date, row ${row}`, { exact: true }).fill(today());
  await page.getByRole("textbox", { name: `Receipt Amount, row ${row}`, exact: true }).fill(amount);
  await page.getByRole("textbox", { name: `Receipt Amount, row ${row}`, exact: true }).blur();
  await choose(page, `Purpose of Collection, row ${row}`, purpose);
}
async function tab(page, name) {
  await page.locator(".rc-workflow > .tabs").getByRole("button", { name, exact: true }).click();
}
async function openReceipt(page, id) {
  await page.locator(".table-link").filter({ hasText: id }).first().click();
  await expect(page.getByRole("dialog").last()).toBeVisible();
}

for (const width of [390, 1366]) {
  test(`${width}px: receipt creation, checker approval, allocation failure and retry`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 900 });
    const ws = workflowWorkspace();
    await ws.attach(page);
    await fillReceipt(page);
    ws.failNext("receiptSubmit", "SAP is temporarily unavailable. Retry this submission.");
    await page.getByRole("button", { name: "Submit for Approval", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Retry this submission" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "UTR No., row 1", exact: true })).toHaveValue("BROWSERTEST2026");
    expect(ws.state.receipts).toHaveLength(0);
    await page.getByRole("button", { name: "Submit for Approval", exact: true }).dblclick();
    await expect.poll(() => ws.state.receipts.length).toBe(1);
    const r = ws.state.receipts[0], id = r.id;
    expect(r.amount).toBe(2500);
    expect(r.status).toBe("Pending");
    expect(ws.calls.filter((c) => c.action === "receiptSubmit")).toHaveLength(2);
    await page.reload();
    await expect(page.locator(".content")).toContainText("BROWSERTEST2026");
    await page.goto("/#allocations");
    await expect(page.locator(".content")).toContainText("This page is for checkers");
    expect(ws.calls.filter((c) => c.action === "allocationPost")).toHaveLength(0);

    const checker = await context.newPage();
    await checker.setViewportSize({ width, height: 900 });
    await ws.attach(checker, "checker");
    await expect(checker.getByRole("button", { name: "Add Row", exact: true })).toHaveCount(0);
    await openReceipt(checker, id);
    await expect(checker.getByRole("dialog")).toContainText("BROWSERTEST2026");
    await checker.getByRole("dialog").getByRole("button", { name: "Approve", exact: true }).dblclick();
    await expect.poll(() => ws.state.receipts[0].status).toBe("Approved");
    expect(ws.calls.filter((c) => c.action === "receiptApprove")).toHaveLength(1);
    await checker.getByRole("button", { name: "Close dialog", exact: true }).click();
    await checker.goto("/#allocations");
    await checker.getByLabel("Company Code", { exact: true }).selectOption("1000");
    await checker.locator(".rc-row-action").first().click();
    const confirm = checker.getByRole("dialog", { name: "Confirm Receipt Allocation", exact: true });
    await expect(confirm).toBeVisible();
    await expect(confirm).toContainText("Interest Due");
    await expect(confirm).toContainText("Final Repayment");
    const surface = await checker.evaluate(auditSurface);
    expect(surface.fontIssues).toEqual([]);
    expect(await checker.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
    if (width >= 1180) expect(surface.scrolls).toEqual([]);
    await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(ws.calls.filter((c) => c.action === "allocationPost")).toHaveLength(0);
    await checker.locator(".rc-row-action").first().click();
    ws.failNext("allocationPost", "The dues changed in SAP. Refresh and retry.");
    await confirm.getByRole("button", { name: /Confirm.*Allocat/i }).click();
    await expect(confirm.getByRole("alert")).toContainText("dues changed");
    expect(ws.state.receipts[0].status).toBe("Approved");
    await confirm.getByRole("button", { name: /Confirm.*Allocat/i }).dblclick();
    await expect(confirm).toHaveCount(0);
    await expect.poll(() => ws.state.receipts[0].status).toBe("Allocated");
    expect(ws.state.receipts[0].unallocated).toBe(0);
    expect(ws.state.receipts[0].allocationHistory.map((h) => [h.flowType, h.amount])).toEqual([["1200", 1000], ["1120", 1500]]);
    await page.goto("/#collections");
    await page.reload();
    await tab(page, "Allocated");
    await expect(page.locator(".content")).toContainText("BROWSERTEST2026");
    expect(ws.errors).toEqual([]);
    expect(ws.unexpected).toEqual([]);
  });
}

test("receipt validation rejects duplicate UTRs and clears dependent choices", async ({ page }) => {
  const ws = workflowWorkspace();
  await ws.attach(page);
  await page.getByRole("button", { name: "Submit for Approval", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Select Customer" })).toBeVisible();
  expect(ws.calls).toHaveLength(0);
  await fillReceipt(page, { utr: "duplicate2026" });
  await page.getByRole("button", { name: "Add Row", exact: true }).click();
  await fillReceipt(page, { utr: "DUPLICATE2026", row: 2 });
  await expect(page.getByText("Same as row 1", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Submit for Approval", exact: true }).click();
  expect(ws.calls).toHaveLength(0);
  await choose(page, "Company code", "9990");
  await expect(page.getByRole("combobox", { name: "Sanction, row 1", exact: true })).toBeDisabled();
  await expect(page.getByRole("combobox", { name: "Disbursement No., row 1", exact: true })).toBeDisabled();
  expect(ws.state.receipts).toHaveLength(0);
  expect(ws.errors).toEqual([]);
});

test("no invoiced due prevents submission and reports the reason in a dialog", async ({ page }) => {
  const ws = workflowWorkspace();
  ws.setInvoice(false);
  await ws.attach(page);
  await fillReceipt(page);
  await expect(page.getByRole("dialog", { name: "No invoiced due outstanding", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await expect(page.getByRole("button", { name: "Submit for Approval", exact: true })).toBeDisabled();
  expect(ws.calls).toHaveLength(0);
  expect(ws.errors).toEqual([]);
});

test("a failed lookup displays its error and Retry restores the receipt form", async ({ page }) => {
  const ws = workflowWorkspace();
  ws.setLookupFailure(true);
  await ws.attach(page);
  await expect(page.locator(".content")).toContainText("SAP company codes temporarily unavailable");
  ws.setLookupFailure(false);
  await page.getByRole("button", { name: /Retry|Try again/i }).click();
  await expect(page.getByRole("combobox", { name: "Company code", exact: true })).toBeEnabled();
  await fillReceipt(page);
  expect(ws.errors).toEqual([]);
});
