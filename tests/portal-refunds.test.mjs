import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
 * A portal customer's refund request (2026-11-20; integrations/portal-refunds.mjs): the excess is recomputed in LAS
 * (a fixed prepayment book stands in for readPrepaymentBook), a customer sees only their own receipts and requests, a
 * request is Requested until the maker forwards (Pending, then the existing checker flow) or declines it.
 * Imports only the new module and the refund-requests controller (the route table cannot load: see the report).
 */
const dir = mkdtempSync(path.join(tmpdir(), "las-portal-refunds-"));
process.env.REFUND_REQUEST_STORE = path.join(dir, "refund-requests.json");
const { createPortalRefund, deps, listPortalRefunds, makerPortalRefundAction, portalRefundOptions } = await import("../server/integrations/portal-refunds.mjs");
const { postRefundClaim, postRefundReject, readRequests } = await import("../server/controllers/refund-requests.controller.mjs");

// Paise, as receiptsOf gives them. R1: 1000.00 received, 200.00 kept for dues, 800.00 excess.
const ROW = (o) => ({ companyCode: "1000", customer: "100", customerName: "Acme", sanctionNo: "S1", disbursementNo: "D1", utrNo: "UTR", status: "Approved", ...o });
const BOOK = [
  ROW({ id: "R1", srNo: "00000001", date: "2026-11-01", amount: 100000, dues: 20000, remaining: 80000 }),
  ROW({ id: "R2", srNo: "00000002", date: "2026-11-02", amount: 50000, dues: 0, remaining: 50000 }),
  ROW({ id: "R3", srNo: "00000003", date: "2026-11-03", amount: 30000, dues: 30000, remaining: 0 }),
  ROW({ id: "X1", srNo: "00000009", date: "2026-11-01", customer: "200", customerName: "Other", amount: 90000, dues: 0, remaining: 90000 }),
];
const WS = { receipts: BOOK.map((r) => ({ customerCode: r.customer.padStart(10, "0"), companyCode: r.companyCode })) };
const PARTNERS = { 7: "0000000100", 8: "0000000200", 9: null };
const sent = [];
Object.assign(deps, {
  loadWorkspace: async () => WS,
  findPartner: async (id) => PARTNERS[id] ?? null,
  readBook: async (s, cc) => ({ asOf: "2026-11-20", receipts: BOOK.filter((r) => r.companyCode === cc) }),
  announce: async (partner, notices) => (sent.push({ partner, notices }), { notices: [{ pushed: true }] }),
});
const reset = () => rmSync(process.env.REFUND_REQUEST_STORE, { force: true });
const MAKER = { username: "maker1", role: "maker" };
const post = (o) => createPortalRefund({ portalId: "7", lines: [{ receiptId: "R1", amount: 100 }], ...o });
const refused = async (fn, status, re) => {
  const e = await fn().then(() => null, (x) => x);
  assert.ok(e, "expected a refusal");
  assert.equal(e.status, status, e.message);
  if (re) assert.match(e.message, re);
  assert.equal(e.customerSafe, true);
};

test("options: only this customer's receipts with an excess, in rupees, oldest first", async () => {
  reset();
  const o = await portalRefundOptions("7");
  assert.deepEqual(o.receipts.map((r) => r.receiptId), ["R1", "R2"]);
  assert.deepEqual(o.receipts[0], {
    receiptId: "R1", srNo: "00000001", date: "2026-11-01", utrNo: "UTR", sanctionNo: "S1", disbursementNo: "D1",
    amount: 1000, dues: 200, excess: 800, currency: "INR", open: false,
  });
  assert.equal(o.asOf, "2026-11-20");
  assert.deepEqual((await portalRefundOptions("8")).receipts.map((r) => r.receiptId), ["X1"]);
  assert.deepEqual((await portalRefundOptions("9")).receipts, []);
});

test("create: Requested, source customer, recomputed from LAS, 2-decimal rounding, response shape", async () => {
  reset();
  const request = await post({ lines: [{ receiptId: "R1", amount: 100.456 }, { receiptId: "R2", amount: "50" }], note: "  please  " });
  assert.match(request.id, /^RF-[0-9A-F]{8}$/);
  assert.equal(request.status, "Requested");
  assert.equal(request.source, "customer");
  assert.equal(request.amount, 150.46);
  assert.equal(request.currency, "INR");
  assert.deepEqual(request.lines, [{ receiptId: "R1", srNo: "00000001", amount: 100.46 }, { receiptId: "R2", srNo: "00000002", amount: 50 }]);
  assert.deepEqual(request.history.map((h) => h.action), ["Requested by customer"]);
  assert.equal(request.remark, "");
  assert.deepEqual(Object.keys(request).sort(), ["amount", "currency", "history", "id", "lines", "remark", "requestedAt", "source", "status"]);
  const stored = readRequests().requests[0];
  assert.equal(stored.requestedBy, "customer portal");
  assert.equal(stored.note, "please");
  assert.equal(stored.companyCode, "1000");
  assert.equal(stored.lines[0].receipt.remaining, 80000, "the excess kept is LAS's, in paise");
  const opts = await portalRefundOptions("7");
  assert.deepEqual(opts.receipts.map((r) => r.open), [true, true]);
});

test("create: refusals 409 above the excess, 409 for another customer's or an excess-less receipt", async () => {
  reset();
  await refused(() => post({ lines: [{ receiptId: "R1", amount: 800.01 }] }), 409, /cannot be more than its excess, 800\.00/);
  assert.equal((await post({ lines: [{ receiptId: "R1", amount: 800 }] })).status, "Requested");
  reset();
  await refused(() => post({ lines: [{ receiptId: "X1", amount: 10 }] }), 409, /not one of yours/);
  await refused(() => post({ lines: [{ receiptId: "R3", amount: 10 }] }), 409, /nothing left/);
  await refused(() => post({ lines: [{ receiptId: "R1", amount: 10 }, { receiptId: "X1", amount: 10 }] }), 409);
  await refused(() => post({ portalId: "9" }), 422);
  assert.equal(readRequests().requests.length, 0, "a refused request stores nothing");
});

test("create: a receipt with a request in flight (Requested, Pending, Approving) is refused; Declined / Rejected frees it", async () => {
  reset();
  const first = await post();
  await refused(() => post({ lines: [{ receiptId: "R1", amount: 5 }] }), 409, /already has a refund request in progress/);
  await makerPortalRefundAction(MAKER, { id: first.id, action: "forward" });
  await refused(() => post(), 409, /in progress/);
  const data = readRequests();
  data.requests[0].status = "Approving";
  const { saveRequests } = await import("../server/controllers/refund-requests.controller.mjs");
  await saveRequests(data);
  await refused(() => post(), 409, /in progress/);
  data.requests[0].status = "Rejected";
  await saveRequests(data);
  assert.equal((await post()).status, "Requested");
  const [again] = readRequests().requests;
  await makerPortalRefundAction(MAKER, { id: again.id, action: "decline", remark: "no" });
  assert.equal((await post()).status, "Requested");
});

test("create: 400 for malformed input", async () => {
  reset();
  await refused(() => createPortalRefund({ portalId: "7" }), 400);
  await refused(() => createPortalRefund({ portalId: "7", lines: [] }), 400);
  await refused(() => createPortalRefund({ portalId: "abc", lines: [{ receiptId: "R1", amount: 1 }] }), 400);
  await refused(() => post({ lines: [{ receiptId: "R1", amount: 0 }] }), 400);
  await refused(() => post({ lines: [{ receiptId: "R1", amount: -5 }] }), 400);
  await refused(() => post({ lines: [{ receiptId: "R1", amount: "x" }] }), 400);
  await refused(() => post({ lines: [{ receiptId: "R1", amount: 0.004 }] }), 400);
  await refused(() => post({ lines: [{ receiptId: "", amount: 5 }] }), 400);
  await refused(() => post({ lines: [{ receiptId: "R1", amount: 5 }, { receiptId: "R1", amount: 5 }] }), 400, /twice/);
  await refused(() => post({ lines: Array.from({ length: 51 }, (_, i) => ({ receiptId: `R${i}`, amount: 1 })) }), 400, /at most 50/);
  assert.equal(readRequests().requests.length, 0);
});

test("list: only this customer's requests, newest first, the maker's own included, no LAS users in the history", async () => {
  reset();
  const a = await post({ lines: [{ receiptId: "R1", amount: 10 }] });
  await new Promise((r) => setTimeout(r, 5));
  const b = await post({ lines: [{ receiptId: "R2", amount: 10 }] });
  await createPortalRefund({ portalId: "8", lines: [{ receiptId: "X1", amount: 10 }] });
  await makerPortalRefundAction(MAKER, { id: a.id, action: "forward" });
  const mine = await listPortalRefunds("7");
  assert.deepEqual(mine.map((r) => r.id), [b.id, a.id]);
  assert.deepEqual(mine[1].history.map((h) => h.action), ["Requested by customer", "Sent for approval"]);
  assert.ok(mine.every((r) => r.history.every((h) => Object.keys(h).sort().join() === "action,at")));
  assert.equal(mine[1].status, "Pending");
  assert.equal((await listPortalRefunds("8")).length, 1);
  assert.deepEqual(await listPortalRefunds("9"), []);
});

test("maker: forward Requested -> Pending, then the checker's flow (four eyes, reject) as ever", async () => {
  reset();
  const r = await post();
  const out = await makerPortalRefundAction(MAKER, { id: r.id, action: "forward" });
  assert.equal(out.request.status, "Pending");
  assert.equal(out.request.forwardedBy, "maker1");
  assert.equal(out.request.history.at(-1).by, "maker1");
  assert.equal((await makerPortalRefundAction(MAKER, { id: r.id, action: "forward" }).catch((x) => x)).status, 409);
  const run = async (fn, user, body) => {
    let out;
    const res = { writeHead() {}, end(b) { out = JSON.parse(b); } };
    const req = { [Symbol.asyncIterator]: async function* () { yield Buffer.from(JSON.stringify(body)); }, headers: {} };
    await fn({ req, res, user });
    return out;
  };
  // The forwarding maker (an admin holds both roles) cannot be the checker; another checker claims and rejects.
  const admin = { username: "maker1", role: "admin" };
  await assert.rejects(run(postRefundClaim, admin, { id: r.id }), (e) => e.status === 403);
  const rejected = await run(postRefundReject, { username: "chk", role: "checker" }, { id: r.id, remarks: "not valid at all" });
  assert.equal(rejected.request.status, "Rejected");
  const shown = (await listPortalRefunds("7"))[0];
  assert.equal(shown.status, "Rejected");
  assert.equal(shown.remark, "not valid at all");
  const claimed = await run(postRefundClaim, { username: "chk", role: "checker" }, { id: (await post()).id }).catch((e) => e);
  assert.ok(claimed instanceof Error && claimed.status === 409, "a request still Requested is not awaiting the checker");
});

test("maker: decline Requested -> Declined needs a remark, notifies the portal, shows the reason", async () => {
  reset();
  sent.length = 0;
  const r = await post();
  const none = await makerPortalRefundAction(MAKER, { id: r.id, action: "decline", remark: "  " }).catch((x) => x);
  assert.equal(none.status, 400);
  assert.equal(readRequests().requests[0].status, "Requested");
  const out = await makerPortalRefundAction(MAKER, { id: r.id, action: "decline", remark: "Dues are open" });
  assert.equal(out.request.status, "Declined");
  assert.equal(out.request.declinedBy, "maker1");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].partner, "100");
  assert.equal(sent[0].notices[0].application_ref, r.id);
  const shown = (await listPortalRefunds("7"))[0];
  assert.equal(shown.status, "Declined");
  assert.equal(shown.remark, "Dues are open");
  assert.deepEqual(shown.history.map((h) => h.action), ["Requested by customer", "Declined"]);
  for (const action of ["forward", "decline"]) {
    const e = await makerPortalRefundAction(MAKER, { id: r.id, action, remark: "again" }).catch((x) => x);
    assert.equal(e.status, 409);
  }
});

test("maker: a failing portal push never undoes the decline; roles and ids are checked", async () => {
  reset();
  const keep = deps.announce;
  deps.announce = async () => {
    throw new Error("portal down");
  };
  const r = await post();
  const out = await makerPortalRefundAction(MAKER, { id: r.id, action: "decline", remark: "no" });
  assert.equal(out.request.status, "Declined");
  deps.announce = keep;
  for (const role of ["checker", "viewer", undefined]) {
    const e = await makerPortalRefundAction({ username: "u", role }, { id: r.id, action: "forward" }).catch((x) => x);
    assert.equal(e.status, 403);
  }
  assert.equal((await makerPortalRefundAction(MAKER, { id: "RF-NOPE", action: "forward" }).catch((x) => x)).status, 404);
  assert.equal((await makerPortalRefundAction(MAKER, { id: r.id, action: "approve" }).catch((x) => x)).status, 400);
  assert.equal(JSON.parse(readFileSync(process.env.REFUND_REQUEST_STORE, "utf8")).requests.length, 1);
});

test("maker: a forward tells the customer once, as a plain notice, and a failing push never fails it; decline is unchanged", async () => {
  reset();
  const { tell } = await import("../server/integrations/portal-tell.mjs");
  const told = [];
  const quiet = console.error;
  try {
    const r = await post();
    tell.announce = async (partner, notices) => (told.push({ partner, notices }), { notices: [{ pushed: true }] });
    const out = await makerPortalRefundAction(MAKER, { id: r.id, action: "forward" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(out.request.status, "Pending");
    assert.equal(out.message, `Refund request ${r.id} sent to the checker.`);
    assert.equal(told.length, 1);
    assert.equal(told[0].partner, "100");
    assert.equal(told[0].notices.length, 1);
    const n = told[0].notices[0];
    assert.equal(n.type, "refund");
    assert.match(n.source_key, /^refund-forwarded:/);
    assert.equal(n.application_ref, r.id);
    assert.equal(n.subject, `Refund request ${r.id} sent to the checker for approval`);
    assert.match(n.summary, /Rs\.100\.00/);
    assert.match(n.summary, /00000001/);
    assert.equal(n.refund, undefined);
    assert.equal(n.attachment, undefined);
    assert.equal(n.attachments, undefined);
    assert.doesNotMatch(JSON.stringify(n), /maker1.*(subject|body)/);
    // A push that throws changes nothing about the forward.
    console.error = () => {};
    const second = await post({ lines: [{ receiptId: "R2", amount: 100 }] });
    tell.announce = async () => {
      throw new Error("portal down");
    };
    const failed = await makerPortalRefundAction(MAKER, { id: second.id, action: "forward" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(failed.request.status, "Pending");
    // Decline announces itself through deps.announce as before, and sends no forwarded notice.
    told.length = 0;
    tell.announce = async (partner, notices) => (told.push({ partner, notices }), {});
    reset();
    const third = await post();
    sent.length = 0;
    await makerPortalRefundAction(MAKER, { id: third.id, action: "decline", remark: "no" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(sent.length, 1);
    assert.match(sent[0].notices[0].source_key, /^refund-declined:/);
    assert.equal(told.filter((t) => /refund-forwarded/.test(t.notices[0].source_key)).length, 0);
  } finally {
    tell.announce = null;
    console.error = quiet;
  }
});

test.after(() => rmSync(dir, { recursive: true, force: true }));
