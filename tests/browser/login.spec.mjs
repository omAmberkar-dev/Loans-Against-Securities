import { test, expect } from "@playwright/test";
import { workflowWorkspace } from "./workflow-workspace.mjs";

for (const width of [390, 768, 1366, 1920]) {
  for (const theme of ["light", "dark"]) {
    test(`${width}px ${theme}: sign-out reaches a readable login and invalid fields never send a request`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.addInitScript(theme => localStorage.setItem("las-theme", theme), theme);
      const ws = workflowWorkspace(), requests = [];
      await ws.attach(page);
      await page.route("**/api/logout", route => route.fulfill({ json: { ok: true } }));
      await page.route("**/api/login", route => {
        requests.push(route.request().postDataJSON());
        return route.fulfill({ status: 401, json: { error: "Isolated login service" } });
      });
      await page.getByRole("button", { name: /^Account menu for / }).click();
      await page.getByRole("menuitem", { name: "Logout", exact: true }).click();
      const login = page.locator(".login-card"), user = login.locator('[data-field="username"] input');
      const password = login.locator('[data-field="password"] input');
      await expect(login.getByRole("heading", { name: "Welcome back", exact: true })).toBeVisible();
      await user.fill("");
      await login.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(login.getByRole("alert")).toContainText("Enter your username");
      await user.fill("maker");
      await login.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(login.getByRole("alert")).toContainText("Enter your password");
      await password.fill("isolated-test-password");
      await login.getByRole("button", { name: "Show password", exact: true }).click();
      await expect(password).toHaveAttribute("type", "text");
      await login.getByRole("button", { name: "Hide password", exact: true }).click();
      await expect(password).toHaveAttribute("type", "password");
      await login.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(login.getByRole("alert")).toContainText("Enter the captcha code");
      await login.getByRole("textbox", { name: "Captcha code", exact: true }).fill("!!!!!");
      await login.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(login.getByRole("alert")).toContainText("captcha code does not match");
      await expect(password).toHaveValue("isolated-test-password");
      expect(requests).toEqual([]);
      expect(ws.errors).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThan(3);
      for (const field of await login.locator("input,button").all()) {
        const rect = await field.boundingBox();
        if (rect) { expect(rect.x).toBeGreaterThanOrEqual(0); expect(rect.x + rect.width).toBeLessThanOrEqual(width + 1); }
      }
      await page.screenshot({ path: info.outputPath("login-validation.png"), fullPage: true });
    });
  }
}
