import test from "node:test";
import assert from "node:assert/strict";
import { allocationNotice, announce, announceCommand, announceSale, collateralNotice, customerFacing, eventsOfCommand, forgetPortalIds, loanNotice, portalIdOf, receiptNotice, saleNotice } from "../server/integrations/portal-events.mjs";
import { invoiceStatus } from "../server/integrations/customer-journey.mjs";
import { setRequestIdLookup } from "../server/integrations/portal-customer-id.mjs";

/*
 * What a maker's or checker's action on a receipt tells the portal (human, 2026-11-19, portal-events.mjs): a
 * notice per stage, keyed so the same event told twice is the portal's duplicate and the next event on the
 * receipt is its own; only to the customer whose receipt it is; never anything LAS keeps to itself; never an
 * error into the command. And the LAS invoice's payment status (customer-journey.mjs invoiceStatus).
 */
const RECEIPT = {
  id: "RCT-1",
  companyCode: "1000",
  customerCode: "0000700121",
  srNo: "30000005",
  amount: 25000,
  utrNo: "UTR123",
  utrType: "02",
  purpose: "05",
  date: "2026-11-18",
  sanctionNo: "100451",
  disbursementNo: "70000001",
  reason: "the checker's private remark",
  approvedBy: "checker1",
};
const ws = (...receipts) => ({ receipts });

test("each receipt command makes its own notice, with the receipt's facts and nothing LAS keeps to itself", () => {
  for (const [action, stage] of [["receiptSubmit", "recorded"], ["receiptApprove", "approved"], ["receiptReject", "rejected"], ["receiptReturn", "reversed"], ["receiptResubmit", "updated"]]) {
    const n = receiptNotice(action, RECEIPT, "maker1");
    assert.equal(n.type, "receipt");
    assert.match(n.source_key, new RegExp(`^receipt:1000-30000005:${stage}:`));
    assert.match(n.subject, /^Receipt 30000005: payment of Rs\.25,000\.00/);
    assert.match(n.body, /Payment reference \/ UTR: UTR123/);
    assert.match(n.body, /Sanction No\.: 100451/);
    assert.equal(n.sanction_no, "100451");
    assert.equal(n.drawdown_no, "70000001");
    const everything = JSON.stringify(n);
    assert.doesNotMatch(everything, /private remark|checker1|0000700121/);
  }
  assert.equal(receiptNotice("proposalCreate", RECEIPT), null);
  assert.equal(receiptNotice("receiptApprove", { ...RECEIPT, srNo: "" }), null);
});

test("a submitted receipt reads 'submitted for approval' but keeps the 'recorded' stage in its key", () => {
  const n = receiptNotice("receiptSubmit", RECEIPT, "maker1");
  assert.match(n.source_key, /^receipt:1000-30000005:recorded:/);
  assert.equal(n.subject, "Receipt 30000005: payment of Rs.25,000.00 submitted for approval");
  assert.match(n.summary, /^Receipt 30000005 for Rs\.25,000\.00 has been submitted for approval\. \(UTR UTR123\)$/);
  assert.match(n.body, /^Your payment receipt has been submitted for approval\./);
  assert.match(n.body, /Status: submitted for approval$/);
  assert.doesNotMatch(JSON.stringify(n), /waiting for approval|has been recorded/);
});

test("each event on a receipt gets a key of its own, within the portal's key rules", async () => {
  const a = receiptNotice("receiptApprove", RECEIPT);
  await new Promise((resolve) => setTimeout(resolve, 3));
  const b = receiptNotice("receiptApprove", RECEIPT);
  // Two separate events are two notices. A retry of one is the outbox sending the same queued body, so its key is unchanged
  // and the portal answers duplicate.
  assert.notEqual(a.source_key, b.source_key);
  assert.ok(a.source_key.length <= 160);
  assert.match(a.source_key, /^[\w.:/|-]+$/);
});

test("an allocation names what was applied and what is left; only a posted one is told", () => {
  const done = allocationNotice({ status: "S", allocated: 10000, allocationNo: "A9", remaining: 15000 }, RECEIPT, "checker1");
  assert.equal(done.type, "allocation");
  assert.equal(done.source_key, "allocation:1000-30000005:A9");
  assert.match(done.summary, /Rs\.10,000\.00 from receipt 30000005 was applied to your dues\. Rs\.15,000\.00 of the receipt is still unallocated\./);
  // SAP's number keys the notice; the customer is never shown it.
  assert.doesNotMatch([done.subject, done.summary, done.body].join("\n"), /A9\b|Allocation No/);
  assert.match(allocationNotice({ status: "S", allocated: 25000, allocationNo: "A10", remaining: 0 }, RECEIPT).summary, /fully allocated/);
  assert.equal(allocationNotice({ status: "E", allocated: 0, message: "SAP said no" }, RECEIPT), null);
  assert.equal(allocationNotice({ status: "S", allocated: 0 }, RECEIPT), null);
});

test("a command's events are by customer: a submission of two customers' receipts tells each their own", () => {
  const other = { ...RECEIPT, id: "RCT-2", customerCode: "0000700999", srNo: "30000006", amount: 100 };
  const events = eventsOfCommand({
    action: "receiptSubmit",
    s: ws(RECEIPT, other),
    pre: { receipts: [{ companyCode: "1000", srNo: "30000005" }, { companyCode: "1000", srNo: "30000006" }] },
    by: "maker1",
  });
  assert.deepEqual(events.map((e) => e.partner).sort(), ["700121", "700999"]);
  assert.match(events.find((e) => e.partner === "700999").notices[0].subject, /^Receipt 30000006: payment of Rs\.100\.00/);
  assert.equal(events.find((e) => e.partner === "700121").notices.length, 1);
});

test("the checker's approval tells the receipt and, when sale proceeds were applied, the allocation too", () => {
  const events = eventsOfCommand({
    action: "receiptApprove",
    s: ws(RECEIPT),
    pre: { receiptDecision: { srNo: "30000005" }, autoAllocation: { status: "S", allocated: 25000, allocationNo: "A1", remaining: 0 } },
    payload: { id: "RCT-1" },
    by: "checker1",
  });
  assert.deepEqual(events[0].notices.map((n) => n.type), ["receipt", "allocation"]);
});

test("an allocation run tells each receipt's customer what was applied; a refused one is silent", () => {
  const events = eventsOfCommand({
    action: "allocationPost",
    s: ws(RECEIPT),
    pre: { allocationRun: { results: [{ status: "S", srNo: "30000005", companyCode: "1000", allocated: 5000, allocationNo: "A2", remaining: 20000 }, { status: "E", srNo: "30000005", companyCode: "1000", message: "x" }] } },
    payload: { receiptIds: ["RCT-1"] },
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].notices.length, 1);
  assert.equal(eventsOfCommand({ action: "proposalCreate", s: ws(RECEIPT), pre: {}, payload: {} }).length, 0);
});

test("the policy hook decides which stages reach the customer", () => {
  assert.equal(customerFacing("approved", RECEIPT), true);
  assert.equal(customerFacing("", RECEIPT), false);
});

test("announce tells only a portal customer, through the outbox's notify, with the portal id and no one else's", async () => {
  const sent = [];
  const notify = async (body) => (sent.push(body), { pushed: true });
  const notices = [receiptNotice("receiptApprove", RECEIPT, "checker1")];
  const out = await announce("700121", notices, { resolve: async () => "106", notify, now: () => "2026-11-19T05:00:00.000Z" });
  assert.deepEqual(out, { notices: [{ pushed: true }] });
  assert.equal(sent[0].portal_id, "106");
  assert.equal(sent[0].sent_at, "2026-11-19T05:00:00.000Z");
  assert.equal(sent[0].type, "receipt");
  // Not a portal customer: nothing is sent.
  sent.length = 0;
  assert.deepEqual(await announce("700121", notices, { resolve: async () => "", notify }), { skipped: "not a portal customer" });
  assert.equal(sent.length, 0);
  // A queued or duplicate answer is reported as such.
  assert.deepEqual((await announce("1", notices, { resolve: async () => "1", notify: async () => ({ queued: true }) })).notices, [{ queued: true }]);
  assert.deepEqual((await announce("1", notices, { resolve: async () => "1", notify: async () => ({ duplicate: true }) })).notices, [{ duplicate: true }]);
});

test("announce never throws: a portal that refuses or a SAP that cannot say who the customer is is an outcome", async () => {
  const notices = [receiptNotice("receiptApprove", RECEIPT)];
  const refused = await announce("1", notices, { resolve: async () => "1", notify: async () => { throw new Error("HTTP 409"); } });
  assert.deepEqual(refused, { notices: [{ error: "HTTP 409" }] });
  const unknown = await announce("1", notices, { resolve: async () => { throw new Error("SAP is down"); } });
  assert.deepEqual(unknown, { error: "SAP is down" });
  assert.deepEqual(await announce("1", [], {}), { skipped: "nothing to tell the portal" });
});

test("announceCommand runs in the background and swallows a broken workspace", async () => {
  assert.deepEqual(await announceCommand({ action: "receiptApprove", s: null, pre: null, payload: {} }, { resolve: async () => "1", notify: async () => ({}) }), []);
  const sent = [];
  const out = await announceCommand(
    { action: "receiptReject", s: ws(RECEIPT), pre: { receiptDecision: { srNo: "30000005" } }, payload: { id: "RCT-1" }, by: "checker1" },
    { resolve: async () => "106", notify: async (b) => (sent.push(b), {}) },
  );
  assert.equal(out.length, 1);
  assert.match(sent[0].source_key, /:rejected:/);
});

test("a partner's PORTAL id is read once and remembered", async () => {
  setRequestIdLookup(async () => []); // no LasWebTP row: an LAS-made customer with no PORTAL- id is no portal customer
  forgetPortalIds();
  let reads = 0;
  const read = async () => (reads++, { externalId: "PORTAL-106" });
  assert.equal(await portalIdOf("0000700121", { read }), "106");
  assert.equal(await portalIdOf("700121", { read }), "106");
  assert.equal(reads, 1);
  forgetPortalIds();
  assert.equal(await portalIdOf("700500", { read: async () => ({ externalId: "" }) }), ""); // an LAS-made customer
  assert.equal(await portalIdOf("700501", { read: async () => ({ externalId: "SOMETHING-ELSE" }) }), "");
});

test("a customer with no PORTAL- id is told by its one customer request's RequestID (portal-customer-id.mjs)", async () => {
  forgetPortalIds();
  const previous = setRequestIdLookup(async (bp) => (bp === "700815" || bp === "0000700815" ? ["CR00000107"] : []));
  try {
    assert.equal(await portalIdOf("700815", { read: async () => ({ externalId: "" }) }), "CR00000107");
  } finally {
    setRequestIdLookup(previous);
    forgetPortalIds();
  }
});

test("an invoice's status is read from the dues of its own deal, flow and date", () => {
  const row = { companyCode: "1000", disbursementNo: "70000001", flowType: "1200", dueDate: "2026-11-30", gstFlows: [] };
  const due = (remaining, flowAmount = 100, extra = {}) => ({ companyCode: "1000", disbursementNo: "70000001", flowType: "1200", payDate: "2026-11-30", dueDate: "2026-11-30", remaining, flowAmount, ...extra });
  assert.equal(invoiceStatus([row], null, "2026-12-05"), "issued"); // dues unreadable: nothing is claimed
  assert.equal(invoiceStatus([row], [], "2026-12-05"), "issued");
  assert.equal(invoiceStatus([row], [due(0)], "2026-12-05"), "paid");
  assert.equal(invoiceStatus([row], [due(100)], "2026-12-05"), "overdue");
  assert.equal(invoiceStatus([row], [due(100)], "2026-11-20"), "issued");
  assert.equal(invoiceStatus([row], [due(40)], "2026-11-20"), "partially_paid");
  // Another deal's, another flow's or another date's dues never count.
  assert.equal(invoiceStatus([row], [due(0, 100, { disbursementNo: "70000002" })], "2026-12-05"), "issued");
  assert.equal(invoiceStatus([row], [due(0, 100, { flowType: "1110" })], "2026-12-05"), "issued");
  assert.equal(invoiceStatus([row], [due(0, 100, { payDate: "2026-10-31", dueDate: "2026-10-31" })], "2026-12-05"), "issued");
  // A fee's GST flows are part of it: one still owing keeps it open.
  const fee = { ...row, flowType: "1900", gstFlows: [{ flowType: "1915" }] };
  const feeDue = (flowType, remaining) => due(remaining, 100, { flowType });
  assert.equal(invoiceStatus([fee], [feeDue("1900", 0), feeDue("1915", 18)], "2026-12-05"), "overdue");
  assert.equal(invoiceStatus([fee], [feeDue("1900", 0), feeDue("1915", 0)], "2026-12-05"), "paid");
});

const SANCTION = { id: "APP-1", companyCode: "9990", partner: "0000700784", sapSrNo: "10000254", sanctionNo: "100132", sanction: 624575, currency: "INR", startDate: "2026-11-18", endDate: "2029-11-30" };
const DRAWDOWN = { id: "REQ-1", proposalId: "APP-1", amount: 20000, sapSrNo: "10000257", sapInstrument: { number: "80000017", companyCode: "9990" }, terms: { startDate: "2026-11-19", endDate: "2029-11-30" }, remark: "the maker's private note" };

test("a drawdown the maker raises tells its customer at once, with the numbers they see on their screens and nothing private", () => {
  const events = eventsOfCommand({
    action: "drawdownRequest",
    s: { requests: [DRAWDOWN], proposals: [SANCTION] },
    pre: { lasDrawdown: { companyCode: "9990", srNo: "10000257" } },
    payload: { proposalId: "APP-1" },
    by: "maker1",
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].partner, "700784");
  const n = events[0].notices[0];
  assert.equal(n.type, "drawdown");
  assert.match(n.source_key, /^drawdown:9990-10000257:raised:/);
  assert.equal(n.subject, "Drawdown request 10000257 raised by your relationship manager");
  assert.match(n.summary, /for Rs\.20,000\.00 was raised by your relationship manager and is with the checker/);
  assert.match(n.body, /Sanction No\.: 100132/);
  assert.equal(n.application_ref, "9990-10000257");
  assert.doesNotMatch(JSON.stringify(n), /private note|0000700784/);
});

test("the checker's Reject and Pushback tell the customer; an Approve is the memo's job, not this module's", () => {
  const s = { requests: [DRAWDOWN], proposals: [SANCTION] };
  const stage = (decision) => eventsOfCommand({ action: "requestDecide", s, pre: { lasDrawdownStatus: { srNo: "10000257" } }, payload: { id: "REQ-1", decision }, by: "checker1" })[0]?.notices[0];
  assert.match(stage("Reject").source_key, /:rejected:/);
  assert.equal(stage("Reject").subject, "Drawdown request 10000257 not approved");
  assert.match(stage("Pushback").source_key, /:returned:/);
  assert.equal(stage("Approve"), undefined);
});

test("a maker's edit or correction of a drawdown, and of a sanction, each make their own notice", () => {
  const s = { requests: [DRAWDOWN], proposals: [SANCTION] };
  assert.match(eventsOfCommand({ action: "drawdownEdit", s, pre: { drawdownEdition: { srNo: "10000257" } }, payload: { id: "REQ-1" } })[0].notices[0].source_key, /:updated:/);
  assert.match(eventsOfCommand({ action: "drawdownResubmit", s, pre: { drawdownResubmission: { srNo: "10000257" } }, payload: { id: "REQ-1" } })[0].notices[0].source_key, /:resubmitted:/);
  const sanction = (action, pre = {}) => eventsOfCommand({ action, s, pre, payload: { id: "APP-1" }, by: "maker1" })[0].notices[0];
  assert.equal(sanction("proposalCreate", { lasSanction: { srNo: "10000254", companyCode: "9990" } }).subject, "Loan application 10000254 raised by your relationship manager");
  assert.match(sanction("proposalResubmit").source_key, /^sanction:9990-10000254:resubmitted:/);
  assert.match(sanction("proposalReject").summary, /was not approved\./);
  assert.match(sanction("proposalReverse").subject, /returned to your relationship manager for correction$/);
  // An action that is no step of the customer's (a delete, an agreement) or has no SAP number is silent.
  assert.equal(loanNotice("proposalDelete", { p: SANCTION, srNo: "1" }), null);
  assert.equal(loanNotice("drawdownRequest", { request: { ...DRAWDOWN, sapSrNo: "" }, p: SANCTION }), null);
});

test("the maker's send of a sanction to the checker is told as 'sent'; the checker's approval of it is not", () => {
  const s = { requests: [], proposals: [SANCTION] };
  const sent = eventsOfCommand({ action: "proposalAdvance", s, pre: {}, payload: { id: "APP-1" }, by: "maker1" });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].partner, "700784");
  assert.equal(sent[0].notices.length, 1);
  const n = sent[0].notices[0];
  assert.equal(n.type, "sanction");
  assert.match(n.source_key, /^sanction:9990-10000254:sent:/);
  assert.equal(n.application_ref, "9990-10000254");
  assert.equal(n.subject, "Loan application 10000254 submitted for approval");
  assert.match(n.summary, /has been submitted for approval by LAS Maker\.$/);
  // approve:false and an absent flag are both the send; only approve === true is the checker's.
  assert.equal(eventsOfCommand({ action: "proposalAdvance", s, pre: {}, payload: { id: "APP-1", approve: false } }).length, 1);
  assert.equal(eventsOfCommand({ action: "proposalAdvance", s, pre: {}, payload: { id: "APP-1", approve: true }, by: "checker1" }).length, 0);
});

/* Limit Monitoring's three actions against a collateral shortfall (2026-11-19): a sale of securities, collateral added, a repayment. */
const SALE = {
  companyCode: "9990",
  srNo: "10000249",
  sanctionNo: "100132",
  customerNo: "0000700784",
  saleReqNo: "20000005",
  shortfall: 12000.5,
  currency: "INR",
  lines: [{ security: "STATE BANK OF INDIA", isin: "INE062A01020", proposedQty: 40, approvedQty: 30 }, { security: "ZERO LTD", proposedQty: 0 }],
};

test("a collateral sale tells the customer each step: the sanction, its own request number, the securities, the status and when", () => {
  for (const [stage, status] of [["initiated", "Initiated"], ["approved", "Approved"], ["rejected", "Not approved"], ["settled", "Completed"]]) {
    const n = saleNotice(stage, SALE, "maker1");
    assert.equal(n.type, "collateral");
    assert.equal(n.sanction_no, "100132");
    assert.match(n.source_key, new RegExp(`^collateral-sale:100132:20000005:${stage}$`)); // one per step: a repeat is the portal's duplicate
    assert.match(n.subject, /^Collateral sale .* on Sanction 100132$/);
    assert.match(n.body, /Sanction No\.: 100132/);
    assert.match(n.body, /Reference: 20000005/);
    assert.match(n.body, new RegExp(`Status: ${status}`));
    assert.match(n.body, /Date and time: \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
    assert.match(n.body, /Shortfall: Rs\.12,000\.50/);
    assert.match(n.body, /STATE BANK OF INDIA \(INE062A01020\) × 30/); // the approved quantity, and only a line with something to sell
    assert.doesNotMatch(n.body, /ZERO LTD/);
    assert.doesNotMatch(JSON.stringify(n), /maker1.*body|0000700784/);
  }
  assert.equal(saleNotice("initiated", { ...SALE, sanctionNo: "" }), null);
  assert.equal(saleNotice("unknown", SALE), null);
});

test("a sale is told to its own customer only, through the outbox, and never throws", async () => {
  const sent = [];
  const out = await announceSale("initiated", SALE, "maker1", { resolve: async (partner) => (partner === "0000700784" ? "117" : ""), notify: async (b) => (sent.push(b), {}) });
  assert.deepEqual(out, { notices: [{ pushed: true }] });
  assert.equal(sent[0].portal_id, "117");
  assert.equal(sent[0].type, "collateral");
  // Another customer's sale does not reach 117.
  await announceSale("initiated", { ...SALE, customerNo: "0000700999" }, "maker1", { resolve: async (partner) => (partner === "0000700784" ? "117" : ""), notify: async (b) => sent.push(b) });
  assert.equal(sent.length, 1);
  assert.deepEqual(await announceSale("initiated", SALE, "m", { resolve: async () => { throw new Error("SAP is down"); } }), { error: "SAP is down" });
});

test("collateral added to a sanction tells its customer, and the checker's decision tells them too", () => {
  const s = { proposals: [{ id: "APP-1", partner: "0000700784", sanctionNo: "100132" }] };
  const added = eventsOfCommand({ action: "collateralAddition", s, pre: { collateralAddition: { lines: ["STATE BANK OF INDIA", "INFOSYS"], tpiStatus: "Initiated" } }, payload: { id: "APP-1" }, by: "maker1" });
  assert.equal(added[0].partner, "700784");
  const n = added[0].notices[0];
  assert.equal(n.type, "collateral");
  assert.equal(n.subject, "Additional collateral added on Sanction 100132");
  assert.match(n.body, /Securities: STATE BANK OF INDIA, INFOSYS/);
  assert.match(n.body, /Status: Added, awaiting approval/);
  const approved = eventsOfCommand({ action: "collateralAdditionDecide", s, pre: { securityDeals: [{ number: "1" }] }, payload: { id: "APP-1", decision: "Approve" } });
  assert.match(approved[0].notices[0].subject, /approved on Sanction 100132$/);
  const rejected = eventsOfCommand({ action: "collateralAdditionDecide", s, pre: { removed: ["INFOSYS"] }, payload: { id: "APP-1", decision: "Reject" } });
  assert.match(rejected[0].notices[0].body, /Securities: INFOSYS/);
  assert.equal(eventsOfCommand({ action: "collateralAdditionDecide", s, pre: {}, payload: { id: "APP-1", decision: "Other" } }).length, 0);
  assert.equal(eventsOfCommand({ action: "collateralAddition", s, pre: {}, payload: { id: "NOT-THEIRS" } }).length, 0);
});

test("a repayment against the facility: initiated by the maker, performed when the checker approves, each to its own customer", () => {
  const initiated = eventsOfCommand({
    action: "prepaymentSubmit",
    s: {},
    pre: { prepayment: { prepaymentNo: "PP-7" } },
    payload: { customer: "0000700784", sanctionNo: "100132", disbursementNo: "80000017", prepaymentAmount: 12000.5, prepaymentDate: "2026-11-19" },
    by: "maker1",
  });
  assert.equal(initiated[0].partner, "700784");
  const n = initiated[0].notices[0];
  assert.equal(n.subject, "Repayment initiated on Sanction 100132");
  assert.equal(n.source_key, "collateral-repayment:100132:PP-7:initiated");
  assert.equal(n.type, "collateral", "a prepayment is CommType collateral, listed under Prepayment");
  assert.match(n.body, /Amount: Rs\.12,000\.50/);
  assert.match(n.body, /Drawdown No\.: 80000017/);
  // An approval names the deal; its drawdown names the customer and the sanction.
  const s = { requests: [{ id: "REQ-1", proposalId: "APP-1", sapInstrument: { number: "0080000017" } }], proposals: [{ id: "APP-1", partner: "0000700784", sanctionNo: "100132" }] };
  const performed = eventsOfCommand({ action: "prepaymentApprove", s, pre: { prepayment: { prepaymentNo: "PP-7", deal: "80000017", postedAmount: 12000.5 } }, payload: { id: "9990/PP-7" }, by: "checker1" });
  assert.equal(performed[0].partner, "700784");
  assert.equal(performed[0].notices[0].source_key, "collateral-repayment:100132:PP-7:performed");
  assert.match(performed[0].notices[0].body, /Status: Performed/);
  // Without a number, or a customer it can name, nothing is told.
  assert.equal(eventsOfCommand({ action: "prepaymentSubmit", s: {}, pre: { prepayment: {} }, payload: { customer: "1" } }).length, 0);
  assert.equal(eventsOfCommand({ action: "prepaymentApprove", s: { requests: [], proposals: [] }, pre: { prepayment: { prepaymentNo: "PP-8", deal: "999" } }, payload: {} }).length, 0);
});

test("collateralNotice needs a sanction and keys an action without a number of its own by the moment", () => {
  assert.equal(collateralNotice("addition:added", { sanctionNo: "" }), null);
  const a = collateralNotice("addition:added", { sanctionNo: "100132" });
  assert.match(a.source_key, /^collateral-addition:100132:added:[a-z0-9]+$/);
});
