import { test, expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { MODAL_CASES } from "./fixtures/modalCases.mjs";
import { installCatalog, openCatalogCase } from "./catalog-support.mjs";

import { readability } from "./readability.mjs";

test.describe.configure({ mode: "parallel" });

for (const [width, theme] of [[1366, "light"], [1920, "light"], [768, "light"], [390, "light"], [1366, "dark"]]) {
  test(`${width}px ${theme}: every modal family with realistic populated records`, async ({ page }, info) => {
    test.setTimeout(240000);
    await page.setViewportSize({ width, height: 1000 });
    const { fixture, errors, blocked } = await installCatalog(page, { theme });
    const findings = [], surfaces = [];
    async function inspect(name) {
      const record = { name, viewport: width, theme, ...await page.evaluate(readability) };
      surfaces.push(record);
      const unnecessaryWraps = width >= 1180 ? record.wrapped.filter(w => w.tag === "DD" && w.text.length <= 85 && !/address|remarks|reference|reason|period|description/i.test(w.label)) : [];
      if (record.overflow || record.clipped.length || unnecessaryWraps.length || (width >= 1180 && record.scrolls.length)) findings.push({ ...record, unnecessaryWraps });
    }
    for (const name of MODAL_CASES.filter(name => !process.env.LAS_VISUAL_CASE || process.env.LAS_VISUAL_CASE.split(",").includes(name))) {
      const firstError = errors.length;
      try {
        await page.goto(`/visual-catalog?case=${name}`);
        await openCatalogCase(page, name);
        if (name === "table-layout") await page.getByRole("button", { name: "Change Layout", exact: true }).click();
        if (name === "layout-save") await page.getByRole("button", { name: "Save Layout", exact: true }).click();
        if (name === "onboarding-discard") await page.getByRole("dialog").getByRole("button", { name: "Close dialog", exact: true }).click();
        if (name === "kpi-drill") await page.getByRole("button", { name: "View data for Sanctioned facilities", exact: true }).click();
        if (name === "sanction-memo") await page.getByRole("button", { name: /Sanction memo/i }).click();
        await expect(page.getByRole("dialog").last()).toBeVisible({ timeout: 5000 });
        await expect(page.getByRole("dialog").last().locator(".loader")).toHaveCount(0, { timeout: 10000 });
        if (name === "trm-deal") await expect(page.getByRole("tab", { name: "Structure", exact: true })).toBeVisible();
        if (name === "drawdown-approval") await expect(page.getByRole("dialog").last()).toContainText("12.5%");
        if (name === "edit-application") await expect(page.getByRole("textbox", { name: "Collateral value, line 1", exact: true })).toHaveValue("1,000");
        if (name === "portal-record") await expect(page.getByRole("dialog").last()).toContainText("Infrastructure Commercial Bank Limited");
        if (name === "invoice-detail") {
          const dialog = page.getByRole("dialog").last();
          await expect(dialog.getByRole("heading", { name: "Flows and amounts", exact: true })).toBeVisible();
          await expect(dialog.getByRole("heading", { name: "Tax, calculation and posting", exact: true })).toBeVisible();
          await expect(dialog.getByRole("columnheader", { name: "CGST (₹)", exact: true })).toBeVisible();
          await expect(dialog.getByRole("columnheader", { name: "FI Document", exact: true })).toBeVisible();
          await expect(dialog.locator("tbody").first()).toContainText("15,00,000.00");
          await expect(dialog.locator("tbody").last()).toContainText("1,35,000.00");
        }
        await page.evaluate(() => document.fonts.ready);
        await inspect(name);
        const shot = info.outputPath(`${name}.png`);
        await page.getByRole("dialog").last().screenshot({ path: shot, timeout: 6000 });
        // Every sub-tab is another visual state, not just the initially selected one.
        const tabs = page.getByRole("dialog").last().locator('[role="tab"], .tabs > button');
        const tabNames = await tabs.allTextContents();
        for (let i = 1; i < tabNames.length; i++) {
          await tabs.nth(i).click();
          await inspect(`${name}/${tabNames[i]}`);
          await page.getByRole("dialog").last().screenshot({ path: info.outputPath(`${name}-tab-${i}.png`), timeout: 6000 });
        }
      } catch (e) { findings.push({ name, width, error: e.message.slice(0, 1800), pageErrors: errors.slice(firstError) }); }
    }
    await writeFile(info.outputPath("readability.json"), JSON.stringify({ surfaces, findings, errors }, null, 2));
    console.log("VISUAL REVIEW", JSON.stringify({ width, checked: surfaces.length, findings, errors }));
    expect(findings).toEqual([]);
    expect(errors).toEqual([]);
    expect(blocked).toEqual([]);
  });
}
