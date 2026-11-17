import { test, expect } from "@playwright/test";
import { command } from "../../server/services/index.mjs";
import { workflowWorkspace } from "./workflow-workspace.mjs";
import { auditSurface } from "./layoutAudit.mjs";

async function pick(page, field, value) {
  await page.locator(`[data-field="${field}"] [role=combobox]`).click();
  await page.locator(`[role=option][data-value="${value}"]`).click();
}
for (const width of [390, 1366]) {
  test(`${width}px: customer onboarding verifies contacts, validates bank details and retries only the failed document`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const ws = workflowWorkspace();
    await ws.attach(page);
    const submitted = [], uploads = [];
    const verified = new Set();
    let uploadFails = true, badOtp = true;
    await page.route("**/api/**", async (route) => {
      const url = new URL(route.request().url()), path = url.pathname.replace(/^\/api/, "");
      if (!url.pathname.startsWith("/api/")) return route.fallback();
      const json = (body, status = 200) => route.fulfill({ status, json: body });
      const m = path.match(/^\/vendor-request\/(email|phone)-verification\/(send|verify-otp|status)$/);
      if (m) {
        const [, kind, action] = m;
        if (action === "send") return json({ success: true, verification_id: kind, resend_available_at: new Date(Date.now() + 60000).toISOString() });
        if (action === "status") return json({ success: true, status: verified.has(kind) ? "verified" : "pending", email: "browser.customer@example.test" });
        if (kind === "email" && badOtp) { badOtp = false; return json({ error: "That code is incorrect.", status: "pending", attempts_remaining: 4 }, 400); }
        verified.add(kind);
        return json({ success: true, status: "verified" });
      }
      if (path === "/verification") return json({ verified: true, message: "Verified against the isolated test record.", fill: {} });
      if (path === "/customer-documents/types") return json({ types: [{ code: "D01", label: "PAN card", required: true, max: 1 }, { code: "D02", label: "Aadhaar card", required: true, max: 1 }] });
      if (path === "/vendor-request/submit") {
        const b = route.request().postDataJSON();
        submitted.push(b);
        try {
          const result = command(ws.state, { username: "maker", role: "maker" }, "customerRequestSubmit", b);
          return json({ requestId: result.id, requestNumber: result.id, submittedAt: new Date().toISOString(), message: "Customer request saved for checker approval." }, 201);
        } catch (e) { return json({ error: e.message, field: e.field }, e.status || 400); }
      }
      if (path === "/customer-documents/upload") {
        const b = route.request().postDataJSON();
        uploads.push(b);
        if (uploadFails) { uploadFails = false; return json({ error: "SAP DMS temporarily unavailable" }, 503); }
        return json({ record: { docNumber: "DOC00001", docType: b.docType, fileName: b.fileName, size: b.size } });
      }
      return route.fallback();
    });
    await page.goto("/#customers");
    await page.getByRole("button", { name: /Add New Customer/ }).click();
    const dialog = page.getByRole("dialog", { name: "Request customer account", exact: true });
    await expect(dialog.getByRole("button", { name: "Continue", exact: true })).toBeDisabled();
    await page.locator("#vendorEmail").fill("browser.customer@example.test");
    await page.getByRole("button", { name: "Send a verification code to this email address", exact: true }).click();
    const emailCode = page.getByRole("textbox", { name: "6-digit verification code", exact: true });
    await emailCode.fill("111111");
    await dialog.getByRole("button", { name: "Confirm code", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("4 attempts left");
    await emailCode.fill("222222");
    await dialog.getByRole("button", { name: "Confirm code", exact: true }).click();
    await expect(emailCode).toHaveCount(0);
    await page.locator("#vendorPhone").fill("9876543210");
    await page.getByRole("button", { name: "Send a verification code to this number on WhatsApp", exact: true }).click();
    await page.getByRole("textbox", { name: "6-digit WhatsApp code", exact: true }).fill("222222");
    await dialog.getByRole("button", { name: "Confirm code", exact: true }).click();
    await expect(page.locator("#vendorPhone")).toHaveAttribute("readonly", "");
    await pick(page, "vendorType", "Organization");
    await page.locator("#gstin").fill("29AAACH7409R1ZX");
    await page.getByRole("button", { name: "Verify GSTIN", exact: true }).click();
    await expect(page.locator('[data-field="pan"] .vr-verified')).toBeVisible();
    await page.locator("#vendorLegalName").fill("Browser Test Infrastructure Limited");
    await page.locator("#yearEstablished").fill("2014");
    await page.locator("#registrationNumber").fill("U12345MH2014PTC123456");
    await page.locator("#cin").fill("U12345MH2014PTC123456");
    await dialog.screenshot({ path: info.outputPath("onboarding-customer.png") });
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    await page.locator("#registeredAddress1").fill("Plot 12, Test Industrial Estate");
    await page.locator("#registeredPostalCode").fill("400093");
    await page.locator("#registeredCity").fill("Mumbai");
    await pick(page, "registeredState", "Maharashtra");
    await dialog.screenshot({ path: info.outputPath("onboarding-address.png") });
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    for (const [id, value] of Object.entries({ accountHolderName: "Browser Test Infrastructure Limited", bankName: "Test Bank", ifsc: "HDFC0001234", accountNumber: "123456789012", confirmAccountNumber: "123456789013", branchName: "Test Branch" })) await page.locator(`#${id}`).fill(value);
    await dialog.getByRole("button", { name: "Review request", exact: true }).click();
    await expect(dialog.getByRole("alert").filter({ hasText: /match/i }).last()).toBeVisible();
    await page.locator("#confirmAccountNumber").fill("123456789012");
    await dialog.screenshot({ path: info.outputPath("onboarding-bank.png") });
    await dialog.getByRole("button", { name: "Review request", exact: true }).click();
    await expect(dialog.getByRole("alert").filter({ hasText: "PAN card" }).last()).toBeVisible();
    await page.locator('[data-type="D01"] input[type=file]').setInputFiles({ name: "browser-pan.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\nIsolated UI test document\n%%EOF") });
    await dialog.getByRole("button", { name: "Review request", exact: true }).click();
    await expect(dialog).toContainText("Confirm declarations");
    await dialog.screenshot({ path: info.outputPath("onboarding-review.png") });
    await expect(dialog).not.toContainText("123456789012");
    await dialog.getByRole("checkbox", { name: "The provided information is accurate.", exact: true }).check();
    await dialog.getByRole("checkbox", { name: /I agree to the customer onboarding terms and policies/ }).click();
    const terms = page.getByRole("dialog", { name: "Terms and policies", exact: true });
    await terms.screenshot({ path: info.outputPath("onboarding-terms.png") });
    await expect(terms.getByRole("button", { name: "Scroll to continue", exact: true })).toBeDisabled();
    await terms.locator(".vr-terms").evaluate((el) => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event("scroll")); });
    await terms.getByRole("button", { name: "Yes, I agree", exact: true }).click();
    expect((await page.evaluate(auditSurface)).fontIssues).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(2);
    await dialog.getByRole("button", { name: "Send request", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText("Request sent");
    await expect(page.getByRole("alert")).toContainText("SAP DMS temporarily unavailable");
    expect(submitted).toHaveLength(1);
    expect(submitted[0].values).not.toHaveProperty("confirmAccountNumber");
    expect(submitted[0].documents.D01[0].name).toBe("browser-pan.pdf");
    expect(ws.state.customerRequests.filter((r) => r.email === "browser.customer@example.test")).toHaveLength(1);
    await page.getByRole("button", { name: "Retry failed uploads", exact: true }).click();
    await expect(page.getByRole("dialog")).toContainText("1 document change was saved in SAP");
    expect(submitted).toHaveLength(1);
    expect(uploads).toHaveLength(2);
    await page.getByRole("button", { name: "Back to customers", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(ws.errors).toEqual([]);
    expect(ws.unexpected).toEqual([]);
  });
}
