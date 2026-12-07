import test from "node:test";
import assert from "node:assert/strict";
import { eventsOfCommand, announce } from "../server/integrations/portal-events.mjs";

/*
 * A receipt's command reaches the portal: the receipt's notice is built from the command's state (eventsOfCommand) and pushed to the
 * customer's portal id (announce). Here the portal is a fake that records what it is sent, so the test checks the notice's shape and
 * that one command gives one push, without any network.
 */
process.env.PORTAL_MEMO_SAP = "off"; // the SAP write (T033/T034) is tested in notice-store tests, not here
const RECEIPT = { id: "R-1", srNo: "30000005", companyCode: "1000", customerCode: "100", amount: 5000, currency: "INR", utrNo: "UTR1", sanctionNo: "0000000009", disbursementNo: "700001", status: "approved" };
const S = { receipts: [RECEIPT] };

function fakePortal() {
  const sent = [];
  return { sent, notify: async (body) => (sent.push(body), { pushed: true }), resolve: async () => "84" };
}

test("a receipt approved: one receipt notice, pushed to the customer's portal id with its source key", async () => {
  const portal = fakePortal();
  const events = eventsOfCommand({ action: "receiptApprove", s: S, pre: { receiptDecision: { srNo: "30000005" } }, payload: { id: "R-1" }, by: "checker1" });
  assert.equal(events.length, 1);
  assert.equal(events[0].partner, "100");
  const out = await announce(events[0].partner, events[0].notices, portal);
  assert.deepEqual(out, { notices: [{ pushed: true }] });
  assert.equal(portal.sent.length, 1);
  const [n] = portal.sent;
  assert.equal(n.portal_id, "84");
  assert.equal(n.type, "receipt");
  assert.match(n.source_key, /^receipt:1000-30000005:approved$/);
  assert.match(n.summary, /Receipt 30000005 for/);
  assert.equal(n.sanction_no, "9");
  assert.equal(n.sent_by, "checker1");
});

test("a receipt submitted: its notice is pushed once per receipt, each with its own source key", async () => {
  const portal = fakePortal();
  const two = { receipts: [RECEIPT, { ...RECEIPT, id: "R-2", srNo: "30000006" }] };
  const events = eventsOfCommand({ action: "receiptSubmit", s: two, pre: { receipts: [{ srNo: "30000005", companyCode: "1000" }, { srNo: "30000006", companyCode: "1000" }] }, payload: {}, by: "maker1" });
  const out = await announce(events[0].partner, events[0].notices, portal);
  assert.deepEqual(out, { notices: [{ pushed: true }, { pushed: true }] });
  assert.deepEqual(portal.sent.map((n) => n.source_key.split(":")[1]), ["1000-30000005", "1000-30000006"]);
});

test("a receipt of a customer who is not a portal customer is skipped, with no push", async () => {
  const portal = fakePortal();
  portal.resolve = async () => null;
  const events = eventsOfCommand({ action: "receiptApprove", s: S, pre: { receiptDecision: { srNo: "30000005" } }, payload: { id: "R-1" }, by: "checker1" });
  const out = await announce(events[0].partner, events[0].notices, portal);
  assert.deepEqual(out, { skipped: "not a portal customer" });
  assert.equal(portal.sent.length, 0);
});
