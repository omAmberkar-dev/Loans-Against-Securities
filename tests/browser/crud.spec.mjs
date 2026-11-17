import { test, expect } from "@playwright/test";
import { workflowWorkspace } from "./workflow-workspace.mjs";
import { installCatalog } from "./catalog-support.mjs";
import { readability } from "./readability.mjs";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=", "base64");
async function choose(page, locator, value) {
  await locator.click();
  await page.locator(`[role=option][data-value="${value}"]`).click();
}
async function inspect(page, info, name) {
  const r = await page.evaluate(readability);
  expect(r.missing).not.toBe(true);
  expect(r.overflow).toBe(false);
  expect(r.clipped).toEqual([]);
  await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
}

for (const width of [390, 1366]) {
  test(`${width}px: collateral display/create/edit/delete persists only confirmed operations and retains input on failure`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    const ws = workflowWorkspace(), operations = [];
    let records = [{ id: "Stock/400106", entitySet: "Stock", securityClass: "400106", productType: "23C", longName: "Existing equity collateral", isin: "INE040A01034", ltvPercent: 50, nominalValue: 1000, issuer: "0700000121", issueStart: "2026-01-01", lendable: true }];
    let fail = "collateralMasterCreate";
    await ws.attach(page);
    await page.route("**/api/**", async route => {
      const p = new URL(route.request().url()).pathname;
      if (!p.startsWith("/api/")) return route.fallback();
      if (p === "/api/sap/collateral-master") return route.fulfill({ json: { records } });
      if (p === "/api/sap/product-types") return route.fulfill({ json: { records: [{ code: "23C", label: "Equity", category: "10", creatable: true }] } });
      if (p !== "/api/command") return route.fallback();
      const body = route.request().postDataJSON();
      if (!body.action.startsWith("collateralMaster")) return route.fallback();
      operations.push(body);
      await new Promise(resolve => setTimeout(resolve, 100));
      if (fail === body.action) { fail = ""; return route.fulfill({ status: 503, json: { error: "SAP refused this operation temporarily. Your entries are retained; retry when the connection is restored." } }); }
      if (body.action === "collateralMasterCreate") records.push({ ...body.payload, id: "Stock/400999", entitySet: "Stock", securityClass: "400999", lendable: true });
      if (body.action === "collateralMasterUpdate") records = records.map(r => r.securityClass === body.payload.securityClass ? { ...r, ...body.payload } : r);
      if (body.action === "collateralMasterDelete") records = records.filter(r => r.securityClass !== body.payload.securityClass);
      return route.fulfill({ json: { ok: true, id: "Stock/400999" } });
    });
    await page.goto("/#collateralmaster");
    await page.getByRole("button", { name: "New collateral", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Create collateral", exact: true }).click();
    expect(operations).toHaveLength(0);
    await choose(page, dialog.locator('[data-field="productType"] [role=combobox]'), "23C");
    await dialog.locator('[data-field="isin"] input').fill("INE002A01018");
    await dialog.locator('[data-field="nominalValue"] input').fill("1000");
    await choose(page, dialog.locator('[data-field="issuer"] [role=combobox]'), "0700000121");
    await dialog.locator('[data-field="issueStart"] input').fill("2026-11-13");
    await dialog.locator('[data-field="longName"] input').fill("Infrastructure equity created in UI regression");
    await dialog.locator('[data-field="ltvPercent"] input').fill("55%");
    await dialog.getByRole("button", { name: "Create collateral", exact: true }).click();
    await expect(dialog.getByRole("alert").filter({ hasText: "SAP refused" })).toBeVisible();
    await expect(dialog.locator('[data-field="longName"] input')).toHaveValue("Infrastructure equity created in UI regression");
    await inspect(page, info, "collateral-create-error");
    await dialog.getByRole("button", { name: "Create collateral", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const row = () => page.locator("tbody tr").filter({ hasText: "400999" });
    await expect(row()).toBeVisible();
    await row().locator("button.table-link").first().click();
    await inspect(page, info, "collateral-display");
    await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
    await row().getByRole("button", { name: "Edit", exact: true }).click();
    await expect(dialog.locator('[data-field="productType"] input')).toHaveAttribute("readonly", "");
    await dialog.locator('[data-field="longName"] input').fill("Infrastructure equity revised in UI regression");
    fail = "collateralMasterUpdate";
    await dialog.getByRole("button", { name: "Update collateral", exact: true }).click();
    await expect(dialog.getByRole("alert").filter({ hasText: "SAP refused" })).toBeVisible();
    await inspect(page, info, "collateral-edit-error");
    await dialog.getByRole("button", { name: "Update collateral", exact: true }).click();
    await expect(row()).toContainText("Infrastructure equity revised");
    await row().getByRole("button", { name: "Delete", exact: true }).click();
    await inspect(page, info, "collateral-delete-confirm");
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    expect(operations.filter(o => o.action === "collateralMasterDelete")).toHaveLength(0);
    await row().getByRole("button", { name: "Delete", exact: true }).click();
    fail = "collateralMasterDelete";
    await dialog.getByRole("button", { name: "Delete collateral", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("SAP refused");
    await expect(row()).toBeVisible();
    await dialog.getByRole("button", { name: "Delete collateral", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(row()).toHaveCount(0);
    expect(records).toHaveLength(1);
    expect(operations.map(o => o.action)).toEqual(["collateralMasterCreate", "collateralMasterCreate", "collateralMasterUpdate", "collateralMasterUpdate", "collateralMasterDelete", "collateralMasterDelete"]);
    expect(ws.errors).toEqual([]);
    expect(ws.unexpected).toEqual([]);
  });

  test(`${width}px: customer documents upload/view/download/replace/remove, cancellation and retry`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    let records = [], failRemove = true;
    const operations = [];
    const api = await installCatalog(page, { api: async ({ route, p, method }) => {
      if (p === "/customer-documents") return { json: { records } };
      if (p === "/customer-documents/content") return { contentType: "image/png", body: png };
      if (!/\/customer-documents\/(upload|replace|remove)$/.test(p)) return undefined;
      const b = route.request().postDataJSON(); operations.push({ p, ...b });
      if (p.endsWith("remove") && failRemove) { failRemove = false; return { status: 503, json: { error: "DMS removal failed temporarily; the file is still attached." } }; }
      if (p.endsWith("remove")) records = [];
      else records = [{ docNumber: "DOC1", docType: "D01", docVersion: p.endsWith("replace") ? "2" : "1", fileName: b.fileName, size: b.size, mimeType: "image/png" }];
      return { json: { record: records[0], ok: true } };
    } });
    await page.goto("/visual-catalog?case=customer-record");
    await expect(page.getByText("No supporting documents were uploaded with this request.")).toBeVisible();
    const upload = page.waitForEvent("filechooser");
    await page.locator('.cq-doc-add [data-type="D01"]').click();
    await (await upload).setFiles({ name: "PAN-card.png", mimeType: "image/png", buffer: png });
    await expect(page.locator(".cq-doc-name")).toContainText("PAN-card.png");
    const popupPromise = page.waitForEvent("popup");
    await page.getByRole("button", { name: "View", exact: true }).click();
    const popup = await popupPromise;
    await expect(popup).toHaveURL(/^blob:/);
    await popup.close();
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download", exact: true }).click();
    expect((await downloadPromise).suggestedFilename()).toBe("PAN-card.png");
    const replacement = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Replace", exact: true }).click();
    await (await replacement).setFiles({ name: "PAN-card-revised.png", mimeType: "image/png", buffer: png });
    await expect(page.locator(".cq-doc-name")).toContainText("PAN-card-revised.png");
    await expect(page.locator(".cq-doc-meta")).toContainText("v2");
    page.once("dialog", d => d.dismiss());
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    expect(operations.filter(o => o.p.endsWith("remove"))).toHaveLength(0);
    page.once("dialog", d => d.accept());
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "DMS removal" })).toBeVisible();
    await inspect(page, info, "document-remove-failed");
    await expect(page.locator(".cq-doc-name")).toContainText("PAN-card-revised.png");
    page.once("dialog", d => d.accept());
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(page.locator(".cq-doc-name")).toHaveCount(0);
    expect(operations.map(o => o.p)).toEqual(["/customer-documents/upload", "/customer-documents/replace", "/customer-documents/remove", "/customer-documents/remove"]);
    expect(api.errors).toEqual([]);
  });

  test(`${width}px: saved table layout can be created, edited, restored after reload and deleted after confirmation`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    const api = await installCatalog(page);
    await page.goto("/visual-catalog?case=table-layout");
    await page.getByRole("button", { name: "Save Layout", exact: true }).click();
    await page.getByRole("textbox", { name: "Layout name", exact: true }).fill("Regression view");
    await page.getByRole("textbox", { name: "Layout description", exact: true }).fill("Saved view checked by browser regression");
    await page.getByRole("dialog").getByRole("button", { name: "Save Layout", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("combobox", { name: "Saved layout", exact: true })).toHaveValue("Regression view");
    await page.getByRole("button", { name: "Change Layout", exact: true }).click();
    await inspect(page, info, "layout-edit");
    await page.getByRole("dialog").getByRole("button", { name: "Apply", exact: true }).click();
    await page.getByRole("button", { name: "Delete layout", exact: true }).click();
    await inspect(page, info, "layout-delete-confirm");
    await page.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByRole("combobox", { name: "Saved layout", exact: true })).toHaveValue("Regression view");
    await page.getByRole("button", { name: "Delete layout", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete layout", exact: true }).click();
    await expect(page.getByRole("combobox", { name: "Saved layout", exact: true })).toHaveValue("");
    await page.reload();
    await expect(page.getByRole("combobox", { name: "Saved layout", exact: true })).toHaveValue("");
    expect(Object.values(api.tables).every(t => t.layouts.length === 0)).toBe(true);
    expect(api.errors).toEqual([]);
    expect(api.blocked).toEqual([]);
  });
}
