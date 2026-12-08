import test from "node:test";
import assert from "node:assert/strict";
import { assertNotWithCustomer, checkedPushback, deps, pushbackToCustomer, resubmitPortalLoanApplication, resubmittedFromSap } from "../server/integrations/portal-loan-pushback.mjs";
import { appOf } from "../server/integrations/portal-loan-applications.mjs";

/*
 * Pushback to Customer on a portal loan application (integrations/portal-loan-pushback.mjs): sent to the portal, recorded only once the
 * portal confirms, held against the checker's own moves while it is with the customer, and taken back when the customer resubmits.
 * SAP and the portal are doubles; nothing here reads SAP or sends anything.
 */
const KEY = "9990-10000254";
const MAKER = { username: "maker1", role: "maker" };
const CHECKER = { username: "checker1", role: "checker" };
const ORIGIN = { portalId: "84", submittedAt: "2026-11-20T05:00:00.000Z", purpose: "Working capital", collateral: [], remarks: "", requestedAmount: 500000, tenureMonths: 12 };
const ROW = { Status: "01", Currency: "INR", RequestedAmount: 500000, StartDate: "2026-12-01", EndDate: "2027-12-01", SanctionNo: "" };

/* A fresh set of doubles: the origin store in memory, the portal answering as told. */
function world({ origin = ORIGIN, row = ROW, answer = { pushed: true }, connected = true } = {}) {
  const store = { [KEY]: origin };
  const w = { store, pushed: [], saved: [], patched: [], cleared: [], created: [], sap: false, roundNo: 1, createFails: null, invalidated: 0, answer, row, connected, fail: null, patchFails: null };
  Object.assign(deps, {
    sapPath: () => w.sap,
    closeOpenRound: async (type, key) => (w.closed = [...(w.closed || []), [type, key]], null),
    closeCustomerRound: async (type, key) => (w.answered = [...(w.answered || []), [type, key]], null),
    createReturn: async (input) => {
      w.created.push(input);
      if (w.createFails) throw w.createFails;
      return { roundNo: w.roundNo };
    },
    readOrigins: () => store,
    recordOrigin: async (key, o) => {
      if (w.recordFails) throw new Error("disk full");
      w.saved.push(o);
      store[key] = o;
    },
    readRow: async () => w.row,
    patchRow: async (cc, sr, fields) => {
      if (w.patchFails) throw w.patchFails;
      w.patched.push({ cc, sr, fields });
    },
    remarksProperty: () => "Remarks",
    clearSent: async (id, by) => w.cleared.push([id, by]),
    invalidate: () => w.invalidated++,
    push: async (body) => {
      w.pushed.push(body);
      if (w.fail) throw w.fail;
      return w.answer;
    },
    connected: () => w.connected,
    now: () => "2026-11-25T06:00:00.000Z",
  });
  return w;
}
const body = (o = {}) => ({ id: "9990/10000254", remarks: "The loan amount is not what the securities support.", items: [{ field_key: "requestedAmount", remark: "Lower it" }], ...o });
const refused = async (fn, status, re) => {
  const e = await fn().then(() => null, (x) => x);
  assert.ok(e, "expected a refusal");
  assert.equal(e.status, status, e.message);
  if (re) assert.match(e.message, re);
};

test("a maker's pushback goes to the portal with the remarks and the fields, then is recorded with its audit trail", async () => {
  const w = world();
  const out = await pushbackToCustomer(MAKER, body());
  assert.deepEqual([out.ok, out.id, out.status, out.round, out.portalReply], [true, "9990/10000254", "Returned to Customer", 1, "pushed"]);
  assert.equal(w.pushed.length, 1);
  const n = w.pushed[0];
  assert.equal(n.portal_id, "84");
  assert.equal(n.type, "sanction");
  assert.equal(n.source_key, "sanction:9990-10000254:returned-to-customer:r1");
  assert.equal(n.application_ref, KEY);
  assert.match(n.subject, /^Loan application 10000254 returned for your correction$/);
  assert.match(n.body, /Remarks: The loan amount is not what the securities support\./);
  assert.match(n.body, /- Loan amount: Lower it/);
  assert.deepEqual(n.pushback, { round: 1, remarks: "The loan amount is not what the securities support.", returned_at: "2026-11-25T06:00:00.000Z", items: [{ field_key: "requestedAmount", label: "Loan amount", remark: "Lower it" }] });
  // The words the customer reads never name a LAS user.
  assert.doesNotMatch([n.subject, n.summary, n.body].join("\n"), /maker1/);
  // Recorded after the portal's confirmation: who, when, what, the portal's answer; the T001 row untouched.
  const saved = w.saved[0].pushback;
  assert.deepEqual([saved.status, saved.round, saved.returnedBy, saved.returnedByRole, saved.returnedAt, saved.portalReply], ["Returned to Customer", 1, "maker1", "maker", "2026-11-25T06:00:00.000Z", "pushed"]);
  assert.deepEqual(saved.history.map((h) => [h.action, h.by, h.role, h.remarks]), [["Returned to customer", "maker1", "maker", "The loan amount is not what the securities support."]]);
  // The T001 row moves to Reversed (04) with the remarks as its return reason; it leaves the checker's queue; the lists are read again.
  assert.deepEqual(w.patched, [{ cc: "9990", sr: "10000254", fields: { Status: "04", Remarks: "The loan amount is not what the securities support." } }]);
  assert.deepEqual(w.cleared, [["9990/10000254", "maker1"]]);
  assert.equal(w.invalidated, 1);
});

test("one step back: the checker cannot send it to the customer; a second pushback while it is with the customer is refused", async () => {
  const w = world();
  await refused(() => pushbackToCustomer(CHECKER, body({ items: [] })), 403, /only the maker returns/);
  await pushbackToCustomer(MAKER, body({ items: [] }));
  assert.equal(w.saved[0].pushback.returnedByRole, "maker");
  await refused(() => pushbackToCustomer(MAKER, body()), 409, /already with the customer for correction \(round 1/);
  assert.equal(w.pushed.length, 1, "nothing was sent the second time");
});

test("the portal does not confirm: nothing is recorded and the application is unchanged; trying again after a duplicate answer records it", async () => {
  const w = world();
  const quiet = console.error;
  console.error = () => {};
  try {
    w.fail = Object.assign(new Error("HTTP 503"), { status: 503 });
    await refused(() => pushbackToCustomer(MAKER, body()), 502, /did not confirm the pushback.*unchanged.*HTTP 503/);
    w.fail = null;
    w.answer = { queued: true };
    await refused(() => pushbackToCustomer(MAKER, body()), 502, /did not confirm/);
  } finally {
    console.error = quiet;
  }
  assert.equal(w.saved.length, 0);
  assert.equal(w.patched.length, 0, "SAP is not touched until the portal confirms");
  assert.deepEqual(w.cleared, []);
  assert.equal(w.store[KEY].pushback, undefined);
  // The portal did get the first one after all: it answers duplicate (the key is fixed per round) and LAS records it now.
  w.answer = { duplicate: true };
  const out = await pushbackToCustomer(MAKER, body());
  assert.equal(out.portalReply, "duplicate");
  assert.equal(w.saved.length, 1);
  assert.equal(new Set(w.pushed.map((p) => p.source_key)).size, 1, "every attempt carried the same key");
});

test("a portal that is not connected, or a record that cannot be saved, is said and never reported as done", async () => {
  const w = world({ connected: false });
  await refused(() => pushbackToCustomer(MAKER, body()), 503, /not connected.*unchanged/);
  assert.equal(w.pushed.length, 0);
  w.connected = true;
  w.recordFails = true;
  const quiet = console.error;
  console.error = () => {};
  try {
    await refused(() => pushbackToCustomer(MAKER, body()), 500, /portal has the pushback, but LAS could not record it.*will not send it twice/);
  } finally {
    console.error = quiet;
  }
});

test("what may be pushed back: roles, a portal application, an open T001 row, a reason, known fields", async () => {
  world();
  await refused(() => pushbackToCustomer({ username: "o", role: "operations" }, body()), 403);
  await refused(() => pushbackToCustomer(MAKER, body({ id: "" })), 400, /Select a loan application/);
  await refused(() => pushbackToCustomer(MAKER, body({ remarks: "  " })), 400, /Enter the remarks/);
  await refused(() => pushbackToCustomer(MAKER, body({ remarks: "too short" })), 400, /at least 10/);
  await refused(() => pushbackToCustomer(MAKER, body({ items: [{ field_key: "pan" }] })), 400, /not a field the customer can correct/);
  await refused(() => pushbackToCustomer(MAKER, body({ items: [{ field_key: "purpose" }, { field_key: "purpose" }] })), 400, /listed twice/);
  await refused(() => pushbackToCustomer(MAKER, body({ id: "9990/10000999" })), 409, /not made on the customer portal/);
  world({ row: { ...ROW, Status: "02" } });
  await refused(() => pushbackToCustomer(MAKER, body()), 409, /already decided/);
  world({ row: { ...ROW, Status: "03" } });
  await refused(() => pushbackToCustomer(MAKER, body()), 409, /already decided/);
  world({ row: null });
  await refused(() => pushbackToCustomer(MAKER, body()), 404);
  // Reversed (04, with the maker after the checker's return) can still go to the customer.
  const w = world({ row: { ...ROW, Status: "04" } });
  await pushbackToCustomer(MAKER, body());
  assert.equal(w.pushed.length, 1);
  assert.deepEqual(checkedPushback(body({ items: [{ field: "tenureMonths" }] })).items, [{ field_key: "tenureMonths", label: "Tenure" }]);
});

test("a double click sends once", async () => {
  const w = world();
  let release;
  w.answer = new Promise((r) => (release = r));
  deps.push = async (b) => (w.pushed.push(b), w.answer);
  const first = pushbackToCustomer(MAKER, body());
  await new Promise((r) => setImmediate(r));
  await refused(() => pushbackToCustomer(MAKER, body()), 409, /already being sent/);
  release({ pushed: true });
  await first;
  assert.equal(w.pushed.length, 1);
});

test("while it is with the customer the checker's and the maker's moves on it are held; everything else is untouched", async () => {
  world();
  assert.doesNotThrow(() => assertNotWithCustomer("proposalAdvance", { id: "9990/10000254" }));
  await pushbackToCustomer(MAKER, body());
  for (const action of ["proposalAdvance", "proposalReject", "proposalReverse", "proposalResubmit"])
    assert.throws(() => assertNotWithCustomer(action, { id: "9990/10000254", approve: true }), (e) => e.status === 409 && /with the customer for correction \(round 1/.test(e.message), action);
  // Other actions, other applications and non-ids are not held.
  assert.doesNotThrow(() => assertNotWithCustomer("proposalEdit", { id: "9990/10000254" }));
  assert.doesNotThrow(() => assertNotWithCustomer("proposalAdvance", { id: "9990/10000999" }));
  assert.doesNotThrow(() => assertNotWithCustomer("proposalAdvance", { id: "not an id" }));
  assert.doesNotThrow(() => assertNotWithCustomer("receiptSubmit", {}));
});

const CORRECTED = { portalId: "84", requestedAmount: 300000, tenureMonths: 6, startDate: "2026-12-10", purpose: "Stock", collateral: [{ name: "X" }], remarks: "Lowered as asked" };

test("the portal shows it as Returned to Customer, with what to correct, and never a LAS user", async () => {
  const w = world();
  await pushbackToCustomer(MAKER, body());
  const shown = appOf(KEY, w.store[KEY], ROW);
  assert.equal(shown.statusText, "Returned to Customer");
  assert.deepEqual([shown.pushback.status, shown.pushback.round, shown.pushback.remarks], ["Returned to Customer", 1, "The loan amount is not what the securities support."]);
  assert.doesNotMatch(JSON.stringify(shown), /maker1/);
  // An application never pushed back reads as it always did.
  assert.equal("pushback" in appOf(KEY, ORIGIN, ROW), false);
  assert.equal(appOf(KEY, ORIGIN, ROW).statusText, "Pending");
});

test("the customer's resubmission updates the T001 amount and dates, the customer's words, and brings it back to LAS", async () => {
  const w = world();
  await pushbackToCustomer(MAKER, body());
  const app = await resubmitPortalLoanApplication(KEY, CORRECTED);
  // Reversed (04) at the pushback, Pending (01) again at the resubmission: the reason cleared, the customer's terms written.
  assert.deepEqual(w.patched.map((x) => x.fields), [
    { Status: "04", Remarks: "The loan amount is not what the securities support." },
    { Status: "01", Remarks: "", RequestedAmount: 300000, StartDate: "2026-12-10", EndDate: "2027-06-10" },
  ]);
  const origin = w.store[KEY];
  assert.deepEqual([origin.requestedAmount, origin.purpose, origin.remarks, origin.tenureMonths, origin.resubmittedAt], [300000, "Stock", "Lowered as asked", 6, "2026-11-25T06:00:00.000Z"]);
  assert.equal(origin.pushback.status, "Resubmitted by Customer");
  assert.deepEqual(origin.pushback.history.map((h) => h.action), ["Returned to customer", "Corrected and resubmitted by customer"]);
  assert.equal(app.requestedAmount, 300000);
  // The row's current limit is returned apart from the customer's ask (the maker's or checker's figure).
  assert.equal(app.sanctionedAmount, 300000);
  assert.equal(appOf(KEY, { ...ORIGIN, requestedAmount: 500000 }, { ...ROW, RequestedAmount: 450000 }).sanctionedAmount, 450000);
  assert.equal(appOf(KEY, { ...ORIGIN, requestedAmount: 500000 }, { ...ROW, RequestedAmount: 450000 }).requestedAmount, 500000);
  assert.equal(app.statusText, "Pending");
  // It is the maker's and the checker's again: the held moves are free, and it can be returned a second time (round 2).
  assert.doesNotThrow(() => assertNotWithCustomer("proposalAdvance", { id: "9990/10000254" }));
  const again = await pushbackToCustomer(MAKER, body({ remarks: "Still not right, see the remarks." }));
  assert.equal(again.round, 2);
  assert.equal(w.pushed.at(-1).source_key, "sanction:9990-10000254:returned-to-customer:r2");
});

test("a resubmission is refused for another customer's application, one not waiting for it, or a decided one; nothing is written", async () => {
  const w = world();
  await refused(() => resubmitPortalLoanApplication(KEY, CORRECTED), 409, /not waiting for your correction/);
  await pushbackToCustomer(MAKER, body());
  await refused(() => resubmitPortalLoanApplication(KEY, { ...CORRECTED, portalId: "99" }), 404, /not found/);
  await refused(() => resubmitPortalLoanApplication("9990-10000999", CORRECTED), 404);
  await refused(() => resubmitPortalLoanApplication(KEY, { ...CORRECTED, requestedAmount: 0 }), 400);
  w.row = { ...ROW, Status: "02" };
  await refused(() => resubmitPortalLoanApplication(KEY, CORRECTED), 409, /decided/);
  assert.equal(w.patched.length, 1, "only the pushback's own Reversed patch: the refused resubmissions wrote nothing");
  assert.equal(w.store[KEY].pushback.status, "Returned to Customer");
  // SAP refusing the amount leaves it with the customer, not half-resubmitted.
  w.row = ROW;
  deps.patchRow = async () => {
    throw new Error("SAP said no");
  };
  await assert.rejects(() => resubmitPortalLoanApplication(KEY, CORRECTED), /SAP said no/);
  assert.equal(w.store[KEY].pushback.status, "Returned to Customer");
});

test("a returned (04 Reversed) application carries its return reason and the day it was returned; no other status does", () => {
  const reversed = { ...ROW, Status: "04", Remarks: "Collateral value is too low.", ChangedDate: "2026-11-24", ChangedTime: "05:00:00" };
  const shown = appOf(KEY, ORIGIN, reversed, "Remarks");
  assert.equal(shown.returnReason, "Collateral value is too low.");
  assert.equal(shown.returnedOn, "2026-11-24");
  assert.equal(shown.decisionRemark, "Collateral value is too low.", "the existing field is unchanged");
  // SAP holding no remarks field, or no change date: blank and null, never undefined.
  const bare = appOf(KEY, ORIGIN, { ...ROW, Status: "04" });
  assert.deepEqual([bare.returnReason, bare.returnedOn], ["", null]);
  for (const Status of ["01", "02", "03"]) {
    const other = appOf(KEY, ORIGIN, { ...ROW, Status, Remarks: "x", ChangedDate: "2026-11-24" }, "Remarks");
    assert.equal("returnReason" in other || "returnedOn" in other, false, Status);
  }
});

test("SAP not taking the Reversed status after the portal confirmed: said, not recorded; pressing it again finishes (the portal answers duplicate)", async () => {
  const w = world();
  const quiet = console.error;
  console.error = () => {};
  try {
    w.patchFails = Object.assign(new Error("SAP is down"), { status: 503 });
    await refused(() => pushbackToCustomer(MAKER, body()), 503, /portal has the pushback, but SAP did not take the status change to Reversed.*will not send it twice/);
  } finally {
    console.error = quiet;
  }
  assert.equal(w.saved.length, 0, "not recorded as returned");
  assert.deepEqual(w.cleared, []);
  w.patchFails = null;
  w.answer = { duplicate: true };
  const out = await pushbackToCustomer(MAKER, body());
  assert.deepEqual([out.portalReply, w.saved.length, w.patched.length], ["duplicate", 1, 1]);
  assert.equal(new Set(w.pushed.map((x) => x.source_key)).size, 1);
});

test("the whole loop: Pending, Reversed with the customer, Pending again for the maker to send on, and Reversed again on a second round", async () => {
  const w = world();
  const status = () => w.patched.at(-1)?.fields.Status ?? "01";
  assert.equal(status(), "01");
  await pushbackToCustomer(MAKER, body());
  assert.equal(status(), "04");
  const shown = appOf(KEY, w.store[KEY], { ...ROW, Status: "04", Remarks: "The loan amount is not what the securities support.", ChangedDate: "2026-11-25", ChangedTime: "06:00:00" }, "Remarks");
  assert.deepEqual([shown.statusText, shown.returnReason, shown.returnedOn], ["Returned to Customer", "The loan amount is not what the securities support.", "2026-11-25"]);
  await resubmitPortalLoanApplication(KEY, CORRECTED);
  assert.equal(status(), "01");
  assert.doesNotThrow(() => assertNotWithCustomer("proposalAdvance", { id: "9990/10000254" }), "the maker can send it to the checker again");
  await pushbackToCustomer(MAKER, body({ remarks: "Second round: the tenure is too long." }));
  assert.equal(status(), "04");
  assert.equal(w.store[KEY].pushback.round, 2);
});

test("on the SAP path the return is a T024/T025 round, nothing goes to the portal's HTTP API, and SAP's round number is recorded", async () => {
  const w = world({ connected: false });
  w.sap = true;
  w.roundNo = 3;
  const out = await pushbackToCustomer(MAKER, body({ items: [{ field_key: "requestedAmount", remark: "Lower it" }, { field_key: "purpose" }] }));
  assert.deepEqual([out.ok, out.round, out.portalReply, out.status], [true, 3, "sap", "Returned to Customer"]);
  assert.equal(w.pushed.length, 0, "no HTTP push");
  const made = w.created[0];
  assert.deepEqual([made.entityType, made.entityKey, made.fromRole, made.toRole, made.byUser], ["LOAN_APP", "9990/10000254", "MAKER", "CUSTOMER", "maker1"]);
  // The checker's pushback the maker is answering is closed first (one open round per record).
  assert.deepEqual(w.closed?.at(-1), ["LOAN_APP", "9990/10000254"]);
  assert.equal(made.overallRemark, "The loan amount is not what the securities support.");
  // A flagged field with no remark of its own takes the overall remarks: SAP needs a remark on every field.
  assert.deepEqual(made.items.map((i) => [i.fieldKey, i.remark]), [["requestedAmount", "Lower it"], ["purpose", "The loan amount is not what the securities support."]]);
  assert.equal(w.patched[0].fields.Status, "04");
  assert.equal(w.saved[0].pushback.round, 3);
});

test("on the SAP path a refused return leaves the application as it was (SAP's ROUND_OPEN 409 is passed on)", async () => {
  const w = world();
  w.sap = true;
  w.createFails = Object.assign(new Error("That record already has an open return"), { status: 409 });
  await assert.rejects(pushbackToCustomer(MAKER, body()), (e) => e.status === 409);
  assert.equal(w.patched.length, 0);
  assert.equal(w.saved.length, 0);
});

const RETURNED = { ...ORIGIN, startDate: "2026-12-01", tenureMonths: 12, requestedAmount: 450000, pushback: { status: "Returned to Customer", round: 2 } };
const eventOf = (extra = {}) => ({ seq_no: "7", action: "return.resubmitted", obj_type: "LOAN_APP", obj_key: "9990/10000254", ...extra });

test("the correction from SAP: the corrected terms go to T001, Status back to 01 with the reason cleared, the origin is marked resubmitted", async () => {
  const w = world({ origin: RETURNED, row: { ...ROW, Status: "04" } });
  assert.deepEqual(await resubmittedFromSap(eventOf()), { status: "done" });
  assert.deepEqual(w.patched[0].fields, { Status: "01", Remarks: "", RequestedAmount: 450000, StartDate: "2026-12-01", EndDate: "2027-12-01" });
  assert.deepEqual([w.saved[0].pushback.status, w.saved[0].resubmittedAt, w.saved[0].pushback.round], ["Resubmitted by Customer", "2026-11-25T06:00:00.000Z", 2]);
  // The same event again changes nothing.
  assert.deepEqual(await resubmittedFromSap(eventOf()), { status: "duplicate" });
  assert.equal(w.patched.length, 1);
});

test("the correction from SAP: no origin row, not with the customer, no application and a decided one are bad rows, nothing changed", async () => {
  let w = world({ origin: RETURNED });
  assert.match((await resubmittedFromSap(eventOf({ obj_key: "9990/99999999" }))).reason, /no origin row/);
  assert.match((await resubmittedFromSap(eventOf({ obj_key: "nonsense" }))).reason, /not a loan application/);
  w = world({ origin: ORIGIN });
  assert.match((await resubmittedFromSap(eventOf())).reason, /not with the customer/);
  w = world({ origin: RETURNED, row: null });
  assert.match((await resubmittedFromSap(eventOf())).reason, /no longer holds/);
  w = world({ origin: RETURNED, row: { ...ROW, Status: "02" } });
  assert.match((await resubmittedFromSap(eventOf())).reason, /already decided/);
  assert.equal(w.patched.length, 0);
});
