import test from "node:test";
import assert from "node:assert/strict";
import { emailCopy } from "../server/integrations/approval-mail.mjs";
import { PORTAL_LOGO_BASE64 } from "../server/integrations/portal-logo.mjs";
import { limitAlertEmail } from "../server/services/limit-alert-email.mjs";

/* The portal's copy of an email shows the LAS logo as a small inline data: image; any other cid: image still goes. */
const LAS = `<p>Hi</p><img src="cid:las-logo" width="26" height="41" alt="LAS Central" style="display:block;border:0;"><p>Bye</p>`;

test("the logo constant is a small PNG", () => {
  const bytes = Buffer.from(PORTAL_LOGO_BASE64, "base64");
  assert.deepEqual([...bytes.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  assert.equal(bytes.readUInt32BE(16), 52);
  assert.equal(bytes.readUInt32BE(20), 82);
  assert.ok(bytes.length < 6000);
});

test("emailCopy: cid:las-logo becomes the inline logo, with its size attributes kept; no cid: is left", () => {
  const { body } = emailCopy(LAS, "s");
  assert.match(body, /src="data:image\/png;base64,/);
  assert.ok(body.includes(PORTAL_LOGO_BASE64));
  assert.doesNotMatch(body, /cid:/);
  assert.match(body, /width="26" height="41"/);
});

test("emailCopy: another cid image is removed, html without an image is unchanged", () => {
  assert.equal(emailCopy(`<p>a</p><img src="cid:other" width="5"><p>b</p>`, "s").body, "<p>a</p><p>b</p>");
  assert.equal(emailCopy("<p>no image</p>", "s").body, "<p>no image</p>");
  assert.equal(emailCopy(undefined, "s").body, "");
});

test("the limit alert's portal copy carries the logo", () => {
  const d = { customerName: "Osprey", sanctionNo: "100091", facilityId: "100091", sanctionAmount: 1000000, outstanding: 1000000, window: [{ date: "2026-11-02", updatedMaxLoan: 1 }, { date: "2026-11-03", updatedMaxLoan: 2 }, { date: "2026-11-04", updatedMaxLoan: 3 }], companyName: "FS", contactDetails: "x" };
  const message = limitAlertEmail(d);
  assert.match(message.html, /src="cid:las-logo"/);
  const { body } = emailCopy(message.html, "s", message.attachments || []);
  assert.match(body, /src="data:image\/png;base64,/);
  assert.doesNotMatch(body, /cid:/);
});
