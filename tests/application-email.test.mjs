import test from "node:test";
import assert from "node:assert/strict";
import { applicationReturnedEmail } from "../server/services/customer-emails.mjs";

test("application return email includes the checker reason and maker review link safely", () => {
  const email = applicationReturnedEmail({
    requestId: "10000004",
    customerName: "<Acme & Co>",
    returnedBy: "checker",
    reason: "<Attach the valuation>",
    reviewUrl: "http://localhost/#applications",
  });

  assert.match(email.subject, /10000004 returned for correction/);
  assert.match(email.text, /Remarks: <Attach the valuation>/);
  assert.match(email.text, /Open applications: http:\/\/localhost\/#applications/);
  assert.match(email.html, /&lt;Acme &amp; Co&gt;/);
  assert.match(email.html, /&lt;Attach the valuation&gt;/);
  assert.doesNotMatch(email.html, /<Attach the valuation>/);
});
