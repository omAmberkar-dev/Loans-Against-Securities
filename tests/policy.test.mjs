import test from "node:test";
import assert from "node:assert/strict";
import { seed } from "./helpers/sample-workspace.mjs";
import {
  command,
  valuation,
  accrue,
  businessDate,
  cureDaysFor,
  stressTest,
  bookConcentration,
  today,
} from "../server/services/index.mjs";

const maker = { username: "maker", role: "maker" },
  checker = { username: "checker", role: "checker" };
function tx(s, u, a, b) {
  const next = structuredClone(s);
  const r = command(next, u, a, b);
  Object.assign(s, next);
  return r;
}
const back = (n) =>
  new Date(Date.parse(today()) - n * 86400000).toISOString().slice(0, 10);

test("maintenance buffer absorbs price movement that drawing power cannot", () => {
  const s = seed();
  // Drawn exactly to the drawing power: a single-limit model would call this facility
  // on the very next downward tick.
  // Sanctioned above its cover, so the collateral is what binds rather than the limit.
  s.proposals[0].sanction = 3000000;
  s.loans[0].principal = 2730000;
  assert.equal(valuation(s, "P2026-001").drawShortfall, 0);
  assert.equal(valuation(s, "P2026-001").shortfall, 0);
  // A 5% fall costs 75 K of drawing power and bars further drawing, but is not a call.
  s.securities[1].price = 1425;
  const dip = valuation(s, "P2026-001");
  assert.equal(dip.drawShortfall, 75000);
  assert.equal(dip.available, 0);
  assert.equal(dip.shortfall, 0);
  // Past the 65% maintenance level it is a call.
  s.securities[1].price = 500;
  const crash = valuation(s, "P2026-001");
  assert.equal(crash.maintenanceEligible, 2249000);
  assert.equal(crash.shortfall, 481000);
});

test("cure window is graded by severity and only ever tightens", () => {
  const s = seed();
  // Severity is the shortfall as a share of the maintenance value.
  assert.equal(cureDaysFor(s, 1), 7);
  assert.equal(cureDaysFor(s, 3), 5);
  assert.equal(cureDaysFor(s, 8), 3);
  assert.equal(cureDaysFor(s, 20), 1);
  // A boundary belongs to the band that names it, not the one above.
  assert.equal(cureDaysFor(s, 2), 7);
  assert.equal(cureDaysFor(s, 5), 5);
  assert.equal(cureDaysFor(s, 10), 3);
  const mild = seed();
  // 26 K past a 25.74 L maintenance value: a 1% breach, the widest band.
  mild.loans[2].principal = 2600000;
  tx(mild, maker, "eod", { date: today() });
  assert.equal(mild.margins[0].cureDays, 7);
  assert.equal(mild.margins[0].due, businessDate(today(), 7, []));
  // A deeper breach pulls the deadline in...
  mild.securities[4].price = 1200;
  mild.runs = [];
  tx(mild, maker, "eod", { date: today() });
  assert.equal(mild.margins[0].cureDays, 1);
  assert.equal(mild.margins[0].due, businessDate(today(), 1, []));
  // ...and a partial recovery does not hand the time back.
  mild.securities[4].price = 1790;
  mild.runs = [];
  tx(mild, maker, "eod", { date: today() });
  assert.equal(mild.margins[0].due, businessDate(today(), 1, []));
});

test("concentration caps write down cover by security and by issuer", () => {
  const s = seed();
  // 30 L of Reliance and 24.6 L of SBI in a 54.6 L pool. A 40% cap admits 21.84 L of
  // each, so both lines are written down before their 50% LTV is applied.
  s.settings.concentrationLimit = 40;
  const capped = valuation(s, "P2026-001");
  assert.equal(capped.eligible, 2184000);
  assert.equal(capped.concentrationExcess, 1092000);
  // Two lines from one issuer are one exposure: separately each is inside the 70%
  // issuer cap, together they are the whole pool, so both are scaled to fit.
  const grouped = seed();
  grouped.securities[3].issuer = grouped.securities[1].issuer;
  grouped.settings.issuerConcentrationLimit = 70;
  assert.equal(valuation(grouped, "P2026-001").eligible, 1911000);
  // Off by default, so the shipped illustrative pools are not silently shrunk.
  assert.equal(valuation(seed(), "P2026-001").eligible, 2730000);
});

test("penal interest applies only to the days a facility is in default", () => {
  const s = seed();
  const [loan] = s.loans;
  loan.lastAccrued = back(2);
  accrue(s, today());
  // 18 L at the 12% contract rate for two days.
  assert.equal(loan.accrued, 1183.56);
  assert.equal(loan.penalCharged, undefined);
  const overdue = seed();
  const [od] = overdue.loans;
  overdue.invoices.push({
    id: "INV-OLD",
    proposalId: od.proposalId,
    date: back(10),
    due: back(5),
    amount: 1000,
    balance: 1000,
    status: "Unpaid",
  });
  od.lastAccrued = back(2);
  accrue(overdue, today());
  // The same two days at 12% plus the 3 point penal spread.
  assert.equal(od.accrued, 1479.45);
  assert.equal(od.penalCharged, 295.89);
});

test("penal interest stops at the day the default is cured", () => {
  const s = seed();
  const [loan] = s.loans;
  s.invoices.push({
    id: "INV-PART",
    proposalId: loan.proposalId,
    date: back(10),
    // Due yesterday, so only the final accrual day is in default.
    due: back(1),
    amount: 1000,
    balance: 1000,
    status: "Unpaid",
  });
  loan.lastAccrued = back(4);
  accrue(s, today());
  // One penal day out of four.
  assert.equal(loan.penalCharged, 147.95);
});

test("substitution swaps both legs together or not at all", () => {
  const s = seed();
  const incoming = tx(s, maker, "collateralAdd", {
    proposalId: "P2026-001",
    securityId: "SEC01",
    quantity: 4000,
    depository: "NSDL",
    reference: "SWAP-IN",
    expiry: "2030-01-01",
  });
  assert.throws(
    () =>
      tx(s, maker, "substituteRequest", {
        proposalId: "P2026-001",
        collateralId: "COL001",
        incomingId: incoming.id,
        reference: "swap",
      }),
    /depository participant first/,
  );
  tx(s, maker, "pledgeAdvance", { id: incoming.id });
  tx(s, maker, "pledgeAdvance", { id: incoming.id, reference: "OTP" });
  tx(s, maker, "pledgeAdvance", { id: incoming.id });
  const req = tx(s, maker, "substituteRequest", {
    proposalId: "P2026-001",
    collateralId: "COL001",
    incomingId: incoming.id,
    reference: "swap",
  });
  tx(s, checker, "requestDecide", { id: req.id, decision: "Approve" });
  assert.equal(s.collateral.find((c) => c.id === "COL001").status, "Released");
  assert.equal(
    s.collateral.find((c) => c.id === incoming.id).status,
    "Pledged",
  );
  assert.equal(valuation(s, "P2026-001").drawShortfall, 0);
});

test("a substitution that would leave the facility short is refused whole", () => {
  const s = seed();
  const incoming = tx(s, maker, "collateralAdd", {
    proposalId: "P2026-001",
    securityId: "SEC01",
    quantity: 100,
    depository: "NSDL",
    reference: "TOO-SMALL",
    expiry: "2030-01-01",
  });
  tx(s, maker, "pledgeAdvance", { id: incoming.id });
  tx(s, maker, "pledgeAdvance", { id: incoming.id, reference: "OTP" });
  tx(s, maker, "pledgeAdvance", { id: incoming.id });
  const req = tx(s, maker, "substituteRequest", {
    proposalId: "P2026-001",
    collateralId: "COL001",
    incomingId: incoming.id,
    reference: "swap",
  });
  assert.throws(
    () => tx(s, checker, "requestDecide", { id: req.id, decision: "Approve" }),
    /shortfall against the facility/,
  );
  // Neither leg moved: the whole command rolled back, so the outgoing pledge is intact
  // and the incoming one is still waiting.
  assert.equal(s.collateral.find((c) => c.id === "COL001").status, "Pledged");
  assert.equal(
    s.collateral.find((c) => c.id === incoming.id).status,
    "Pending",
  );
});

test("a depository participant can reject a pledge that reached it", () => {
  const s = seed();
  const c = tx(s, maker, "collateralAdd", {
    proposalId: "P2026-001",
    securityId: "SEC03",
    quantity: 10,
    depository: "CDSL",
    reference: "DP-TEST",
    expiry: "2030-01-01",
  });
  tx(s, maker, "pledgeAdvance", { id: c.id });
  tx(s, maker, "pledgeAdvance", { id: c.id, reference: "OTP" });
  tx(s, maker, "pledgeAdvance", { id: c.id });
  tx(s, checker, "pledgeReject", { id: c.id, reason: "Holding under lien" });
  assert.equal(s.collateral.find((x) => x.id === c.id).status, "DP rejected");
  assert.throws(
    () => tx(s, checker, "collateralConfirm", { id: c.id }),
    /already been processed/,
  );
});

test("above the Group 1 threshold, non-Group 1 shares carry no cover", () => {
  const s = seed();
  s.securities[1].group = "Group 2";
  // P2026-001 is sanctioned well above the 5 L threshold, so the Reliance line stops
  // counting and only the SBI line supports the facility.
  assert.equal(valuation(s, "P2026-001").eligible, 1230000);
  assert.equal(
    valuation(s, "P2026-001").rows.find((r) => r.securityId === "SEC02")
      .group1Fail,
    true,
  );
  // Below the threshold the classification does not bite.
  s.settings.group1Threshold = 5000000;
  assert.equal(valuation(s, "P2026-001").eligible, 2730000);
  // And it is a rule about listed shares, not about funds.
  const fund = seed();
  fund.securities[5].group = "Group 3";
  assert.equal(
    valuation(fund, "P2026-002").eligible,
    1200 * 3200 * (fund.settings.debtLtv / 100),
  );
});

test("mandate presentation needs approval, then settles and allocates", () => {
  const s = seed();
  const m = tx(s, maker, "mandateRegister", {
    customerId: "C0001",
    bank: "HDFC Bank",
    accountLast4: "4321",
    maxAmount: 500000,
  });
  s.loans[0].lastAccrued = back(30);
  const inv = tx(s, maker, "invoice", { proposalId: "P2026-001" });
  s.invoices.find((i) => i.id === inv.id).due = back(1);
  // A mandate does not go live on the maker's say-so, so nothing is presented yet.
  tx(s, maker, "eod", { date: today() });
  assert.equal(s.presentations.length, 0);
  tx(s, checker, "mandateApprove", { id: m.id });
  // A second run, once the mandate is active, does present it.
  s.runs = [];
  tx(s, maker, "eod", { date: today() });
  assert.equal(s.presentations.length, 1);
  const [presented] = s.presentations;
  assert.equal(presented.umrn, s.mandates[0].umrn);
  assert.equal(
    presented.amount,
    s.invoices.find((i) => i.id === inv.id).amount,
  );
  tx(s, checker, "presentationResult", {
    id: presented.id,
    outcome: "Successful",
  });
  assert.equal(s.presentations[0].status, "Successful");
  assert.equal(s.invoices.find((i) => i.id === inv.id).balance, 0);
  assert.equal(s.receipts[0].reference, `NACH-${presented.id}`);
});

test("a bounced presentation raises the configured charge as its own invoice", () => {
  const s = seed();
  const m = tx(s, maker, "mandateRegister", {
    customerId: "C0001",
    bank: "HDFC Bank",
    accountLast4: "4321",
    maxAmount: 500000,
  });
  tx(s, checker, "mandateApprove", { id: m.id });
  s.loans[0].lastAccrued = back(30);
  const inv = tx(s, maker, "invoice", { proposalId: "P2026-001" });
  s.invoices.find((i) => i.id === inv.id).due = back(1);
  tx(s, maker, "eod", { date: today() });
  const [presented] = s.presentations;
  tx(s, checker, "presentationResult", {
    id: presented.id,
    outcome: "Bounced",
    reason: "Insufficient funds",
  });
  assert.equal(s.presentations[0].status, "Bounced");
  const charge = s.invoices.find((i) => i.kind === "Bounce charge");
  assert.equal(charge.amount, 500);
  assert.equal(charge.reference, presented.id);
  // A return collects nothing, so the billed interest is still outstanding.
  assert.ok(s.invoices.find((i) => i.id === inv.id).balance > 0);
});

test("stress test finds facilities that are sound today and breached after a fall", () => {
  const s = seed();
  assert.equal(stressTest(s, 0).shortfall, 76000);
  const shocked = stressTest(s, -30);
  assert.ok(shocked.shortfall > 76000);
  assert.ok(shocked.breaches >= 1);
  // P2026-001 carries no breach at all until the shock is applied.
  s.loans[0].principal = 2730000;
  assert.equal(
    stressTest(s, 0).facilities.find((f) => f.id === "P2026-001").shortfall,
    0,
  );
  const stressed = stressTest(s, -30).facilities.find(
    (f) => f.id === "P2026-001",
  );
  assert.ok(stressed.shortfall > 0);
  assert.equal(stressed.newBreach, true);
});

test("book concentration aggregates cover across every active facility", () => {
  const c = bookConcentration(seed());
  assert.equal(c.total, 13260000);
  // Bharti Airtel is the largest single line on the book.
  assert.equal(c.securities[0].value, 3960000);
  assert.equal(c.securities[0].share, 29.86);
  assert.equal(Math.round(c.issuers.reduce((a, i) => a + i.share, 0)), 100);
});

test("a workspace saved before these policies existed still loads", () => {
  const legacy = seed();
  // Strip everything this change introduced, as an older database would have it.
  for (const k of [
    "maintenanceBuffer",
    "marginBands",
    "concentrationLimit",
    "issuerConcentrationLimit",
    "penalRate",
    "group1Threshold",
    "bounceCharge",
  ])
    delete legacy.settings[k];
  delete legacy.policyVersion;
  delete legacy.mandates;
  delete legacy.presentations;
  for (const c of legacy.collateral) delete c.pledgeStage;
  for (const sec of legacy.securities) {
    delete sec.issuer;
    delete sec.group;
  }
  const v = valuation(legacy, "P2026-001");
  // Defaults are filled in rather than read as undefined, which would otherwise zero
  // the cover (an undefined cap) or call every facility (an undefined buffer).
  assert.equal(v.eligible, 2730000);
  assert.equal(v.maintenanceEligible, 3549000);
  assert.equal(v.shortfall, 0);
  // An already-confirmed pledge is placed at the end of the depository flow, not the
  // start, so a migrated workspace does not ask for steps that already happened.
  tx(legacy, maker, "eod", { date: today() });
  assert.ok(Array.isArray(legacy.presentations));
});

const operations = { username: "ops", role: "operations" };

function verifiedCustomer(s) {
  const maker = { username: "maker", role: "maker" };
  const checker = { username: "checker", role: "checker" };
  const r = command(s, maker, "customerCreate", {
    name: "Gate Test Ltd",
    pan: "AAACG1234Q",
    type: "Corporate",
    email: "gate@example.com",
    phone: "9876500010",
    address: "2 Gate Street",
    city: "Mumbai",
    state: "Maharashtra",
    pincode: "400001",
    dematBank: "Gate Bank",
    dpId: "IN300010",
    dematId: "10000010",
  });
  command(s, maker, "customerDedupe", { id: r.id });
  for (const type of ["PAN", "Address proof", "COI", "MOA"])
    command(s, maker, "documentAdd", {
      id: r.id,
      name: `${type}.pdf`,
      type,
      mime: "application/pdf",
      content: Buffer.from("%PDF-1.4 test").toString("base64"),
    });
  command(s, maker, "customerSubmit", { id: r.id });
  command(s, checker, "customerApprove", { id: r.id });
  return s.customers.find((c) => c.id === r.id);
}

test("a checker verification allocates the customer code but no SAP customer", () => {
  const s = seed();
  const c = verifiedCustomer(s);
  assert.equal(c.status, "Verified");
  assert.equal(c.verifiedBy, "checker");
  assert.match(c.customerCode, /^LASC-\d{6}$/);
  assert.equal(
    c.sapCustomer,
    "",
    "SAP creation belongs to the operations stage",
  );
});

test("only operations and admin may approve onboarding", () => {
  for (const role of ["maker", "checker", "auditor"]) {
    const s = seed();
    const c = verifiedCustomer(s);
    assert.throws(
      () =>
        command(s, { username: "x", role }, "customerOpsApprove", { id: c.id }),
      /role cannot perform/i,
      `${role} must not approve`,
    );
  }
});

test("operations approval completes onboarding", () => {
  const s = seed();
  const c = verifiedCustomer(s);
  // Never approved without SAP's business partner.
  assert.throws(() => command(s, operations, "customerOpsApprove", { id: c.id }), /SAP did not return a business partner/);
  assert.equal(s.customers.find((x) => x.id === c.id).status, "Verified");
  // With the business partner SAP created (as prepareCommand passes it).
  command(s, operations, "customerOpsApprove", { id: c.id }, { sapCustomer: "0700000999" });
  const after = s.customers.find((x) => x.id === c.id);
  assert.equal(after.status, "Ops approved");
  assert.equal(after.opsApprovedBy, "ops");
  assert.equal(after.sapCustomer, "0700000999");
});

test("the maker and the verifying checker may not approve as operations", () => {
  for (const username of ["maker", "checker"]) {
    const s = seed();
    const c = verifiedCustomer(s);
    assert.throws(
      () =>
        command(s, { username, role: "operations" }, "customerOpsApprove", {
          id: c.id,
        }),
      /different users|four eyes/i,
      `${username} must not approve their own work`,
    );
  }
});

test("operations may reject with a reason, returning the customer to draft", () => {
  const s = seed();
  const c = verifiedCustomer(s);
  command(s, operations, "customerOpsReject", {
    id: c.id,
    reason: "Address proof is illegible",
  });
  const after = s.customers.find((x) => x.id === c.id);
  assert.equal(after.status, "Draft");
  assert.ok(
    s.audit.some(
      (a) => a.action === "customerOpsReject" && /illegible/.test(a.detail),
    ),
    "the reason is recorded",
  );
});

test("an operations rejection requires a reason", () => {
  const s = seed();
  const c = verifiedCustomer(s);
  assert.throws(
    () =>
      command(s, operations, "customerOpsReject", { id: c.id, reason: "no" }),
    /reason/i,
  );
});

test("onboarding cannot skip the checker", () => {
  const s = seed();
  const maker = { username: "maker", role: "maker" };
  const r = command(s, maker, "customerCreate", {
    name: "Skip Ltd",
    pan: "AAACS1234R",
    type: "Corporate",
    email: "skip@example.com",
    phone: "9876500011",
    address: "3 Skip Street",
    city: "Pune",
    state: "Maharashtra",
    pincode: "411001",
    dematBank: "Skip Bank",
    dpId: "IN300011",
    dematId: "10000011",
  });
  assert.throws(
    () => command(s, operations, "customerOpsApprove", { id: r.id }),
    /verified/i,
  );
});
