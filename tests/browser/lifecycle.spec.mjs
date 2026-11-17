import { test, expect } from "@playwright/test";
import { workflowWorkspace } from "./workflow-workspace.mjs";

for (const width of [390, 768, 1366, 1920]) {
  test(`${width}px: lifecycle filters stages, opens records and reaches work queues`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const ws = workflowWorkspace();
    await ws.attach(page, "admin");
    await page.goto("/#lifecycle");
    const phases = page.getByRole("group", {
      name: "Lifecycle phases",
      exact: true,
    });
    const register = page.locator(".lifecycle-register");
    await expect(phases.locator(".lifecycle-phase-select")).toHaveCount(4);
    await expect(register.locator(".table-count")).toHaveText(
      `${ws.state.proposals.length} Records`,
    );
    await expect(page.locator(".lifecycle-stage-heading")).toHaveCount(0);
    const phaseRows = await phases
      .locator(".lifecycle-phase")
      .evaluateAll((cards) => {
        const rows = new Map();
        for (const card of cards) {
          const key = Math.round(card.getBoundingClientRect().top);
          const positions = rows.get(key) || [];
          positions.push(
            card.querySelector(".lifecycle-share").getBoundingClientRect().top,
          );
          rows.set(key, positions);
        }
        return [...rows.values()];
      });
    for (const row of phaseRows)
      expect(Math.max(...row) - Math.min(...row)).toBeLessThan(2);
    if (width >= 1366) {
      // The register should be reachable on the initial screen, not below tall empty cards.
      expect((await register.boundingBox()).y).toBeLessThan(650);
    }
    await page.screenshot({
      path: info.outputPath("lifecycle-all.png"),
      fullPage: true,
    });
    const sanction = phases.getByRole("button", {
      name: /^Sanction & security,/,
    });
    await sanction.focus();
    await page.keyboard.press("Enter");
    await expect(sanction).toHaveAttribute("aria-pressed", "true");
    const stages = page.getByRole("group", {
      name: "Sanction & security stages",
      exact: true,
    });
    await expect(stages).toBeVisible();
    await expect(register.locator(".table-count")).toHaveText(
      `${ws.state.proposals.filter((p) => [30, 31, 40, 50, 60].includes(p.stage)).length} Records`,
    );
    await stages.getByRole("button", { name: /^Fee collection:/ }).click();
    await expect(register.locator(".table-count")).toHaveText(
      `${ws.state.proposals.filter((p) => p.stage === 31 && !p.returned).length} Records`,
    );
    await expect(
      register.getByRole("heading", {
        name: "Fee collection applications",
        exact: true,
      }),
    ).toBeVisible();
    await stages.getByRole("button", { name: /^All stages/ }).click();
    await expect(
      stages.getByRole("button", { name: /^All stages/ }),
    ).toHaveAttribute("aria-pressed", "true");
    await page.screenshot({
      path: info.outputPath("lifecycle-stage-filters.png"),
      fullPage: true,
    });
    await register.getByRole("button", { name: "Clear phase filter" }).click();
    await expect(register.locator(".table-count")).toHaveText(
      `${ws.state.proposals.length} Records`,
    );
    await page
      .getByRole("button", { name: /applications? waiting on you; show them/ })
      .click();
    await expect(
      register.getByRole("button", { name: /^Waiting on you/ }),
    ).toHaveClass("active");
    await register
      .getByRole("button", { name: "Review", exact: true })
      .first()
      .click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await phases
      .getByRole("button", { name: "Open origination", exact: true })
      .click();
    await expect(page).toHaveURL(/#proposals$/);
    await expect(page.locator(".page-heading h1")).toContainText(
      "Applications",
    );
    expect(ws.calls).toEqual([]);
    expect(ws.unexpected).toEqual([]);
    expect(ws.errors).toEqual([]);
  });
}

test("auditor lifecycle keeps phase filters and hides role-specific actions", async ({
  page,
}) => {
  const ws = workflowWorkspace();
  await ws.attach(page, "auditor");
  await page.goto("/#lifecycle");
  await expect(page.locator(".lifecycle-totals dt")).toHaveCount(3);
  await expect(page.locator(".lifecycle-register > .tabs")).toHaveCount(0);
  await expect(
    page
      .locator(".lifecycle-register")
      .getByRole("button", { name: "Review", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: /^Disbursement,/ }).click();
  await expect(
    page.getByRole("group", { name: "Disbursement stages", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: /Drawdown requests pending:.*Open the queue/ })
    .click();
  await expect(page).toHaveURL(/#loans$/);
  expect(ws.calls).toEqual([]);
  expect(ws.unexpected).toEqual([]);
  expect(ws.errors).toEqual([]);
});
