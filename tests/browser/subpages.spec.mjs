import { test, expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { workflowWorkspace } from "./workflow-workspace.mjs";
import { auditSurface } from "./layoutAudit.mjs";

async function capture(page, info, name, states) {
  await expect(page.locator(".content .loader")).toHaveCount(0);
  await expect(page.locator(".page-error,.global-error")).toHaveCount(0);
  const layout = await page.evaluate(auditSurface);
  expect(layout.fontIssues).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThan(3);
  states.push({ name, ...layout });
  await page.screenshot({ path: info.outputPath(`${states.length}-${name.replace(/[^a-z0-9]+/gi, "-")}.png`), fullPage: true });
}

for (const width of [390, 768, 1366, 1920]) {
  for (const theme of ["light", "dark"]) {
    test(`${width}px ${theme}: every master-data reference view renders with readable tables`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript(theme => localStorage.setItem("las-theme", theme), theme);
      const ws = workflowWorkspace(), states = [];
      await ws.attach(page, "admin");
      await page.goto("/#masterdata");
      const nav = page.getByRole("navigation", { name: "Master data", exact: true });
      const views = await nav.getByRole("button").allTextContents();
      expect(views).toHaveLength(13);
      for (const label of views) {
        await nav.getByRole("button", { name: label, exact: true }).click();
        await expect(page.locator(".report-body .panel h3")).not.toBeEmpty();
        await capture(page, info, label, states);
      }
      await writeFile(info.outputPath("subpages.json"), JSON.stringify({ width, theme, states, errors: ws.errors }, null, 2));
      expect(ws.errors).toEqual([]);
      expect(ws.unexpected).toEqual([]);
    });
  }
}

for (const width of [390, 1366]) {
  test(`${width}px: checker loan and receipt queues render every visible status tab`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    const ws = workflowWorkspace(), states = [];
    await ws.attach(page, "checker");
    for (const route of ["loans", "collections"]) {
      await page.goto(`/#${route}`);
      if (route === "loans") await page.getByRole("button", { name: /^Approval queue/ }).click();
      await expect(page.locator(".content .loader")).toHaveCount(0);
      const group = page.locator(route === "loans" ? ".content .panel > .tabs.sub" : ".rc-workflow > .tabs");
      const tabs = await group.locator(":scope > button").allTextContents();
      expect(tabs).toHaveLength(route === "loans" ? 5 : 2);
      for (const label of tabs) {
        await group.getByRole("button", { name: label, exact: true }).click();
        await capture(page, info, `${route}-${label}`, states);
      }
    }
    await writeFile(info.outputPath("subpages.json"), JSON.stringify({ width, states, errors: ws.errors }, null, 2));
    expect(ws.errors).toEqual([]);
    expect(ws.unexpected).toEqual([]);
  });
}
