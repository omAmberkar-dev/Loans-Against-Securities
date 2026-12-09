import test from "node:test";
import assert from "node:assert/strict";
import { SAP_APPROVAL, seed } from "./helpers/sample-workspace.mjs";
import {
  command,
  valuation,
  accrue,
  businessDate,
  snapshot,
  today,
  round,
  saleQuote,
  migrate,
} from "../server/services/index.mjs";

test("sale estimate covers the maintenance gap, not the whole drawing-power gap", () => {
  // P2026-003 is 26.5 L drawn against a 39.6 L pool: 6.7 L past its drawing power but
  // only 76 K past the maintenance value. Selling to cure the call therefore needs
  // 121 units, not the 745 it would take to get back inside the drawing power — each
  // unit sold raises 1,800 but also removes 1,170 of cover, so it nets 630.
  const quote = saleQuote(seed(), "P2026-003", "COL004");
  assert.equal(quote.quantity, 121);
  assert.equal(quote.proceeds, 217800);
  assert.equal(quote.projectedShortfall, 0);
});
const maker = { username: "maker", role: "maker" },
  checker = { username: "checker", role: "checker" },
  admin = { username: "admin", role: "admin" };

test("complete new application to disbursement, repayment, release and closure", () => {
  const s = seed();
  const p = tx(s, maker, "proposalCreate", {
    customerId: "C0001",
    productId: "LAS03",
    requested: 500000,
    rate: 12,
    tenure: 12,
    frequency: "Monthly",
    repayment: "Installment",
  });
  const c = tx(s, maker, "collateralAdd", {
    proposalId: p.id,
    securityId: "SEC02",
    quantity: 1000,
    depository: "NSDL",
    reference: "NEW-PLEDGE",
    expiry: "2030-01-01",
  });
  tx(s, maker, "proposalAdvance", { id: p.id });
  tx(s, maker, "proposalAdvance", { id: p.id });
  tx(s, checker, "proposalAdvance", { id: p.id }, SAP_APPROVAL);
  tx(s, maker, "proposalAdvance", { id: p.id, reference: "FEE" });
  tx(s, maker, "proposalAdvance", { id: p.id });
  tx(s, maker, "proposalAdvance", { id: p.id, reference: "AGREEMENT" });
  assert.throws(
    () => tx(s, maker, "proposalAdvance", { id: p.id }),
    /Confirmed pledges/,
  );
  assert.throws(
    () => tx(s, checker, "collateralConfirm", { id: c.id }),
    /depository pledge steps/,
  );
  tx(s, maker, "pledgeAdvance", { id: c.id });
  tx(s, maker, "pledgeAdvance", { id: c.id, reference: "OTP-1" });
  tx(s, maker, "pledgeAdvance", { id: c.id });
  tx(s, checker, "collateralConfirm", { id: c.id });
  tx(s, maker, "proposalAdvance", { id: p.id });
  const draw = tx(s, maker, "drawdownRequest", {
    ...sanctionTerms(s, p.id),
    proposalId: p.id,
    amount: 500000,
  });
  tx(s, checker, "requestDecide", { id: draw.id, decision: "Approve" });
  const l = s.loans.find((l) => l.proposalId === p.id);
  assert.equal(l.schedule.length, 12);
  assert.equal(l.principal, 500000);
  receive(s, p.id, { amount: 500000, principal: true, reference: "FINAL" });
  const release = tx(s, maker, "releaseRequest", {
    proposalId: p.id,
    collateralId: c.id,
    reference: "Final release",
  });
  tx(s, checker, "requestDecide", { id: release.id, decision: "Approve" });
  tx(s, checker, "closeLoan", { id: p.id });
  assert.equal(s.proposals.find((x) => x.id === p.id).stage, 90);
  assert.equal(s.loans.find((x) => x.id === l.id).status, "Closed");
});
test("limit revision is independently reviewed and reserves pending drawdowns", () => {
  const s = seed();
  const revision = tx(s, maker, "limitRequest", {
    proposalId: "P2026-001",
    amount: 1850000,
    reference: "Reduce limit",
  });
  tx(s, maker, "drawdownRequest", {
    ...sanctionTerms(s, "P2026-001"),
    proposalId: "P2026-001",
    amount: 100000,
  });
  assert.throws(
    () =>
      tx(s, checker, "requestDecide", { id: revision.id, decision: "Approve" }),
    /pending draws/,
  );
  assert.equal(s.proposals[0].sanction, 2000000);
});
/* A drawdown's terms as the form fills them in from its sanction: its dates, its rate,
   frequency and repayment type, and the one interest calculation. */
/* The day before the sanction's tenure runs out, for a sanction saved without an end date. */
function tenureEnd(p) {
  const d = new Date(new Date().toISOString().slice(0, 10));
  d.setUTCMonth(d.getUTCMonth() + p.tenure);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
function sanctionTerms(s, pid) {
  const p = s.proposals.find((x) => x.id === pid);
  return {
    startDate: p.startDate || new Date().toISOString().slice(0, 10),
    endDate: p.endDate || tenureEnd(p),
    interestCategory: "1",
    rate: p.rate,
    // SAP's codes: the sanction's frequency (Monthly "01", Quarterly "02"), ACT/365 "3", no month end.
    frequency: { Monthly: "01", Quarterly: "02" }[p.frequency],
    interestCalc: "3",
    monthEnd: "02",
    // Bullet: the principal at the end, no frequency or schedule (required since 2026-11-06).
    repaymentType: "02",
    repayment: p.repayment,
  };
}
function tx(s, u, a, b, pre) {
  const next = structuredClone(s);
  const r = command(next, u, a, b, pre);
  Object.assign(s, next);
  return r;
}
/* The receipt workflow (maker submits, checker approves, maker allocates) on a facility:
   the facility gets the SAP links a receipt carries (company code, customer, sanction)
   and an approved drawdown to name, as an approved SAP sanction has. */
function receiptRow(s, pid, { amount, reference }) {
  const p = s.proposals.find((x) => x.id === pid);
  p.companyCode ||= "1000";
  p.partner ||= "0700000001";
  p.sanctionNo ||= "SN-" + pid;
  let d = s.requests.find((r) => r.type === "Drawdown" && r.proposalId === pid && r.status === "Approved");
  if (!d) s.requests.push((d = { id: "DRW-" + pid, type: "Drawdown", proposalId: pid, status: "Approved", amount: 1, createdBy: "maker" }));
  // An RTGS UTR of the reference (human, 2026-11-11: UTRs are checked by type): 22 characters.
  const utrNo = ("HDFCR" + String(reference).toUpperCase().replace(/[^A-Z0-9]/g, "").padStart(17, "0")).slice(0, 22);
  return { companyCode: p.companyCode, customer: p.partner, sanctionNo: p.sanctionNo, disbursement: d.id, purpose: "08", utrType: "R", utrNo, date: today(), amount };
}
/* Submitted and approved, not yet allocated; tds is set on the stored record (the
   workflow's form has no TDS field, the ledger still checks it). */
function approvedReceipt(s, pid, { amount, tds = 0, reference }) {
  const { id } = tx(s, maker, "receiptSubmit", { receipts: [receiptRow(s, pid, { amount, reference })] });
  s.receipts.find((r) => r.id === id).tds = tds;
  tx(s, checker, "receiptApprove", { id });
  return id;
}
function receive(s, pid, { principal = true, ...r }) {
  const id = approvedReceipt(s, pid, r);
  tx(s, checker, "receiptAllocate", { id, principal });
  return id;
}
test("workbook equity and debt margins calculate per security", () => {
  const s = seed();
  assert.equal(valuation(s, "P2026-001").eligible, 2730000);
  // One Debt MF line: 1,200 units x 3,200 = 38.40 L of market value, admitted at the
  // debt-MF lending value. Derived, so a policy change does not need this edited.
  assert.equal(
    valuation(s, "P2026-002").eligible,
    1200 * 3200 * (s.settings.debtLtv / 100),
  );
  // 26.5 L against a 25.74 L maintenance value. The 6.7 L gap to the 19.8 L drawing
  // power is not a call: that band is the buffer the facility is entitled to use.
  assert.equal(valuation(s, "P2026-003").shortfall, 76000);
  assert.equal(valuation(s, "P2026-003").drawShortfall, 670000);
});
test("pending, stale, ineligible and expired collateral cannot support drawing", () => {
  const s = seed();
  assert.equal(valuation(s, "P2026-004").eligible, 0);
  assert.equal(valuation(s, "P2026-004", false).eligible, 1960000);
  s.securities[1].priceDate = "2020-01-01";
  s.collateral[1].expiry = "2020-01-01";
  assert.equal(valuation(s, "P2026-001").eligible, 0);
});
test("drawdown reserves pending requests and blocks overdraw", () => {
  const s = seed();
  tx(s, maker, "drawdownRequest", {
    ...sanctionTerms(s, "P2026-001"),
    proposalId: "P2026-001",
    amount: 150000,
  });
  assert.throws(
    () =>
      tx(s, maker, "drawdownRequest", {
        ...sanctionTerms(s, "P2026-001"),
        proposalId: "P2026-001",
        amount: 60000,
      }),
    /drawing power/,
  );
  assert.equal(s.requests.length, 1);
});
test("maker cannot approve and administrator cannot self approve", () => {
  const s = seed();
  let r = tx(s, admin, "drawdownRequest", {
    ...sanctionTerms(s, "P2026-001"),
    proposalId: "P2026-001",
    amount: 100000,
  });
  assert.throws(
    () => tx(s, admin, "requestDecide", { id: r.id, decision: "Approve" }),
    /different users/,
  );
  assert.throws(
    () => tx(s, maker, "requestDecide", { id: r.id, decision: "Approve" }),
    /role/,
  );
});
test("drawdown rechecks collateral at approval and rolls back failed changes", () => {
  const s = seed();
  const r = tx(s, maker, "drawdownRequest", {
    ...sanctionTerms(s, "P2026-001"),
    proposalId: "P2026-001",
    amount: 100000,
  });
  s.securities[1].eligible = false;
  assert.throws(
    () => tx(s, checker, "requestDecide", { id: r.id, decision: "Approve" }),
    /no longer available/,
  );
  assert.equal(s.requests[0].status, "Pending");
  assert.equal(s.journals.length, 0);
});
test("regular credit line's further drawdown is its own loan on its own terms, as in SAP", () => {
  const s = seed();
  const running = s.loans.find((l) => l.proposalId === "P2026-001");
  const before = running.principal;
  const r = tx(s, maker, "drawdownRequest", {
    ...sanctionTerms(s, "P2026-001"),
    proposalId: "P2026-001",
    amount: 100000,
    rate: 15,
    // Monthly: the only interest frequency a drawdown takes (human, 2026-11-12).
    frequency: "01",
  });
  tx(s, checker, "requestDecide", { id: r.id, decision: "Approve" });
  assert.equal(s.loans.length, 4);
  assert.equal(running.principal, before);
  assert.equal(s.loans[0].principal, 100000);
  assert.equal(s.loans[0].rate, 15);
  assert.equal(s.loans[0].frequency, "Monthly");
  assert.equal(s.loans[0].requestId, r.id);
  assert.equal(s.journals[0].amount, 100000);
  assert.throws(
    () => tx(s, checker, "requestDecide", { id: r.id, decision: "Approve" }),
    /already/,
  );
});
test("tranche credit line creates an independent loan", () => {
  const s = seed();
  const r = tx(s, maker, "drawdownRequest", {
    ...sanctionTerms(s, "P2026-002"),
    proposalId: "P2026-002",
    amount: 100000,
  });
  tx(s, checker, "requestDecide", { id: r.id, decision: "Approve" });
  assert.equal(s.loans.filter((l) => l.proposalId === "P2026-002").length, 2);
});
test("daily accrual is idempotent and uses actual/365", () => {
  const s = seed(),
    l = s.loans[0];
  l.lastAccrued = new Date(Date.parse(today()) - 10 * 86400000)
    .toISOString()
    .slice(0, 10);
  accrue(s, today());
  assert.equal(l.accrued, round((1800000 * 0.12 * 10) / 365));
  accrue(s, today());
  assert.equal(l.accrued, round((1800000 * 0.12 * 10) / 365));
});
test("invoice moves accrued interest without double counting exposure", () => {
  const s = seed();
  s.loans[0].accrued = 5000;
  const before = valuation(s, "P2026-001").outstanding;
  tx(s, maker, "invoice", { proposalId: "P2026-001" });
  assert.equal(s.loans[0].interest, 5000);
  assert.equal(s.loans[0].accrued, 0);
  assert.equal(valuation(s, "P2026-001").outstanding, before);
  assert.throws(
    () => tx(s, maker, "invoice", { proposalId: "P2026-001" }),
    /No unbilled/,
  );
});
test("receipt allocates interest then FIFO principal with TDS", () => {
  const s = seed();
  s.loans[0].accrued = 1000;
  tx(s, maker, "invoice", { proposalId: "P2026-001" });
  receive(s, "P2026-001", { amount: 1900, tds: 100, principal: true, reference: "BANK1" });
  assert.equal(s.invoices[0].balance, 0);
  assert.equal(s.loans[0].interest, 0);
  assert.equal(s.loans[0].principal, 1799000);
  assert.equal(s.receipts[0].unallocated, 0);
  assert.equal(
    s.receipts[0].allocations.reduce((a, x) => a + x.amount, 0),
    2000,
  );
});
test("TDS cannot be applied to principal and invalid allocation rolls back", () => {
  const s = seed();
  const id = approvedReceipt(s, "P2026-001", { amount: 100, tds: 500, reference: "BANK2" });
  assert.throws(() => tx(s, checker, "receiptAllocate", { id, principal: true }), /TDS/);
  // The failed allocation changed nothing: the receipt is still approved, not allocated.
  assert.equal(s.receipts[0].status, "Approved");
  assert.equal(s.loans[0].principal, 1800000);
});
test("duplicate UTR numbers and repeated allocations are rejected", () => {
  const s = seed();
  const row = receiptRow(s, "P2026-001", { amount: 100, reference: "BANK3" });
  const r = tx(s, maker, "receiptSubmit", { receipts: [row] });
  assert.throws(() => tx(s, maker, "receiptSubmit", { receipts: [row] }), /already been recorded/);
  tx(s, checker, "receiptApprove", { id: r.id });
  tx(s, checker, "receiptAllocate", { id: r.id, principal: true });
  assert.throws(
    () => tx(s, checker, "receiptAllocate", { id: r.id }),
    /already been allocated/,
  );
});
test("proportional allocation conserves exact receipt cents", () => {
  const s = seed();
  s.settings.allocation = "Proportional";
  s.loans.push({ ...s.loans[0], id: "SECOND", principal: 900000 });
  receive(s, "P2026-001", { amount: 100, principal: true, reference: "PROP" });
  assert.equal(
    s.receipts[0].allocations.reduce((a, x) => a + x.amount, 0),
    100,
  );
  assert.equal(s.receipts[0].unallocated, 0);
});
test("release cannot create shortfall", () => {
  const s = seed();
  const r = tx(s, maker, "releaseRequest", {
    proposalId: "P2026-001",
    collateralId: "COL001",
    reference: "release",
  });
  assert.throws(
    () => tx(s, checker, "requestDecide", { id: r.id, decision: "Approve" }),
    /shortfall/,
  );
  assert.equal(s.collateral[0].status, "Pledged");
});
test("margin scan is repeat safe; repayment resolves breach", () => {
  const s = seed();
  tx(s, maker, "eod", { date: today() });
  assert.equal(s.margins.length, 1);
  assert.equal(s.margins[0].shortfall, 76000);
  assert.throws(() => tx(s, maker, "eod", { date: today() }), /already/);
  receive(s, "P2026-003", { amount: 300000, principal: true, reference: "CURE" });
  assert.equal(s.margins[0].status, "Resolved");
});
test("working-day cure excludes weekends and configured holidays", () => {
  assert.equal(businessDate("2026-09-18", 3), "2026-09-23");
  assert.equal(businessDate("2026-09-18", 3, ["2026-09-21"]), "2026-09-24");
});
test("sale cannot start before cure deadline or against unrelated collateral", () => {
  const s = seed();
  tx(s, maker, "eod", { date: today() });
  assert.throws(
    () =>
      tx(s, maker, "saleCreate", {
        marginId: s.margins[0].id,
        collateralId: "COL004",
        quantity: 1,
        broker: "Broker",
      }),
    /cure period/,
  );
});
test("customer dedupe, document prerequisites and independent approval", () => {
  const s = seed();
  const r = tx(s, maker, "customerCreate", {
    name: "Test Customer",
    pan: "ABCDE1234F",
    type: "Individual",
    email: "test@example.com",
    phone: "9999999999",
    address: "Test address",
    city: "Mumbai",
    state: "Maharashtra",
    pincode: "400001",
    dematBank: "Bank",
    dpId: "D1",
    dematId: "UNIQUE1",
  });
  tx(s, maker, "customerDedupe", { id: r.id });
  assert.throws(() => tx(s, maker, "customerSubmit", { id: r.id }), /Upload/);
  for (const type of ["PAN", "Address proof"])
    tx(s, maker, "documentAdd", {
      id: r.id,
      type,
      name: "sample.pdf",
      mime: "application/pdf",
      content: Buffer.from("%PDF-1.4 test").toString("base64"),
    });
  tx(s, maker, "customerSubmit", { id: r.id });
  tx(s, checker, "customerApprove", { id: r.id }, { sapCustomer: "0700000999" });
  assert.equal(s.customers.at(-1).status, "Ops approved");
  assert.equal(snapshot(s).customers.at(-1).documents[0].content, undefined);
});
test("close is blocked until all obligations and pledges are cleared", () => {
  const s = seed();
  assert.throws(
    () => tx(s, checker, "closeLoan", { id: "P2026-001" }),
    /Clear principal/,
  );
  s.loans[0].principal = 0;
  assert.throws(
    () => tx(s, checker, "closeLoan", { id: "P2026-001" }),
    /Release all/,
  );
  s.collateral
    .filter((c) => c.proposalId === "P2026-001")
    .forEach((c) => (c.status = "Released"));
  tx(s, checker, "closeLoan", { id: "P2026-001" });
  assert.equal(s.proposals[0].stage, 90);
});
test("auditor cannot mutate settings, valuations or financial data", () => {
  const s = seed();
  assert.throws(
    () =>
      tx(s, { username: "audit", role: "audit" }, "eod", { date: today() }),
    /role/,
  );
  assert.throws(() => tx(s, maker, "settingsSave", s.settings), /role/);
});
test("a workspace saved before the customer code fields loads and migrates", () => {
  const s = seed();
  // Force the shape an older workspace had: no counters, sapRef not sapCustomer,
  // Verified as the terminal onboarding status.
  delete s.counters;
  s.policyVersion = 2;
  s.customers = [
    {
      id: "CUS-OLD00001",
      name: "Legacy Holdings",
      pan: "AAACL1234M",
      type: "Corporate",
      email: "legacy@example.com",
      phone: "9876500001",
      address: "1 Old Street",
      gst: "",
      tan: "",
      lei: "",
      dematBank: "Legacy Bank",
      dpId: "IN300001",
      dematId: "10000001",
      status: "Verified",
      dedupe: "Clear",
      documents: [],
      createdBy: "maker",
      createdAt: today(),
      sapRef: "0700009999",
    },
  ];

  migrate(s);
  const c = s.customers[0];

  assert.equal(s.policyVersion, 3);
  assert.equal(c.sapCustomer, "0700009999", "sapRef carries over");
  assert.equal(c.sapRef, undefined, "sapRef is removed, not left alongside");
  assert.equal(
    c.status,
    "Ops approved",
    "Verified is promoted past the new gate",
  );
  assert.equal(c.opsApprovedBy, "migrated");
  assert.match(c.customerCode, /^LASC-\d{6}$/, "a code is allocated");
  assert.equal(c.city, "");
  assert.equal(c.state, "");
  assert.equal(c.pincode, "");
});
test("migration allocates a distinct code only to customers past verification", () => {
  const s = seed();
  s.policyVersion = 2;
  delete s.counters;
  for (const c of s.customers) {
    delete c.customerCode;
    // Restore the pre-migration shape: Verified was the terminal onboarding status.
    if (c.status === "Ops approved") c.status = "Verified";
  }

  migrate(s);
  const coded = s.customers.filter((c) => c.customerCode);
  assert.ok(coded.length > 0, "verified customers receive a code");
  assert.equal(
    new Set(coded.map((c) => c.customerCode)).size,
    coded.length,
    "no duplicate codes",
  );
  for (const c of s.customers)
    if (c.status === "Draft")
      assert.equal(c.customerCode, "", "a draft has not earned a code");
});
test("a new customer captures city, state and pincode", () => {
  const s = seed();
  const maker = { username: "maker", role: "maker" };
  const r = command(s, maker, "customerCreate", {
    name: "Probe Industries",
    pan: "AAACP1234N",
    type: "Corporate",
    email: "probe@example.com",
    phone: "9876500002",
    address: "4 New Street",
    city: "Mumbai",
    state: "Maharashtra",
    pincode: "400001",
    dematBank: "Probe Bank",
    dpId: "IN300002",
    dematId: "10000002",
  });
  const c = s.customers.find((x) => x.id === r.id);
  assert.equal(c.city, "Mumbai");
  assert.equal(c.state, "Maharashtra");
  assert.equal(c.pincode, "400001");
  assert.equal(c.customerCode, "", "no code until a checker verifies");
  assert.equal(c.sapCustomer, "", "no SAP customer until operations approves");
});
test("a pincode must be six digits", () => {
  const s = seed();
  const maker = { username: "maker", role: "maker" };
  assert.throws(
    () =>
      command(s, maker, "customerCreate", {
        name: "Bad Pincode Ltd",
        pan: "AAACB1234P",
        type: "Corporate",
        email: "bad@example.com",
        phone: "9876500003",
        address: "9 Wrong Street",
        city: "Mumbai",
        state: "Maharashtra",
        pincode: "4000",
        dematBank: "Bank",
        dpId: "IN300003",
        dematId: "10000003",
      }),
    /six-digit/i,
  );
});

test("the checker approves an application the maker saved, straight from stage 10", () => {
  const s = seed();
  const p = s.proposals.find((x) => x.id === "P2026-006");
  assert.equal(p.stage, 10);
  // Only a checker approves.
  assert.throws(() => command(s, maker, "proposalAdvance", { id: p.id, approve: true }), /Sanction requires a checker/);
  assert.equal(p.stage, 10);
  command(s, checker, "proposalAdvance", { id: p.id, approve: true, reference: "Sanction approved" }, SAP_APPROVAL);
  assert.equal(p.stage, 31);
  assert.equal(p.approvedBy, checker.username);
  // SAP's facility number, never a made-up one.
  assert.equal(p.sanctionNo, "100999");
  // Without the flag a stage-10 application still needs the maker's next step.
  const q = s.proposals.find((x) => x.id === "P2026-004");
  assert.throws(() => command(s, checker, "proposalAdvance", { id: q.id }), /requires a maker/);
});

test("the checker returns an application to the maker, who resubmits it; or rejects it", () => {
  const s = seed();
  const p = s.proposals.find((x) => x.id === "P2026-006");
  command(s, checker, "proposalReverse", { id: p.id, reference: "Attach the demat statement" });
  assert.deepEqual([p.stage, p.returned, p.returnReason], [10, true, "Attach the demat statement"]);
  // Out of the checker's hands until the maker resubmits it.
  assert.throws(() => command(s, checker, "proposalAdvance", { id: p.id, approve: true }), /resubmit/);
  assert.throws(() => command(s, checker, "proposalReject", { id: p.id, reference: "No" }), /pending approval/);
  assert.throws(() => command(s, checker, "proposalResubmit", { id: p.id }), /role/);
  command(s, maker, "proposalResubmit", { id: p.id });
  assert.equal(p.returned, false);
  // Pending again: the checker can now reject it, from stage 10.
  command(s, checker, "proposalReject", { id: p.id, reference: "Collateral not acceptable" });
  assert.deepEqual([p.stage, p.rejectedBy], [99, checker.username]);
});

test("the maker corrects a reversed application as it is resubmitted: amount, dates, penal interest", () => {
  const s = seed();
  const p = s.proposals.find((x) => x.id === "P2026-006");
  command(s, checker, "proposalReverse", { id: p.id, reference: "Reduce the amount" });
  const max = p.maxLoanAmount ?? Infinity;
  // Never past what the collateral allows, never ending before it starts: nothing changes.
  if (Number.isFinite(max)) assert.throws(() => command(s, maker, "proposalResubmit", { id: p.id, requested: max + 1 }), /max loan amount/);
  assert.throws(() => command(s, maker, "proposalResubmit", { id: p.id, startDate: "2026-12-01", endDate: "2026-11-01" }), /before the start date/);
  assert.equal(p.returned, true);
  const amount = Math.min(100000, max);
  command(s, maker, "proposalResubmit", { id: p.id, requested: amount, startDate: "2026-11-01", endDate: "2027-11-01", penalCharges: 3 });
  assert.deepEqual(
    [p.returned, p.requested, p.sanction, p.startDate, p.endDate, p.tenure, p.penalCharges],
    // The term in months as proposalCreate counts it (termMonths).
    [false, amount, amount, "2026-11-01", "2027-11-01", 13, 3],
  );
});

test("the maker edits a pending application in place; approved, rejected or returned ones are not edited", () => {
  const s = seed();
  const p = s.proposals.find((x) => x.id === "P2026-006");
  const count = s.proposals.length;
  const max = p.maxLoanAmount ?? Infinity;
  // The checker cannot edit it; the maker cannot exceed the max loan or end before it starts.
  assert.throws(() => command(s, checker, "proposalEdit", { id: p.id, requested: 1000 }), /role/);
  if (Number.isFinite(max)) assert.throws(() => command(s, maker, "proposalEdit", { id: p.id, requested: max + 1 }), /max loan amount/);
  assert.throws(() => command(s, maker, "proposalEdit", { id: p.id, startDate: "2026-12-01", endDate: "2026-11-01" }), /before the start date/);
  const amount = Math.min(90000, max);
  command(s, maker, "proposalEdit", { id: p.id, requested: amount, startDate: "2026-11-01", endDate: "2027-11-01", penalCharges: 2 });
  // The same application, still pending, with the new terms: no second record.
  assert.equal(s.proposals.length, count);
  assert.deepEqual(
    [p.stage, !!p.returned, p.requested, p.sanction, p.startDate, p.endDate, p.penalCharges, p.editedBy],
    [10, false, amount, amount, "2026-11-01", "2027-11-01", 2, maker.username],
  );
  // Returned to the maker: Edit & Resubmit, not Edit.
  command(s, checker, "proposalReverse", { id: p.id, reference: "Reduce the amount" });
  assert.throws(() => command(s, maker, "proposalEdit", { id: p.id, requested: 1000 }), /waiting for the checker/);
  command(s, maker, "proposalResubmit", { id: p.id });
  // Approved: locked against the maker's edit.
  command(s, checker, "proposalAdvance", { id: p.id, approve: true, reference: "ok" }, SAP_APPROVAL);
  assert.throws(() => command(s, maker, "proposalEdit", { id: p.id, requested: 1000 }), /waiting for the checker/);
  // Rejected: locked too.
  const q = s.proposals.find((x) => x.id === "P2026-004");
  command(s, checker, "proposalReject", { id: q.id, reference: "Collateral not acceptable" });
  assert.throws(() => command(s, maker, "proposalEdit", { id: q.id, requested: 1000 }), /waiting for the checker/);
});

test("an application with collateral lines is approved against its max loan, not the pledge records", () => {
  const s = seed();
  const p = s.proposals.find((x) => x.id === "P2026-006");
  // Collateral lines as the form saves them: 1,000 × 2,000 at 50% → max loan 10,00,000.
  Object.assign(p, {
    collateralLines: [{ securityClass: "200300", quantity: 1000, unitValue: 2000, value: 2000000, ltvPercent: 50, maxLoanAmount: 1000000 }],
    maxLoanAmount: 1000000,
    sanction: 1000000,
  });
  s.collateral = s.collateral.filter((c) => c.proposalId !== p.id); // no pledge records at all
  command(s, checker, "proposalAdvance", { id: p.id, approve: true, reference: "Sanction approved" }, SAP_APPROVAL);
  assert.equal(p.stage, 31);
  // Above the max loan it is still refused.
  const q = s.proposals.find((x) => x.id === "P2026-004");
  Object.assign(q, { collateralLines: p.collateralLines, maxLoanAmount: 1000000, sanction: 1000001 });
  s.collateral = s.collateral.filter((c) => c.proposalId !== q.id);
  assert.throws(() => command(s, checker, "proposalAdvance", { id: q.id, approve: true }), /Sanction exceeds eligible collateral value/);
});

test("a sanction saved with no end date is open-ended: SAP keeps 31-12-2999 (human, 2026-11-04)", () => {
  const s = seed();
  const { id } = tx(s, maker, "proposalCreate", { customerId: "C0001", productId: "LAS01", requested: 500000, startDate: "2026-11-04" });
  const p = s.proposals.find((x) => x.id === id);
  assert.equal(p.endDate, "2999-12-31");
  assert.ok(Number.isInteger(p.tenure) && p.tenure > 120, "the open-ended term is not held to 10 years");
  // An end date entered still holds to 10 years.
  assert.throws(() => tx(s, maker, "proposalCreate", { customerId: "C0001", productId: "LAS01", requested: 500000, startDate: "2026-11-04", endDate: "2040-11-03" }), /120|at most/i);
});
