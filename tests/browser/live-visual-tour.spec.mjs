import { test, expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { NAV } from "../../src/layout/navigation.js";
import { readability } from "./readability.mjs";

test.skip(process.env.LAS_LIVE_SAP_UI !== "1", "Live screen review is explicitly opt-in and read-only.");
test.use({ baseURL: "http://127.0.0.1:3016", trace: "off" });

test("live screen tour: every page, its tab groups and available record popups", async ({ page, request }, info) => {
  test.setTimeout(300000);
  const response = await request.post("http://127.0.0.1:3017/api/login", { headers: { Origin: "http://127.0.0.1:3016" }, data: { username: "admin", password: process.env.LAS_DEMO_PASSWORD || "LasDemo!2026" } });
  expect(response.ok()).toBeTruthy();
  const { token } = await response.json();
  await page.addInitScript(token => sessionStorage.setItem("las-session-token", token), token);
  await page.route("**/*", route => {
    const r = route.request(), u = new URL(r.url());
    if (r.method() === "POST" && u.port === "3017" && u.pathname === "/api/collateral-monitoring/live-value") return route.continue();
    return ["GET", "HEAD", "OPTIONS"].includes(r.method()) ? route.continue() : route.fulfill({ status: 409, json: { error: "Visual review: live writes disabled" } });
  });
  const surfaces = [], errors = [], failures = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.setViewportSize({ width: 1366, height: 1000 });
  async function capture(name) {
    const open = await page.getByRole("dialog").count();
    const metrics = open ? await page.evaluate(readability) : await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > innerWidth + 2, title: document.querySelector("h1")?.textContent }));
    surfaces.push({ name, ...metrics });
    if (metrics.overflow || metrics.clipped?.length) failures.push({ name, ...metrics });
    await page.screenshot({ path: info.outputPath(`${String(surfaces.length).padStart(3, "0")}-${name.replace(/[^a-z0-9]+/gi, "-")}.png`), fullPage: !open });
  }
  async function close() {
    for (let i = 0; i < 4 && await page.getByRole("dialog").count(); i++) {
      const top = page.getByRole("dialog").last();
      await top.getByRole("button", { name: /^(Close dialog|Close|Cancel)$/ }).first().click();
    }
  }
  await page.goto("/#overview");
  await expect(page.locator(".content")).toBeVisible({ timeout: 150000 });
  for (const [id, label] of NAV) {
    await page.goto(`/#${id}`);
    await expect(page.locator(".sidebar nav button.active")).toContainText(label);
    await expect(page.locator(".content .loader")).toHaveCount(0, { timeout: 30000 });
    await capture(id);
    // Sample each distinct linked column, rather than repeatedly opening one record type.
    const columns = await page.locator(".content tbody button.table-link").evaluateAll(els => [...new Set(els.map(el => el.closest("td")?.cellIndex))].filter(Number.isInteger).slice(0, 4));
    for (const col of columns) {
      const link = page.locator(`.content tbody td:nth-child(${col + 1}) button.table-link:visible`).first();
      if (!await link.count()) continue;
      await link.click();
      if (await page.getByRole("dialog").count()) {
        await expect(page.getByRole("dialog").last().locator(".loader")).toHaveCount(0, { timeout: 30000 });
        await capture(`${id}-record-column-${col}`);
        await close();
      }
    }
    const groups = await page.locator(".content .tabs").count();
    for (let g = 0; g < groups; g++) {
      const group = page.locator(".content .tabs").nth(g);
      const count = await group.locator(":scope > button").count();
      for (let t = 0; t < count; t++) {
        const button = group.locator(":scope > button").nth(t);
        if (!await button.isVisible() || !await button.isEnabled()) continue;
        const title = (await button.innerText()).trim();
        await button.click();
        await expect(page.locator(".content .loader")).toHaveCount(0, { timeout: 30000 });
        await capture(`${id}-group-${g}-${title}`);
      }
    }
  }
  await writeFile(info.outputPath("screen-tour.json"), JSON.stringify({ surfaces, errors, failures }, null, 2));
  console.log("LIVE SCREEN TOUR", JSON.stringify({ views: surfaces.length, errors, failures }));
  expect(failures).toEqual([]);
  expect(errors).toEqual([]);
});
