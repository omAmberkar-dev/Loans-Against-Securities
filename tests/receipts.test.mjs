import test from "node:test";
import assert from "node:assert/strict";
import { seed } from "./helpers/sample-workspace.mjs";
import { command, today } from "../server/services/index.mjs";
import { COLLECTION_PURPOSES as SERVER_PURPOSES, UTR_TYPES as SERVER_UTR_TYPES } from "../server/services/receipts.mjs";
import {
  COLLECTION_PURPOSES,
  UTR_TYPES,
  purposeLabel,
  statusLabel,
  utrTypeLabel,
} from "../src/pages/collections/receiptCodes.js";
import {
  companyOptions,
  customerOptions,
  disbursementOptions,
  eligibleDisbursements,
  eligibleSanctions,
  reconcile,
  sanctionOptions,
} from "../src/pages/collections/receiptOptions.js";

const maker = { username: "maker", role: "maker" },
  checker = { username: "checker", role: "checker" },
  admin = { username: "admin", role: "admin" };

/* One command in a transaction: a refused command changes nothing, as in the server. */
function tx(s, u, a, b) {
  const next = structuredClone(s);
  const r = command(next, u, a, b);
  Object.assign(s, next);
  return r;
}
/* A facility with the SAP links a receipt carries, and an approved drawdown to name. */
function facility(s, pid = "P2026-001") {
  const p = s.proposals.find((x) => x.id === pid);
  p.companyCode = "1000";
  p.partner = "0700000121";
  p.partnerDesc = "Acme Infra Limited";
  p.sanctionNo = "100352";
  // Approved in SAP: its TRM deal is the receipt's DisbursementNo.
  const d = { id: "DRW-1", type: "Drawdown", proposalId: pid, status: "Approved", amount: 1, createdBy: "maker", sapSrNo: "10000035", sapInstrument: { number: "70000008", companyCode: "1000" } };
  s.requests.push(d);
  return { p, d };
}
const row = (d, over = {}) => ({
  companyCode: "1000",
  customer: "0700000121",
  sanctionNo: "100352",
  disbursement: d.id,
  purpose: "08",
  utrType: "R",
  utrNo: "HDFCR52026111100000001",
  date: today(),
  amount: 1000,
  ...over,
});
const submit = (s, rows, u = maker) => tx(s, u, "receiptSubmit", { receipts: rows });

test("UTR Type and Purpose of Collection are exactly the specified lists, as strings", () => {
  assert.deepEqual(
    UTR_TYPES.map((o) => [o.value, o.label]),
    [
      ["R", "RTGS"],
      ["N", "NEFT"],
      ["C", "Cheque"],
      ["F", "Fund Transfer (Internal Transfers - Same Bank)"],
      ["A", "ACH-ECS-Bank Mandate"],
      ["I", "IMPS"],
      ["O", "Other Online modes"],
      ["T", "Control Bank (Within TCL)"],
    ],
  );
  assert.deepEqual(
    COLLECTION_PURPOSES.map((o) => [o.value, o.label]),
    [
      ["01", "FD Liquidation"],
      ["02", "FD Creation"],
      ["03", "From Escrow A/c"],
      ["04", "Asset Sold/Repo Sale"],
      ["05", "Settlement"],
      ["06", "Full prepayment"],
      ["07", "Balance Transfer"],
      ["08", "Overdue"],
      ["09", "Partial Prepayment"],
    ],
  );
  for (const o of COLLECTION_PURPOSES) assert.equal(typeof o.value, "string");
  // The screens and the server keep one list.
  assert.deepEqual(UTR_TYPES, SERVER_UTR_TYPES);
  assert.deepEqual(COLLECTION_PURPOSES, SERVER_PURPOSES);
  assert.equal(utrTypeLabel("F"), "Fund Transfer (Internal Transfers - Same Bank)");
  assert.equal(purposeLabel("08"), "Overdue");
  assert.equal(statusLabel("Pending"), "Awaiting approval");
});

test("a maker submits several receipts at once: each its own awaiting record with the codes sent", () => {
  const s = seed();
  const { d } = facility(s);
  const before = s.receipts.length;
  const { id } = submit(s, [
    row(d, { utrNo: "HDFCR52026111100000101", purpose: "05", utrType: "R", amount: 1000 }),
    row(d, { utrNo: "UTRB0002", purpose: "08", utrType: "F", amount: 2500.5 }),
    row(d, { utrNo: "UTRC0003", purpose: "07", utrType: "O", amount: 300 }),
  ]);
  const ids = id.split(", ");
  assert.equal(ids.length, 3);
  assert.equal(new Set(ids).size, 3);
  assert.equal(s.receipts.length, before + 3);
  const made = ids.map((i) => s.receipts.find((r) => r.id === i));
  assert.deepEqual(made.map((r) => r.status), ["Pending", "Pending", "Pending"]);
  assert.equal(new Set(made.map((r) => r.batchId)).size, 1);
  // Technical codes, not descriptions; leading zeros kept.
  assert.deepEqual(made.map((r) => [r.purpose, r.utrType]), [["05", "R"], ["08", "F"], ["07", "O"]]);
  assert.deepEqual(made.map((r) => r.amount), [1000, 2500.5, 300]);
  assert.equal(made[0].createdBy, "maker");
  assert.equal(made[0].disbursementNo, "70000008");
  assert.equal(made[0].customerName, "Acme Infra Limited");
});

test("a submission is whole or nothing, and every bad entry is named", () => {
  const s = seed();
  const { d } = facility(s);
  const before = structuredClone(s.receipts);
  assert.throws(
    () =>
      submit(s, [
        row(d, { utrNo: "HDFCR52026111100000011" }),
        row(d, { utrNo: "HDFCR52026111100000012", purpose: "1" }), // not the code "01"
        row(d, { utrNo: "HDFCR52026111100000013", utrType: "RTGS" }), // a description, not the code
        row(d, { utrNo: "HDFCR52026111100000014", amount: 0 }),
        row(d, { utrNo: "HDFCR52026111100000015", date: "not-a-date" }),
        row(d, { utrNo: "" }),
        row(d, { utrNo: "HDFCR52026111100000011" }), // the same UTR twice in one submission
      ]),
    (e) =>
      /Receipt 2: Purpose of Collection "1" is not one of the listed values\./.test(e.message) &&
      /Receipt 3: UTR Type "RTGS" is not one of the listed values\./.test(e.message) &&
      /Receipt 4:/.test(e.message) &&
      /Receipt 5:/.test(e.message) &&
      /Receipt 6: UTR No\. is required\./.test(e.message) &&
      /Receipt 7: UTR No\. HDFCR52026111100000011 has already been recorded\./.test(e.message) &&
      !/Receipt 1:/.test(e.message),
  );
  // The valid first entry was not stored either.
  assert.deepEqual(s.receipts, before);
  assert.throws(() => submit(s, []), /at least one receipt/);
});

test("a receipt may be dated in the future", () => {
  const s = seed();
  const { d } = facility(s);
  const later = new Date(Date.parse(today()) + 30 * 86400000).toISOString().slice(0, 10);
  const { id } = submit(s, [row(d, { utrNo: "HDFCR52026111100000021", date: later })]);
  assert.equal(s.receipts.find((r) => r.id === id).date, later);
});

test("a receipt must name a real approved sanction of its customer and one of its approved disbursements", () => {
  const s = seed();
  const { d } = facility(s);
  assert.throws(() => submit(s, [row(d, { sanctionNo: "999999" })]), /has no LAS application/);
  assert.throws(() => submit(s, [row(d, { customer: "0700000999" })]), /does not belong to customer/);
  assert.throws(() => submit(s, [row(d, { disbursement: "DRW-NOPE" })]), /is not a drawdown of sanction/);
  d.status = "Pending";
  assert.throws(() => submit(s, [row(d)]), /has not been approved/);
  // SAP's padded customer number is the same customer.
  d.status = "Approved";
  submit(s, [row(d, { customer: "700000121" })]);
});

test("Sanction is required and Disbursement optional; a receipt stored without a sanction is approved but not allocated", () => {
  const s = seed();
  const { d } = facility(s);
  // A sanction with no disbursement: allocated on the sanction as before.
  const onSanction = submit(s, [row(d, { utrNo: "HDFCR52026111100000031", disbursement: "" })]).id;
  const r1 = s.receipts.find((r) => r.id === onSanction);
  assert.deepEqual([r1.proposalId, r1.sanctionNo, r1.disbursementId, r1.disbursementNo], ["P2026-001", "100352", "", ""]);
  tx(s, checker, "receiptApprove", { id: onSanction });
  tx(s, checker, "receiptAllocate", { id: onSanction });
  assert.equal(s.receipts.find((r) => r.id === onSanction).status, "Allocated");

  // No sanction: refused (human, 2026-11-11: receipts are taken against a sanction's invoiced dues).
  assert.throws(() => submit(s, [row(d, { utrNo: "HDFCR52026111100000032", sanctionNo: "", disbursement: undefined })]), /Receipt 1: Sanction is required/);
  assert.throws(() => submit(s, [row(d, { utrNo: "HDFCR52026111100000033", sanctionNo: "" })]), /Sanction is required/);

  // One stored before the rule, with no sanction, is approved but cannot be allocated.
  const legacy = submit(s, [row(d, { utrNo: "HDFCR52026111100000034", disbursement: "" })]).id;
  Object.assign(s.receipts.find((r) => r.id === legacy), { proposalId: null, sanctionNo: "" });
  tx(s, checker, "receiptApprove", { id: legacy });
  assert.throws(() => tx(s, checker, "receiptAllocate", { id: legacy }), /has no sanction, so it cannot be allocated/);
  assert.equal(s.receipts.find((r) => r.id === legacy).status, "Approved");
});

test("only a maker submits; only a checker decides; only a checker allocates", () => {
  const s = seed();
  const { d } = facility(s);
  assert.throws(() => submit(s, [row(d)], checker), /role cannot/);
  const { id } = submit(s, [row(d)]);
  assert.throws(() => tx(s, maker, "receiptApprove", { id }), /role cannot/);
  assert.throws(() => tx(s, maker, "receiptReject", { id, reason: "x" }), /role cannot/);
  tx(s, checker, "receiptApprove", { id });
  // The maker cannot allocate, and the refusal changes nothing.
  assert.throws(() => tx(s, maker, "receiptAllocate", { id, principal: true }), /role cannot/);
  assert.equal(s.receipts.find((x) => x.id === id).status, "Approved");
  tx(s, checker, "receiptAllocate", { id, principal: true });
  const r = s.receipts.find((x) => x.id === id);
  assert.deepEqual([r.status, r.allocatedBy], ["Allocated", "checker"]);
  assert.throws(() => tx(s, checker, "receiptAllocate", { id }), /already been allocated/);
  assert.throws(() => tx(s, maker, "receiptAllocate", { id }), /role cannot/);
  // Admin holds both roles, as for every other checker command.
  const second = submit(s, [row(d, { utrNo: "HDFCR52026111100000002" })]).id;
  tx(s, checker, "receiptApprove", { id: second });
  tx(s, admin, "receiptAllocate", { id: second });
});

test("a pending or rejected receipt cannot be allocated; approval and rejection happen once", () => {
  const s = seed();
  const { d } = facility(s);
  const pending = submit(s, [row(d, { utrNo: "HDFCR52026111100000041" })]).id;
  assert.throws(() => tx(s, checker, "receiptAllocate", { id: pending }), /Only an approved receipt/);
  assert.equal(s.receipts.find((r) => r.id === pending).status, "Pending");

  tx(s, checker, "receiptApprove", { id: pending });
  assert.throws(() => tx(s, checker, "receiptApprove", { id: pending }), /already been processed/);
  assert.throws(() => tx(s, checker, "receiptReject", { id: pending, reason: "late" }), /already been processed/);

  const bad = submit(s, [row(d, { utrNo: "HDFCR52026111100000051" })]).id;
  assert.throws(() => tx(s, checker, "receiptReject", { id: bad, reason: "  " }), /Rejection reason is required/);
  tx(s, checker, "receiptReject", { id: bad, reason: "UTR not on the statement" });
  const rejected = s.receipts.find((r) => r.id === bad);
  assert.deepEqual([rejected.status, rejected.reason, rejected.rejectedBy], ["Rejected", "UTR not on the statement", "checker"]);
  assert.throws(() => tx(s, checker, "receiptAllocate", { id: bad }), /Only an approved receipt/);
  assert.throws(() => tx(s, checker, "receiptApprove", { id: bad }), /already been processed/);
  // A rejected receipt's UTR may be entered again.
  submit(s, [row(d, { utrNo: "HDFCR52026111100000051" })]);
});

test("maker and checker must be different people", () => {
  const s = seed();
  const { d } = facility(s);
  const { id } = submit(s, [row(d)], admin);
  assert.throws(() => tx(s, admin, "receiptApprove", { id }), /different users/);
  assert.throws(() => tx(s, admin, "receiptReject", { id, reason: "x" }), /different users/);
  tx(s, checker, "receiptApprove", { id });
});

test("allocation needs no second approval, is persisted, and cannot be repeated", () => {
  const s = seed();
  const { d } = facility(s);
  s.loans[0].accrued = 1000;
  tx(s, maker, "invoice", { proposalId: "P2026-001" });
  const { id } = submit(s, [row(d, { amount: 1000 })]);
  tx(s, checker, "receiptApprove", { id });
  const approved = s.receipts.find((r) => r.id === id);
  assert.equal(approved.status, "Approved");
  assert.deepEqual(approved.allocations, []);

  tx(s, checker, "receiptAllocate", { id, principal: false });
  const done = s.receipts.find((r) => r.id === id);
  assert.equal(done.status, "Allocated"); // one step from Approved: no approval of the allocation
  assert.equal(done.allocatedBy, "checker");
  assert.equal(done.allocatedOn, today());
  assert.equal(done.allocations.reduce((a, x) => a + x.amount, 0), 1000);
  assert.equal(s.invoices[0].balance, 0);
  assert.throws(() => tx(s, checker, "receiptAllocate", { id }), /already been allocated/);
  assert.equal(s.invoices[0].balance, 0);
});

test("the dropdown lists: eligibility, dependencies and clearing a parent's children", () => {
  const sanctionRecords = [
    { id: "1000/1", CompanyCode: "1000", SrNo: "1", SanctionNumber: "100037", BusinessPartner: "0700000121", BusinessPartnerDescription: "Acme", Status: "02", ApplicationId: "P1", SanctionName: "Acme LAS" },
    { id: "1000/2", CompanyCode: "1000", SrNo: "2", SanctionNumber: "100038", BusinessPartner: "0700000121", BusinessPartnerDescription: "Acme", Status: "02", ApplicationId: "P2", SanctionName: "Acme LAS 2" },
    { id: "1000/3", CompanyCode: "1000", SrNo: "3", SanctionNumber: "100039", BusinessPartner: "0700000555", BusinessPartnerDescription: "Beta", Status: "02", ApplicationId: "P3", SanctionName: "Beta LAS" },
    { id: "9990/4", CompanyCode: "9990", SrNo: "4", SanctionNumber: "100040", BusinessPartner: "0700000121", BusinessPartnerDescription: "Acme", Status: "02", ApplicationId: "P4", SanctionName: "Acme 9990" },
    // Not eligible: pending, rejected, returned, no LAS application, no number.
    { id: "1000/5", CompanyCode: "1000", SrNo: "5", SanctionNumber: "", BusinessPartner: "0700000121", Status: "02", ApplicationId: "P5" },
    { id: "1000/6", CompanyCode: "1000", SrNo: "6", SanctionNumber: "100041", BusinessPartner: "0700000121", Status: "01", ApplicationId: "P6" },
    { id: "1000/7", CompanyCode: "1000", SrNo: "7", SanctionNumber: "100042", BusinessPartner: "0700000121", Status: "03", ApplicationId: "P7" },
    { id: "1000/8", CompanyCode: "1000", SrNo: "8", SanctionNumber: "100043", BusinessPartner: "0700000121", Status: "04", ApplicationId: "P8" },
    { id: "1000/9", CompanyCode: "1000", SrNo: "9", SanctionNumber: "100044", BusinessPartner: "0700000121", Status: "02", ApplicationId: "" },
  ];
  const drawdownRecords = [
    { id: "1000/10", companyCode: "1000", srNo: "10", businessPartner: "0700000121", sanctionNo: "100037", status: "Approved", proposalId: "P1", amount: 500000 },
    { id: "1000/11", companyCode: "1000", srNo: "11", businessPartner: "0700000121", sanctionNo: "100038", status: "Approved", proposalId: "P2", amount: 100 },
    { id: "1000/12", companyCode: "1000", srNo: "12", businessPartner: "0700000121", sanctionNo: "100037", status: "Pending", proposalId: "P1", amount: 100 },
    { id: "1000/13", companyCode: "1000", srNo: "13", businessPartner: "0700000121", sanctionNo: "100037", status: "Rejected", proposalId: "P1", amount: 100 },
    { id: "1000/14", companyCode: "1000", srNo: "14", businessPartner: "0700000121", sanctionNo: "100037", status: "Approved", proposalId: "", amount: 100 },
  ];
  const sanctions = eligibleSanctions(sanctionRecords);
  const disbursements = eligibleDisbursements(drawdownRecords);
  assert.deepEqual(sanctions.map((s) => s.value), ["100037", "100038", "100039", "100040"]);
  assert.deepEqual(disbursements.map((d) => d.value), ["1000/10", "1000/11"]);

  const partners = [
    { partner: "700000121", name: "Acme Infra Limited" }, // SAP's list may carry no padding
    { partner: "0700000555", name: "Beta Finance" },
    { partner: "0700000777", name: "No sanction Ltd" },
  ];
  // Company Code → Customer: only the company's customers, named from SAP's list; the
  // technical code is the one the sanction carries.
  assert.deepEqual(customerOptions(partners, sanctions, "1000").map((c) => c.value), ["0700000121", "0700000555"]);
  assert.match(customerOptions(partners, sanctions, "1000")[0].label, /^0700000121 – Acme Infra Limited$/);
  assert.deepEqual(customerOptions(partners, sanctions, "9990").map((c) => c.value), ["0700000121"]);
  assert.deepEqual(customerOptions(partners, sanctions, ""), []);
  // Customer → Sanction, Sanction → Disbursement.
  assert.deepEqual(sanctionOptions(sanctions, "1000", "0700000121").map((s) => s.value), ["100037", "100038"]);
  assert.deepEqual(sanctionOptions(sanctions, "1000", "700000121").map((s) => s.value), ["100037", "100038"]);
  assert.deepEqual(sanctionOptions(sanctions, "1000", "").map((s) => s.value), []);
  assert.deepEqual(disbursementOptions(disbursements, "1000", "100037").map((d) => d.value), ["1000/10"]);
  assert.deepEqual(disbursementOptions(disbursements, "1000", "100038").map((d) => d.value), ["1000/11"]);
  assert.deepEqual(disbursementOptions(disbursements, "1000", ""), []);
  assert.deepEqual(companyOptions([{ code: "1000", name: "NIIF IFL" }, { code: "9990", name: "" }]).map((c) => c.label), ["1000 – NIIF IFL", "9990"]);

  // Changing a parent clears the children it makes invalid, and only those.
  const pools = { partners, sanctions, disbursements };
  const full = { companyCode: "1000", customer: "0700000121", sanctionNo: "100037", disbursement: "1000/10", utrNo: "keep" };
  assert.deepEqual(reconcile(full, pools), full);
  assert.deepEqual(reconcile({ ...full, sanctionNo: "100038" }, pools).disbursement, "");
  assert.deepEqual(reconcile({ ...full, customer: "0700000555" }, pools), { ...full, customer: "0700000555", sanctionNo: "", disbursement: "" });
  assert.deepEqual(reconcile({ ...full, companyCode: "9990" }, pools), { ...full, companyCode: "9990", sanctionNo: "", disbursement: "" });
  assert.equal(reconcile({ ...full, companyCode: "" }, pools).customer, "");
});


test("the invoice rule: which purposes need an invoiced due, and which flows are one", async () => {
  const { INVOICE_EXEMPT_PURPOSES, needsInvoice, openInvoicedDue } = await import("../src/utils/invoicedDues.js");
  const { COLLECTION_PURPOSES } = await import("../server/services/receipts.mjs");
  // Every exempt purpose is a listed one; the rest of the list needs an invoice.
  assert.ok(INVOICE_EXEMPT_PURPOSES.every((c) => COLLECTION_PURPOSES.some((p) => p.value === c)));
  assert.deepEqual(COLLECTION_PURPOSES.filter((p) => needsInvoice(p.value)).map((p) => p.value), ["01", "02", "03", "08"]);
  const due = { flowType: "1200", direction: "+", amount: 1000, postingStatus: "2", settlement: "unpaid" };
  assert.equal(openInvoicedDue(due), true);
  assert.equal(openInvoicedDue({ ...due, settlement: "partial" }), true);
  // T008 unreadable: invoiced, paid or not cannot be told, so it still counts.
  assert.equal(openInvoicedDue({ ...due, settlement: null }), true);
  assert.equal(openInvoicedDue({ ...due, settlement: "paid" }), false);
  assert.equal(openInvoicedDue({ ...due, postingStatus: "1" }), false);
  // Money paid out (the disbursement) and a prepayment are never dues.
  assert.equal(openInvoicedDue({ ...due, flowType: "1100", direction: "-" }), false);
  assert.equal(openInvoicedDue({ ...due, flowType: "1108" }), false);
  assert.equal(openInvoicedDue({ ...due, amount: 0 }), false);
});

test("purposes 01-04 are no longer offered: a new or corrected receipt with one is refused, an old one is still named", async () => {
  const { PURPOSE_OPTIONS, RETIRED_PURPOSES } = await import("../server/services/receipts.mjs");
  const screen = await import("../src/pages/collections/receiptCodes.js");
  // The dropdown's list: 05 to 09, the same on the screen and at the server.
  assert.deepEqual(PURPOSE_OPTIONS.map((o) => o.value), ["05", "06", "07", "08", "09"]);
  assert.deepEqual(screen.PURPOSE_OPTIONS, PURPOSE_OPTIONS);
  assert.deepEqual(screen.RETIRED_PURPOSES, RETIRED_PURPOSES);
  const s = seed();
  const { d } = facility(s);
  for (const [i, purpose] of RETIRED_PURPOSES.entries())
    assert.throws(() => submit(s, [row(d, { purpose, utrNo: `HDFCR5202611110000090${i}` })]), new RegExp(`Purpose of Collection "${purpose}" is not one of the listed values`));
  // A returned receipt raised with one takes another before it is resubmitted.
  const { id } = submit(s, [row(d, { utrNo: "HDFCR52026111100000990" })]);
  const r = s.receipts.find((x) => x.id === id);
  Object.assign(r, { purpose: "01", status: "Reversed" });
  const again = { id, purpose: "01", utrType: r.utrType, utrNo: r.utrNo, amount: r.amount };
  assert.throws(() => tx(s, maker, "receiptResubmit", again), /Purpose of Collection "01" is not one of the listed values/);
  tx(s, maker, "receiptResubmit", { ...again, purpose: "05" });
  assert.equal(s.receipts.find((x) => x.id === id).purpose, "05");
  // Its name is still known for the receipts already saved with it.
  assert.equal(screen.purposeLabel("01"), "FD Liquidation");
});
