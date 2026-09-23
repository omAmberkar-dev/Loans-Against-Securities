import { randomUUID } from "node:crypto";
import { stages, pledgeStages, PLEDGE_FINAL, seed } from "./seed.mjs";
import {
  addMonths,
  repaymentSchedule,
  applyPrincipal,
  overdueDays,
} from "./schedule.mjs";
export class DomainError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
const check = (v, m) => {
  if (!v) throw new DomainError(m);
};
const number = (v, min = 0, max = 1e12) => {
  const n = Number(v);
  check(
    v !== "" &&
      v !== null &&
      v !== undefined &&
      Number.isFinite(n) &&
      n >= min &&
      n <= max,
    `Enter a number between ${min} and ${max}.`,
  );
  return n;
};
export const round = (v) => Math.round((v + Number.EPSILON) * 100) / 100;
const id = (p) => `${p}-${randomUUID().slice(0, 8).toUpperCase()}`;
export const today = () => new Date().toISOString().slice(0, 10);
/* Dates are stored and compared as ISO so string ordering stays correct; text that a
   customer reads shows DD-MM-YYYY. `date` above is the ISO validator, hence the name. */
const shown = (iso) => String(iso).split("-").reverse().join("-");
const date = (v) => {
  check(
    /^\d{4}-\d{2}-\d{2}$/.test(v || "") &&
      !Number.isNaN(Date.parse(v)) &&
      new Date(v).toISOString().slice(0, 10) === v,
    "Enter a valid date.",
  );
  return v;
};
const find = (a, k) => {
  const x = a.find((v) => v.id === k);
  check(x, "Record not found.");
  return x;
};
const text = (v, label) => {
  check(
    typeof v === "string" && v.trim().length > 0 && v.length <= 2000,
    `${label} is required (maximum 2,000 characters).`,
  );
  return v.trim();
};
const own = (u, r) =>
  check(
    u.username !== r.createdBy,
    "Maker and checker must be different users.",
  );
/* Gates that only care whether KYC is done accept "Ops approved" too: it is a later
   stage than "Verified" for the same customer (see `migrate`), never a different or
   lesser one, so nothing that already passed the KYC gate should be blocked by it. */
const kycDone = (status) => status === "Verified" || status === "Ops approved";
/*
 * Workspaces created before a policy field existed still load, so every new setting
 * is filled in from the shipped defaults rather than read as undefined — an undefined
 * maintenance buffer would silently restore the old "called the moment you tick down"
 * behaviour, and an undefined concentration cap would zero every facility's cover.
 */
const DEFAULTS = seed().settings;
/* Bumped whenever a field is added that older workspaces will not carry. The marker
   lets `migrate` be called from the hot paths — `valuation` runs once per facility per
   snapshot — and still cost one comparison after the first pass. */
export const POLICY_VERSION = 3;
/* The customer's own business identifier, sequential because people read it out and
   quote it — unlike `id()`, which is random and stays the internal key and the SAP
   idempotency token. The counter lives in the workspace so the allocation is inside
   whichever transaction is already open, and two customers cannot take one code. */
function allocateCustomerCode(s) {
  s.counters.customerCode += 1;
  return `LASC-${String(s.counters.customerCode).padStart(6, "0")}`;
}
export function migrate(s) {
  if (s.policyVersion === POLICY_VERSION) return s;
  for (const [k, v] of Object.entries(DEFAULTS))
    if (s.settings[k] === undefined)
      s.settings[k] =
        Array.isArray(v) || (v && typeof v === "object")
          ? structuredClone(v)
          : v;
  for (const k of ["mandates", "presentations"]) if (!s[k]) s[k] = [];
  for (const c of s.collateral)
    if (c.pledgeStage === undefined)
      c.pledgeStage = c.status === "Pledged" ? PLEDGE_FINAL : 0;
  for (const sec of s.securities) {
    if (sec.issuer === undefined) sec.issuer = sec.name;
    if (sec.group === undefined) sec.group = "Group 1";
  }
  if (!s.counters) s.counters = { customerCode: 0 };
  if (s.counters.customerCode === undefined) s.counters.customerCode = 0;
  for (const c of s.customers) {
    if (c.sapCustomer === undefined) c.sapCustomer = c.sapRef ?? "";
    delete c.sapRef;
    /* "Verified" was the end of onboarding before the operations gate existed. A
       workspace saved then has customers that no historical user could have walked
       through a stage that did not exist, so they are promoted rather than stranded. */
    if (c.status === "Verified") {
      c.status = "Ops approved";
      c.opsApprovedBy ??= "migrated";
    }
    c.verifiedBy ??= "";
    c.opsApprovedBy ??= "";
    for (const k of ["city", "state", "pincode"])
      if (c[k] === undefined) c[k] = "";
    if (!c.customerCode)
      c.customerCode =
        c.status === "Ops approved" ? allocateCustomerCode(s) : "";
  }
  s.policyVersion = POLICY_VERSION;
  return s;
}
/* The initial lending value: the most that may be drawn against a rupee of this
   collateral. */
export function ltv(s, type) {
  return (
    {
      Equity: s.settings.equityLtv,
      "Equity MF": s.settings.equityMfLtv,
      "Debt MF": s.settings.debtLtv,
      Insurance: s.settings.insuranceLtv,
    }[type] || 0
  );
}
/* The maintenance lending value: exposure above this is a margin call. Capped at 95%
   so a large buffer on an already-high debt LTV can never imply cover above market. */
export function maintenanceLtv(s, type) {
  const base = ltv(s, type);
  return base ? Math.min(95, base + (s.settings.maintenanceBuffer || 0)) : 0;
}
/*
 * Working days allowed to cure a breach, graded by how bad it is.
 *
 * Severity is the shortfall as a percentage of the facility's maintenance value, not
 * the absolute LTV that published ladders like Mirae's are written against. Those
 * ladders work because the lender calls the moment exposure passes the eligible limit,
 * so the LTV at the moment of breach is pinned to the product's own LTV. Once a
 * maintenance buffer exists, an absolute ladder breaks in two ways: bands below the
 * maintenance level can never fire, and one ladder cannot serve a 65%-maintenance
 * equity pool and a 95%-maintenance debt pool at the same time. Measuring how far past
 * the line the facility has gone is independent of what it holds.
 */
export function cureDaysFor(s, severityPct) {
  for (const band of s.settings.marginBands || [])
    if (severityPct <= band.upto) return band.days;
  return s.settings.marginDays;
}
export function valuation(
  s,
  pid,
  pledgedOnly = true,
  asOf = today(),
  shock = 0,
) {
  migrate(s);
  const p = find(s.proposals, pid);
  const factor = 1 + shock / 100;
  // Above this sanctioned amount RBI allows only SEBI Group 1 shares as security.
  const group1Only = p.sanction > (s.settings.group1Threshold ?? Infinity);
  const rows = s.collateral
    .filter(
      (c) =>
        c.proposalId === pid &&
        (pledgedOnly
          ? c.status === "Pledged"
          : ["Pending", "Pledged"].includes(c.status)),
    )
    .map((c) => {
      const sec = find(s.securities, c.securityId);
      const age = (Date.parse(asOf) - Date.parse(sec.priceDate)) / 86400000;
      const price = round(sec.price * factor);
      const group1Fail =
        group1Only && sec.type === "Equity" && sec.group !== "Group 1";
      const valid =
        sec.eligible &&
        age >= 0 &&
        age <= s.settings.priceMaxAge &&
        (!c.expiry || c.expiry >= asOf) &&
        !group1Fail;
      const value = round(c.quantity * price);
      return {
        ...c,
        security: sec,
        price,
        value,
        // Market value still recognised after the concentration caps below.
        recognised: valid ? value : 0,
        ltv: ltv(s, sec.type),
        maintenanceLtvPct: maintenanceLtv(s, sec.type),
        valid,
        group1Fail,
      };
    });
  /*
   * Concentration caps. Each limit is a share of the market value of the *valid* pool
   * — stale or ineligible lines already give no cover, and counting them in the
   * denominator would quietly widen the cap. Where a security (or an issuer's
   * combined lines) is over its cap, the excess market value is written down before
   * any LTV is applied, so both the initial and the maintenance value shrink together.
   *
   * The two passes run security-first then issuer-wide, and the issuer pass works on
   * the values the security pass left, so a position that breaches both is written
   * down once to the tighter of the two rather than twice.
   */
  const coverMarket = rows.reduce((a, r) => a + (r.valid ? r.value : 0), 0);
  const applyCap = (keyOf, limitPct) => {
    if (!(limitPct < 100) || coverMarket <= 0) return;
    const cap = (limitPct / 100) * coverMarket;
    const totals = new Map();
    for (const r of rows)
      if (r.valid)
        totals.set(keyOf(r), (totals.get(keyOf(r)) || 0) + r.recognised);
    for (const r of rows) {
      if (!r.valid) continue;
      const total = totals.get(keyOf(r));
      if (total > cap) r.recognised = round((r.recognised * cap) / total);
    }
  };
  applyCap((r) => r.securityId, s.settings.concentrationLimit);
  applyCap((r) => r.security.issuer, s.settings.issuerConcentrationLimit);
  for (const r of rows) {
    r.concentrationExcess = r.valid ? round(r.value - r.recognised) : 0;
    r.eligibleValue = round((r.recognised * r.ltv) / 100);
    r.maintenanceValue = round((r.recognised * r.maintenanceLtvPct) / 100);
  }
  const market = round(rows.reduce((a, c) => a + c.value, 0)),
    eligible = round(rows.reduce((a, c) => a + c.eligibleValue, 0)),
    maintenanceEligible = round(
      rows.reduce((a, c) => a + c.maintenanceValue, 0),
    );
  const loans = s.loans.filter(
    (l) => l.proposalId === pid && l.status !== "Closed",
  );
  const outstanding = round(
    loans.reduce((a, l) => a + l.principal + l.interest + l.accrued, 0),
  );
  const principal = round(loans.reduce((a, l) => a + l.principal, 0));
  const limit = Math.min(p.sanction, eligible);
  const ltvPct = market ? round((outstanding / market) * 100) : 0;
  const shortfall = round(Math.max(0, outstanding - maintenanceEligible));
  // How far past the maintenance line, as a share of that line. A facility with no
  // maintenance value at all but an exposure is as severe as it gets.
  const severity = maintenanceEligible
    ? round((shortfall / maintenanceEligible) * 100)
    : shortfall > 0
      ? 999
      : 0;
  return {
    rows,
    market,
    eligible,
    maintenanceEligible,
    limit,
    outstanding,
    principal,
    // What may still be drawn — governed by the initial lending value.
    available: round(Math.max(0, limit - outstanding)),
    /* A margin call: exposure past the *maintenance* value. The gap between this and
       drawShortfall is the buffer that keeps ordinary price movement from generating
       a call on a facility that is drawn to its limit. */
    shortfall,
    breachSeverity: severity,
    /* Exposure past the *initial* value. Not a call, but it does bar new drawing and
       any release of collateral. */
    drawShortfall: round(Math.max(0, outstanding - limit)),
    concentrationExcess: round(
      rows.reduce((a, r) => a + (r.valid ? r.value - r.recognised : 0), 0),
    ),
    ltv: ltvPct,
    cureDays: cureDaysFor(s, severity),
  };
}
/*
 * Portfolio-wide what-if. Re-prices every facility with a uniform shock to all
 * security prices and reports what the book would look like, so a shortfall can be
 * seen before it happens rather than on the morning it does.
 */
export function stressTest(s, shock = 0, asOf = today()) {
  migrate(s);
  const facilities = s.proposals
    .filter((p) => p.stage === 80)
    .map((p) => {
      const base = valuation(s, p.id, true, asOf);
      const v = valuation(s, p.id, true, asOf, shock);
      return {
        id: p.id,
        customerId: p.customerId,
        market: v.market,
        outstanding: v.outstanding,
        eligible: v.eligible,
        maintenanceEligible: v.maintenanceEligible,
        available: v.available,
        ltv: v.ltv,
        shortfall: v.shortfall,
        cureDays: v.cureDays,
        // A facility that is sound today and breached under the shock.
        newBreach: v.shortfall > 0 && base.shortfall === 0,
      };
    });
  return {
    shock,
    asOf,
    facilities,
    exposure: round(facilities.reduce((a, f) => a + f.outstanding, 0)),
    market: round(facilities.reduce((a, f) => a + f.market, 0)),
    shortfall: round(facilities.reduce((a, f) => a + f.shortfall, 0)),
    breaches: facilities.filter((f) => f.shortfall > 0).length,
    newBreaches: facilities.filter((f) => f.newBreach).length,
  };
}
/*
 * Concentration across the whole book rather than within one facility: how much of
 * the lender's total pledged cover sits in one security or one issuer.
 */
export function bookConcentration(s, asOf = today()) {
  const bySecurity = new Map(),
    byIssuer = new Map();
  let total = 0;
  for (const p of s.proposals.filter((p) => p.stage === 80))
    for (const r of valuation(s, p.id, true, asOf).rows) {
      if (!r.valid) continue;
      total += r.value;
      const add = (map, key, label) => {
        const e = map.get(key) || {
          key,
          label,
          value: 0,
          facilities: new Set(),
        };
        e.value += r.value;
        e.facilities.add(p.id);
        map.set(key, e);
      };
      add(bySecurity, r.securityId, r.security.name);
      add(byIssuer, r.security.issuer, r.security.issuer);
    }
  const shape = (map) =>
    [...map.values()]
      .map((e) => ({
        key: e.key,
        label: e.label,
        value: round(e.value),
        facilities: e.facilities.size,
        share: total ? round((e.value / total) * 100) : 0,
      }))
      .sort((a, b) => b.value - a.value);
  return {
    total: round(total),
    securities: shape(bySecurity),
    issuers: shape(byIssuer),
  };
}
export function businessDate(start, days, holidays = []) {
  let d = new Date(start + "T12:00:00Z");
  while (days > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (
      ![0, 6].includes(d.getUTCDay()) &&
      !holidays.includes(d.toISOString().slice(0, 10))
    )
      days--;
  }
  return d.toISOString().slice(0, 10);
}
/*
 * How much of one pledged line has to be sold to cure a margin call.
 *
 * The target is the *maintenance* level, not the drawing power: a call is cured once
 * exposure is back inside the maintenance value, and selling all the way down to the
 * initial value would liquidate far more of the customer's portfolio than the breach
 * warrants. Selling a unit both raises cash (at `price`) and removes the cover that
 * unit was providing (`unitMaintenance`), so each unit only closes the gap by the
 * difference between the two — which is what the denominator below is.
 */
export function saleQuote(s, proposalId, collateralId) {
  const v = valuation(s, proposalId),
    c = v.rows.find((r) => r.id === collateralId);
  check(c, "Pledged collateral not found.");
  const unitMaintenance = c.quantity ? c.maintenanceValue / c.quantity : 0;
  const price = c.price;
  const gap = v.outstanding - v.maintenanceEligible;
  const perUnit = price - unitMaintenance;
  // A line whose cover is worth as much as its sale proceeds cannot cure anything by
  // being sold, so the honest answer is the whole holding.
  const required = gap <= 0 ? 0 : perUnit > 0 ? gap / perUnit : c.quantity;
  const step = c.security.type === "Equity" ? 1 : 0.001;
  const quantity = Math.min(
    c.quantity,
    Math.round(Math.ceil(required / step) * step * 1e6) / 1e6,
  );
  const proceeds = round(quantity * price);
  const projectedShortfall = round(
    Math.max(
      0,
      v.outstanding -
        proceeds -
        (v.maintenanceEligible - quantity * unitMaintenance),
    ),
  );
  return { quantity, proceeds, projectedShortfall, price };
}
const addDays = (iso, n) =>
  new Date(Date.parse(iso) + n * 86400000).toISOString().slice(0, 10);
/*
 * Is this facility in default on the given day? Either a principal instalment has
 * come and gone unpaid, or a billed interest invoice is past its due date.
 */
function inDefault(s, l, day) {
  if ((l.schedule || []).some((r) => r.amount > r.paid && r.due < day))
    return true;
  return s.invoices.some(
    (i) => i.proposalId === l.proposalId && i.balance > 0 && i.due < day,
  );
}
/*
 * Daily simple interest. A facility in default accrues at the contract rate plus the
 * penal spread, and because the rate is decided per day, a facility that falls
 * overdue part-way through an accrual span is only penalised for the days it was
 * actually overdue. Days are summed before rounding, so a span that is never in
 * default produces exactly the same figure as charging the whole span at once.
 */
export function accrue(s, asOf) {
  date(asOf);
  check(asOf <= today(), "Cannot accrue a future date.");
  const penal = s.settings.penalRate || 0;
  for (const l of s.loans.filter((x) => x.status === "Active")) {
    check(asOf >= l.lastAccrued, "Cannot run before the last accrual date.");
    const p = find(s.proposals, l.proposalId);
    const days = Math.round(
      (Date.parse(asOf) - Date.parse(l.lastAccrued)) / 86400000,
    );
    let interest = 0,
      penalty = 0;
    for (let n = 1; n <= days; n++) {
      const day = addDays(l.lastAccrued, n);
      const extra = penal && inDefault(s, l, day) ? penal : 0;
      interest += (l.principal * (p.rate + extra)) / 100 / s.settings.dayBasis;
      penalty += (l.principal * extra) / 100 / s.settings.dayBasis;
    }
    l.accrued = round(l.accrued + interest);
    // Cumulative penal interest, kept separately so it can be reported and waived.
    if (penalty) l.penalCharged = round((l.penalCharged || 0) + penalty);
    l.lastAccrued = asOf;
  }
}
function journal(s, entity, amount, debit, credit, flow) {
  s.journals.unshift({
    id: id("JRN"),
    entity,
    amount: round(amount),
    debit,
    credit,
    flow,
    status: "Ready",
    date: today(),
    mode: "Simulation",
  });
}
/* Exported so server/index.mjs writes its out-of-band rows (SAP_CUSTOMER_FAILED,
   SAP_CUSTOMER_ORPHANED) with the same id format and shape as every other audit row. */
export function audit(s, u, action, entity, detail = "") {
  s.audit.unshift({
    id: id("AUD"),
    at: new Date().toISOString(),
    actor: u.username,
    action,
    entity,
    detail,
  });
}
function marginScan(s, asOf = today()) {
  for (const p of s.proposals.filter((p) => p.stage === 80)) {
    const v = valuation(s, p.id, true, asOf);
    let m = s.margins.find(
      (m) => m.proposalId === p.id && m.status !== "Resolved",
    );
    if (v.shortfall > 0) {
      if (!m) {
        m = { id: id("MC"), proposalId: p.id, opened: asOf, status: "Open" };
        s.margins.unshift(m);
      }
      m.shortfall = v.shortfall;
      m.ltv = v.ltv;
      m.severity = v.breachSeverity;
      m.cureDays = v.cureDays;
      /*
       * The cure window is graded by how far the LTV has run, so a call is re-cut as
       * the breach worsens — but only ever inwards. A deadline that floated with the
       * market would extend on a small recovery, handing back time on a call the
       * customer is already working to; a deeper breach is a new and more urgent
       * condition, so that does pull the date in.
       */
      const due = businessDate(asOf, v.cureDays, s.settings.holidays);
      if (!m.due || due < m.due) m.due = due;
    } else if (m) {
      m.status = "Resolved";
      m.resolved = asOf;
      m.shortfall = 0;
    }
  }
}

function issueInvoice(s, p, asOf, required) {
  const loans = s.loans.filter((l) => l.proposalId === p.id);
  const amount = round(loans.reduce((a, l) => a + l.accrued, 0));
  if (required)
    check(
      amount > 0,
      "No unbilled accrued interest. Run EOD after at least one elapsed day.",
    );
  if (amount <= 0) return null;
  const inv = {
    id: id("INV"),
    proposalId: p.id,
    date: asOf,
    due: businessDate(asOf, 7, s.settings.holidays),
    amount,
    balance: amount,
    status: "Unpaid",
  };
  s.invoices.unshift(inv);
  loans.forEach((l) => {
    l.interest = round(l.interest + l.accrued);
    l.accrued = 0;
  });
  journal(s, inv.id, amount, "Interest receivable", "Interest income", "1230");
  return inv;
}

function allocate(s, r) {
  const p = find(s.proposals, r.proposalId);
  let cash = r.amount + r.tds;
  const allocations = [];
  for (const inv of s.invoices
    .filter(
      (i) => !r.salePrincipalOnly && i.proposalId === p.id && i.balance > 0,
    )
    .sort((a, b) => a.due.localeCompare(b.due))) {
    const amount = round(Math.min(cash, inv.balance));
    if (!amount) break;
    inv.balance = round(inv.balance - amount);
    inv.status = inv.balance === 0 ? "Paid" : "Part paid";
    cash = round(cash - amount);
    allocations.push({ type: "Interest", reference: inv.id, amount });
    let remaining = amount;
    for (const l of s.loans.filter((l) => l.proposalId === p.id)) {
      const n = Math.min(remaining, l.interest);
      l.interest = round(l.interest - n);
      remaining = round(remaining - n);
    }
  }
  check(
    r.tds <= allocations.reduce((a, v) => a + v.amount, 0),
    "TDS cannot exceed allocated interest.",
  );
  if (r.principal) {
    const loans = s.loans
      .filter((l) => l.proposalId === p.id && l.principal > 0)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const total = loans.reduce((a, l) => a + l.principal, 0);
    const pay = Math.min(cash, total);
    let distributed = 0;
    for (let ix = 0; ix < loans.length; ix++) {
      const l = loans[ix];
      const amount =
        s.settings.allocation === "Proportional"
          ? Math.max(
              0,
              Math.min(
                l.principal,
                round(pay - distributed),
                ix === loans.length - 1
                  ? round(pay - distributed)
                  : round((pay * l.principal) / total),
              ),
            )
          : Math.min(cash, l.principal);
      if (amount > 0) {
        l.principal = round(l.principal - amount);
        applyPrincipal(l, amount);
        cash = round(cash - amount);
        distributed = round(distributed + amount);
        allocations.push({ type: "Principal", reference: l.id, amount });
      }
    }
  }
  for (const a of allocations)
    journal(
      s,
      r.id,
      a.amount,
      "Customer clearing",
      a.type === "Interest" ? "Interest receivable" : "Loan principal",
      a.type === "Interest" ? "INTEREST-RECEIPT" : "1110",
    );
  r.allocations = allocations;
  r.unallocated = round(cash);
  r.status = "Allocated";
  journal(s, r.id, r.amount, "Bank", "Customer clearing", "RECEIPT");
  if (r.tds)
    journal(s, r.id, r.tds, "TDS receivable", "Customer clearing", "TDS");
  marginScan(s);
}
export const permissions = {
  customerCreate: ["maker", "admin"],
  customerDedupe: ["maker", "admin"],
  customerSubmit: ["maker", "admin"],
  customerApprove: ["checker", "admin"],
  customerOpsApprove: ["operations", "admin"],
  customerOpsReject: ["operations", "admin"],
  documentAdd: ["maker", "admin"],
  proposalCreate: ["maker", "admin"],
  proposalAdvance: ["maker", "checker", "admin"],
  proposalReject: ["checker", "admin"],
  limitRequest: ["maker", "admin"],
  collateralAdd: ["maker", "admin"],
  pledgeAdvance: ["maker", "admin"],
  pledgeReject: ["checker", "admin"],
  collateralConfirm: ["checker", "admin"],
  substituteRequest: ["maker", "admin"],
  mandateRegister: ["maker", "admin"],
  mandateApprove: ["checker", "admin"],
  presentationResult: ["checker", "admin"],
  drawdownRequest: ["maker", "admin"],
  requestDecide: ["checker", "admin"],
  receiptCreate: ["maker", "admin"],
  receiptAllocate: ["checker", "admin"],
  eod: ["maker", "admin"],
  invoice: ["maker", "admin"],
  securitySave: ["admin"],
  settingsSave: ["admin"],
  marginNotice: ["maker", "admin"],
  saleCreate: ["maker", "admin"],
  saleAdvance: ["checker", "admin"],
  releaseRequest: ["maker", "admin"],
  waiverRequest: ["maker", "admin"],
  refundRequest: ["maker", "admin"],
  closeLoan: ["checker", "admin"],
  journalPost: ["checker", "admin"],
};
/*
 * The authorisation half of customerOpsApprove, callable BEFORE the transaction opens.
 * An SAP business partner can be blocked or archived but never deleted, so the role and
 * four-eyes rules must be enforced before the SAP write, not only inside command() after
 * it. server/customer-sap.mjs calls this; command() repeats both checks unchanged, and
 * that repetition is deliberate defence in depth. The role list itself is not duplicated:
 * both paths read `permissions`.
 */
export function checkOpsApprovalAllowed(u, c) {
  check(
    permissions.customerOpsApprove.includes(u.role),
    "Your role cannot perform this action.",
  );
  check(
    u.username !== c.createdBy && u.username !== c.verifiedBy,
    "Maker, checker and operations approver must be different users.",
  );
}
export function command(s, u, action, b, pre) {
  check(
    permissions[action]?.includes(u.role),
    "Your role cannot perform this action.",
  );
  migrate(s);
  for (const loan of s.loans) {
    if (!loan.schedule) {
      loan.schedule = repaymentSchedule(
        loan,
        find(s.proposals, loan.proposalId),
      );
      applyPrincipal(loan, loan.original - loan.principal);
    }
  }
  let entity = b.id || "Workspace",
    result = {};
  switch (action) {
    case "proposalReject": {
      const p = find(s.proposals, b.id);
      own(u, p);
      check(
        p.stage === 30,
        "Only proposals awaiting sanction can be rejected.",
      );
      check(
        !s.collateral.some(
          (c) => c.proposalId === p.id && c.status === "Pledged",
        ),
        "Release confirmed pledges before rejecting a proposal.",
      );
      p.rejectionReason = text(b.reference, "Rejection reason");
      p.stage = 99;
      break;
    }
    case "limitRequest": {
      const p = find(s.proposals, b.proposalId);
      check(
        [70, 80].includes(p.stage),
        "Only approved facilities can request a limit revision.",
      );
      const amount = number(b.amount, 1);
      check(
        amount <= valuation(s, p.id).eligible,
        "Requested limit exceeds eligible pledged collateral.",
      );
      check(
        amount >= valuation(s, p.id).outstanding,
        "Requested limit is below current exposure.",
      );
      const r = {
        id: id("REQ"),
        type: "Limit revision",
        proposalId: p.id,
        amount,
        status: "Pending",
        createdAt: today(),
        createdBy: u.username,
        reference: text(b.reference, "Revision reason"),
      };
      s.requests.unshift(r);
      entity = r.id;
      break;
    }
    case "customerCreate": {
      const pan = text(b.pan, "PAN").toUpperCase();
      check(
        /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan),
        "PAN must contain 5 letters, 4 digits and 1 letter.",
      );
      check(
        !s.customers.some((c) => c.pan === pan),
        "A customer with this PAN already exists.",
      );
      check(
        ["Individual", "Corporate"].includes(b.type),
        "Choose a customer type.",
      );
      check(
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email || ""),
        "Enter a valid email.",
      );
      check(/^\d{10}$/.test(b.phone || ""), "Enter a 10-digit phone number.");
      check(/^\d{6}$/.test(b.pincode || ""), "Enter a six-digit pincode.");
      const c = {
        id: id("CUS"),
        name: text(b.name, "Customer name"),
        pan,
        type: b.type,
        email: b.email,
        phone: b.phone,
        address: text(b.address, "Address"),
        city: text(b.city, "City"),
        state: text(b.state, "State"),
        pincode: b.pincode,
        gst: b.gst || "",
        tan: b.tan || "",
        lei: b.lei || "",
        dematBank: text(b.dematBank, "Demat bank"),
        dpId: text(b.dpId, "DP ID"),
        dematId: text(b.dematId, "Demat account"),
        status: "Draft",
        dedupe: "Pending",
        documents: [],
        createdBy: u.username,
        createdAt: today(),
        customerCode: "",
        sapCustomer: "",
        verifiedBy: "",
        opsApprovedBy: "",
      };
      s.customers.push(c);
      entity = c.id;
      break;
    }
    case "documentAdd": {
      const c = find(s.customers, b.id);
      check(
        ["Draft", "In review"].includes(c.status),
        "Documents are locked for a verified customer.",
      );
      check(
        [
          "PAN",
          "Address proof",
          "COI",
          "MOA",
          "Agreement",
          "Collateral",
        ].includes(b.type),
        "Choose a document type.",
      );
      check(
        typeof b.content === "string" && b.content.length < 2800000,
        "Document must be below 2 MB.",
      );
      const buf = Buffer.from(b.content, "base64");
      check(
        buf.length > 0 && buf.length <= 2 * 1024 * 1024,
        "Document must be below 2 MB.",
      );
      check(
        ["application/pdf", "image/png", "image/jpeg"].includes(b.mime),
        "Upload a PDF, PNG or JPEG.",
      );
      check(
        b.mime === "application/pdf"
          ? buf.subarray(0, 5).toString() === "%PDF-"
          : b.mime === "image/png"
            ? buf
                .subarray(0, 8)
                .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
            : buf[0] === 255 && buf[1] === 216 && buf[2] === 255,
        "Document contents do not match its file type.",
      );
      c.documents.push({
        id: id("DOC"),
        name: text(b.name, "File name"),
        type: b.type,
        mime: b.mime,
        content: b.content,
        uploadedAt: today(),
      });
      break;
    }
    case "customerDedupe": {
      const c = find(s.customers, b.id);
      check(
        c.status === "Draft",
        "Dedupe is only available for draft customers.",
      );
      c.dedupe = s.customers.some(
        (x) => x.id !== c.id && (x.pan === c.pan || x.dematId === c.dematId),
      )
        ? "Duplicate"
        : "Clear";
      break;
    }
    case "customerSubmit": {
      const c = find(s.customers, b.id);
      check(
        c.status === "Draft" && c.dedupe === "Clear",
        "Complete the local dedupe check first.",
      );
      const needed =
        c.type === "Corporate"
          ? ["PAN", "Address proof", "COI", "MOA"]
          : ["PAN", "Address proof"];
      check(
        needed.every((t) => c.documents.some((d) => d.type === t)),
        `Upload ${needed.join(", ")} documents first.`,
      );
      c.status = "In review";
      c.createdBy = u.username;
      break;
    }
    case "customerApprove": {
      const c = find(s.customers, b.id);
      own(u, c);
      check(c.status === "In review", "Customer must be in review.");
      c.status = "Verified";
      c.verifiedBy = u.username;
      /* The code is the customer's own commercial identifier and is allocated here,
         not at creation: a draft that never passes KYC should not consume one. */
      if (!c.customerCode) c.customerCode = allocateCustomerCode(s);
      break;
    }
    /*
     * The operations team's own acceptance, independent of the credit checker's KYC
     * review. This is the stage that creates the customer in SAP; `pre` carries the
     * result of that call, which `prepare` in server/index.mjs made before the
     * transaction opened, because a 30-second network round trip must not be held
     * inside BEGIN IMMEDIATE. In simulation `pre` is undefined and a local reference
     * is written instead.
     */
    case "customerOpsApprove": {
      const c = find(s.customers, b.id);
      check(
        c.status === "Verified",
        "Customer must be verified by a checker first.",
      );
      check(
        u.username !== c.createdBy && u.username !== c.verifiedBy,
        "Maker, checker and operations approver must be different users.",
      );
      c.status = "Ops approved";
      c.opsApprovedBy = u.username;
      c.sapCustomer = pre?.sapCustomer || `SIM-C-${c.id}`;
      if (pre?.sapCustomer)
        audit(
          s,
          u,
          "SAP_CUSTOMER_CREATED",
          c.id,
          `${pre.sapCustomer}${pre.adopted ? " (existing partner adopted)" : ""}`,
        );
      break;
    }
    case "customerOpsReject": {
      const c = find(s.customers, b.id);
      check(
        c.status === "Verified",
        "Only a verified customer can be rejected here.",
      );
      check(
        text(b.reason, "Rejection reason").length >= 5,
        "Enter a rejection reason of at least five characters.",
      );
      c.status = "Draft";
      c.dedupe = "Pending";
      c.verifiedBy = "";
      break;
    }
    case "proposalCreate": {
      const c = find(s.customers, b.customerId),
        prod = find(s.products, b.productId);
      const p = {
        id: id("LAS"),
        customerId: c.id,
        productId: prod.id,
        requested: number(b.requested, 1),
        sanction: number(b.requested, 1),
        rate: number(b.rate, 0.01, 50),
        tenure: number(b.tenure, 1, 120),
        frequency: b.frequency === "Quarterly" ? "Quarterly" : "Monthly",
        repayment: b.repayment === "Installment" ? "Installment" : "Bullet",
        stage: 10,
        createdAt: today(),
        createdBy: u.username,
        notes: b.notes || "",
        feePaid: false,
        agreement: false,
      };
      check(
        Number.isInteger(p.tenure),
        "Tenure must be a whole number of months.",
      );
      s.proposals.unshift(p);
      entity = p.id;
      break;
    }
    case "collateralAdd": {
      const p = find(s.proposals, b.proposalId),
        sec = find(s.securities, b.securityId);
      check(![90, 99].includes(p.stage), "This proposal is closed.");
      check(sec.eligible, "Security is not eligible.");
      const c = {
        id: id("COL"),
        proposalId: p.id,
        securityId: sec.id,
        quantity: number(b.quantity, 0.001),
        status: "Pending",
        // Every pledge starts at the beginning of the depository flow.
        pledgeStage: 0,
        depository:
          b.depository === "CDSL"
            ? "CDSL"
            : b.depository === "RTA"
              ? "RTA"
              : "NSDL",
        reference: text(b.reference, "Pledge reference"),
        expiry: date(b.expiry),
        createdBy: u.username,
      };
      check(c.expiry >= today(), "Collateral expiry is in the past.");
      s.collateral.unshift(c);
      entity = c.id;
      break;
    }
    /*
     * Walks one pledge through the depository's own steps: borrower consent, holdings
     * read back against PAN and BO ID, the pledge request, and the borrower's OTP
     * confirmation that puts it in front of their Depository Participant. The lender
     * cannot confirm cover until the DP has approved, which is the step `pledgeAdvance`
     * stops at.
     */
    case "pledgeAdvance": {
      const c = find(s.collateral, b.id);
      check(c.status === "Pending", "This pledge is no longer in progress.");
      check(
        c.pledgeStage < PLEDGE_FINAL,
        "The pledge is already with the depository participant.",
      );
      // The OTP step is the borrower's authorisation; it has to leave a reference.
      if (c.pledgeStage === 1)
        c.otpReference = text(b.reference, "Borrower OTP reference");
      c.pledgeStage++;
      c.pledgeHistory = [
        ...(c.pledgeHistory || []),
        {
          stage: pledgeStages[c.pledgeStage],
          actor: u.username,
          date: today(),
        },
      ];
      break;
    }
    case "pledgeReject": {
      const c = find(s.collateral, b.id);
      check(c.status === "Pending", "This pledge is no longer in progress.");
      c.status = "DP rejected";
      c.rejectionReason = text(b.reason || b.reference, "Rejection reason");
      break;
    }
    case "collateralConfirm": {
      const c = find(s.collateral, b.id);
      own(u, c);
      check(c.status === "Pending", "Pledge has already been processed.");
      check(
        c.pledgeStage >= PLEDGE_FINAL,
        "Complete the depository pledge steps before confirming cover.",
      );
      c.status = "Pledged";
      c.confirmedBy = u.username;
      marginScan(s);
      break;
    }
    case "proposalAdvance": {
      const p = find(s.proposals, b.id),
        c = find(s.customers, p.customerId);
      const next = { 10: 20, 20: 30, 30: 31, 31: 40, 40: 50, 50: 60, 60: 70 }[
        p.stage
      ];
      check(next, "Proposal cannot advance.");
      if (p.stage === 30) {
        check(
          ["checker", "admin"].includes(u.role),
          "Sanction requires a checker.",
        );
        own(u, p);
        check(
          p.sanction <= valuation(s, p.id, false).eligible,
          "Sanction exceeds eligible collateral value.",
        );
        p.approvedBy = u.username;
      } else
        check(
          ["maker", "admin"].includes(u.role),
          "This stage requires a maker.",
        );
      if (p.stage === 20) {
        check(
          valuation(s, p.id, false).eligible >= p.requested,
          "Add sufficient eligible collateral before assessment.",
        );
        p.createdBy = u.username;
      }
      if (p.stage === 31) {
        check(b.reference, "Record the fee collection reference.");
        p.feePaid = true;
        p.feeReference = b.reference;
      }
      if (p.stage === 40)
        check(kycDone(c.status), "Customer KYC approval is pending.");
      if (p.stage === 50) {
        check(b.reference, "Record the signed agreement reference.");
        p.agreement = true;
        p.agreementReference = b.reference;
      }
      if (p.stage === 60) {
        check(
          valuation(s, p.id).eligible >= p.sanction,
          "Confirmed pledges do not cover the sanctioned limit.",
        );
      }
      p.stage = next;
      break;
    }
    case "drawdownRequest": {
      const p = find(s.proposals, b.proposalId);
      check(
        [70, 80].includes(p.stage),
        "Complete sanction, KYC, agreement and pledge first.",
      );
      check(
        kycDone(find(s.customers, p.customerId).status) &&
          p.agreement &&
          p.feePaid,
        "Onboarding prerequisites are incomplete.",
      );
      if (p.productId === "LAS03")
        check(
          !s.loans.some((l) => l.proposalId === p.id),
          "Term loan permits one disbursement.",
        );
      const pending = s.requests
        .filter(
          (r) =>
            r.proposalId === p.id &&
            r.type === "Drawdown" &&
            r.status === "Pending",
        )
        .reduce((a, r) => a + r.amount, 0);
      const amount = number(b.amount, 1);
      check(
        amount + pending <= valuation(s, p.id).available,
        "Amount exceeds available drawing power, including pending requests.",
      );
      const r = {
        id: id("REQ"),
        type: "Drawdown",
        proposalId: p.id,
        amount,
        status: "Pending",
        createdAt: today(),
        createdBy: u.username,
        reference: text(b.reference, "Bank reference"),
      };
      s.requests.unshift(r);
      entity = r.id;
      break;
    }
    /*
     * Swapping one pledged holding for another, as a single decision.
     *
     * Both legs are named up front and settle together, so the checker sees what is
     * replacing what, and the post-swap position is validated before either leg moves.
     * Releasing first and pledging afterwards would expose the facility in between;
     * pledging first and releasing afterwards hides the intent from the approver and
     * leaves the release to be argued on its own merits later. The incoming leg has to
     * have cleared the depository already — the lender can commit its own confirmation
     * to the same transaction, but it cannot commit the DP's.
     */
    case "substituteRequest": {
      const p = find(s.proposals, b.proposalId);
      check(p.stage === 80, "Substitution is available for active facilities.");
      const out = find(s.collateral, b.collateralId);
      const incoming = find(s.collateral, b.incomingId);
      check(
        out.proposalId === p.id && incoming.proposalId === p.id,
        "Both holdings must belong to this facility.",
      );
      check(out.id !== incoming.id, "Choose two different holdings.");
      check(out.status === "Pledged", "The outgoing holding is not pledged.");
      check(
        incoming.status === "Pending" && incoming.pledgeStage >= PLEDGE_FINAL,
        "The incoming pledge must be approved by the depository participant first.",
      );
      const r = {
        id: id("REQ"),
        type: "Substitution",
        proposalId: p.id,
        amount: 0,
        collateralId: out.id,
        incomingId: incoming.id,
        status: "Pending",
        createdAt: today(),
        createdBy: u.username,
        reference: text(b.reference, "Substitution reason"),
      };
      s.requests.unshift(r);
      entity = r.id;
      break;
    }
    /*
     * e-NACH mandate. Registered by a maker and activated by a checker, like every
     * other instruction here, because an active mandate lets the workspace pull money
     * from a customer account without a further decision.
     */
    case "mandateRegister": {
      const c = find(s.customers, b.customerId);
      check(kycDone(c.status), "Register a mandate for a verified customer.");
      check(
        !s.mandates.some(
          (m) =>
            m.customerId === c.id && ["Pending", "Active"].includes(m.status),
        ),
        "This customer already has a mandate.",
      );
      const m = {
        id: id("MND"),
        customerId: c.id,
        bank: text(b.bank, "Bank"),
        accountLast4: text(b.accountLast4, "Account (last 4 digits)").slice(-4),
        maxAmount: number(b.maxAmount, 1),
        umrn: `SIM-UMRN-${id("").slice(1)}`,
        status: "Pending",
        createdAt: today(),
        createdBy: u.username,
      };
      check(/^\d{4}$/.test(m.accountLast4), "Enter the last 4 account digits.");
      s.mandates.unshift(m);
      entity = m.id;
      break;
    }
    case "mandateApprove": {
      const m = find(s.mandates, b.id);
      own(u, m);
      check(m.status === "Pending", "Mandate has already been processed.");
      m.status = "Active";
      m.approvedBy = u.username;
      m.activatedAt = today();
      break;
    }
    /*
     * A presentation is raised by end-of-day and answered by the sponsor bank a day or
     * two later, which is why the outcome is a separate decision rather than something
     * the run decides for itself. Success books a receipt and allocates it exactly as a
     * manual payment would; a return raises the bounce charge as its own invoice.
     */
    case "presentationResult": {
      const pr = find(s.presentations, b.id);
      check(pr.status === "Presented", "This presentation is already settled.");
      check(
        ["Successful", "Bounced"].includes(b.outcome),
        "Choose a presentation outcome.",
      );
      const p = find(s.proposals, pr.proposalId);
      if (b.outcome === "Successful") {
        pr.status = "Successful";
        pr.settledOn = today();
        const receipt = {
          id: id("RCT"),
          proposalId: p.id,
          amount: pr.amount,
          tds: 0,
          principal: false,
          date: today(),
          reference: `NACH-${pr.id}`,
          status: "Pending",
          createdBy: u.username,
          allocations: [],
          unallocated: 0,
        };
        s.receipts.unshift(receipt);
        pr.receiptId = receipt.id;
        accrue(s, today());
        allocate(s, receipt);
      } else {
        pr.status = "Bounced";
        pr.settledOn = today();
        pr.reason = text(b.reason, "Return reason");
        const charge = round(s.settings.bounceCharge || 0);
        if (charge > 0) {
          const inv = {
            id: id("INV"),
            proposalId: p.id,
            date: today(),
            due: businessDate(today(), 7, s.settings.holidays),
            amount: charge,
            balance: charge,
            status: "Unpaid",
            kind: "Bounce charge",
            reference: pr.id,
          };
          s.invoices.unshift(inv);
          pr.chargeInvoiceId = inv.id;
          journal(s, inv.id, charge, "Fee receivable", "Fee income", "BOUNCE");
        }
      }
      entity = pr.id;
      break;
    }
    case "releaseRequest":
    case "waiverRequest":
    case "refundRequest": {
      const p = find(s.proposals, b.proposalId);
      check(
        p.stage === 80,
        "Servicing is available only for active facilities.",
      );
      const type = {
        releaseRequest: "Release",
        waiverRequest: "Waiver",
        refundRequest: "Refund",
      }[action];
      const r = {
        id: id("REQ"),
        type,
        proposalId: p.id,
        amount: type === "Release" ? 0 : number(b.amount, 0.01),
        collateralId: b.collateralId,
        receiptId: b.receiptId,
        status: "Pending",
        createdAt: today(),
        createdBy: u.username,
        reference: text(b.reference, "Reason / reference"),
      };
      if (type === "Release")
        check(
          find(s.collateral, b.collateralId).proposalId === p.id,
          "Collateral does not belong to this facility.",
        );
      if (type === "Refund")
        check(
          find(s.receipts, b.receiptId).proposalId === p.id,
          "Receipt does not belong to this facility.",
        );
      s.requests.unshift(r);
      entity = r.id;
      break;
    }
    case "requestDecide": {
      const r = find(s.requests, b.id);
      own(u, r);
      check(r.status === "Pending", "Request has already been processed.");
      check(
        ["Approve", "Reject"].includes(b.decision),
        "Choose an approval decision.",
      );
      if (b.decision === "Reject") {
        r.status = "Rejected";
        r.reason = text(b.reason, "Rejection reason");
        break;
      }
      const p = find(s.proposals, r.proposalId);
      accrue(s, today());
      if (r.type === "Drawdown") {
        check(
          [70, 80].includes(p.stage),
          "Facility is not available for drawing.",
        );
        check(
          r.amount <= valuation(s, p.id).available,
          "Drawing power changed; requested amount is no longer available.",
        );
        let l =
          p.productId === "LAS01"
            ? s.loans.find(
                (l) => l.proposalId === p.id && l.status === "Active",
              )
            : null;
        if (p.productId === "LAS03")
          check(
            !s.loans.some((l) => l.proposalId === p.id),
            "Term loan is already disbursed.",
          );
        if (l) {
          l.principal = round(l.principal + r.amount);
          l.original = round(l.original + r.amount);
          if (l.schedule?.length)
            l.schedule[l.schedule.length - 1].amount = round(
              l.schedule[l.schedule.length - 1].amount + r.amount,
            );
        } else {
          s.loans.unshift({
            id: id("LOAN"),
            proposalId: p.id,
            principal: r.amount,
            original: r.amount,
            interest: 0,
            accrued: 0,
            status: "Active",
            createdAt: today(),
            disbursedAt: today(),
            lastAccrued: today(),
            dpd: 0,
            maturity: addMonths(today(), p.tenure),
          });
        }
        for (const loan of s.loans.filter((x) => x.proposalId === p.id)) {
          if (!loan.schedule) loan.schedule = repaymentSchedule(loan, p);
        }
        p.nextBilling =
          p.nextBilling ||
          addMonths(today(), p.frequency === "Quarterly" ? 3 : 1);
        p.stage = 80;
        journal(s, r.id, r.amount, "Loan principal", "Bank", "1106");
      }
      if (r.type === "Release") {
        const c = find(s.collateral, r.collateralId);
        check(c.status === "Pledged", "Collateral is not pledged.");
        check(
          !s.sales.some(
            (x) => x.collateralId === c.id && x.status !== "Completed",
          ),
          "Collateral has a pending sale.",
        );
        c.status = "Released";
        /* Judged against the *initial* lending value, not the maintenance value: the
           buffer between the two absorbs price movement on collateral the customer
           already holds, and is not spare cover to be released on request. */
        check(
          valuation(s, p.id).drawShortfall === 0,
          "Release would leave a shortfall against the facility's drawing power.",
        );
      }
      if (r.type === "Substitution") {
        const out = find(s.collateral, r.collateralId);
        const incoming = find(s.collateral, r.incomingId);
        check(out.status === "Pledged", "The outgoing holding is not pledged.");
        check(
          incoming.status === "Pending" && incoming.pledgeStage >= PLEDGE_FINAL,
          "The incoming pledge is no longer awaiting confirmation.",
        );
        check(
          !s.sales.some(
            (x) => x.collateralId === out.id && x.status !== "Completed",
          ),
          "The outgoing holding has a pending sale.",
        );
        incoming.status = "Pledged";
        incoming.confirmedBy = u.username;
        incoming.substitutedFor = out.id;
        out.status = "Released";
        out.substitutedBy = incoming.id;
        // Validated only once both legs have moved, which is the point of doing them
        // together: an intermediate state is never persisted, because a failure here
        // rolls the whole command back.
        check(
          valuation(s, p.id).drawShortfall === 0,
          "Substitution would leave a shortfall against the facility's drawing power.",
        );
      }
      if (r.type === "Waiver") {
        const total = s.invoices
          .filter((i) => i.proposalId === p.id)
          .reduce((a, i) => a + i.balance, 0);
        check(r.amount <= total, "Waiver exceeds billed interest due.");
        let left = r.amount;
        for (const inv of s.invoices.filter(
          (i) => !r.salePrincipalOnly && i.proposalId === p.id && i.balance > 0,
        )) {
          const n = Math.min(inv.balance, left);
          inv.balance = round(inv.balance - n);
          left = round(left - n);
          if (!inv.balance) inv.status = "Settled";
        }
        left = r.amount;
        for (const l of s.loans.filter((l) => l.proposalId === p.id)) {
          const n = Math.min(left, l.interest);
          l.interest = round(l.interest - n);
          left = round(left - n);
        }
        journal(
          s,
          r.id,
          r.amount,
          "Interest waiver",
          "Interest receivable",
          "WAIVER",
        );
      }
      if (r.type === "Limit revision") {
        check(
          [70, 80].includes(p.stage),
          "Facility is no longer available for revision.",
        );
        const v = valuation(s, p.id);
        const reserved = s.requests
          .filter(
            (x) =>
              x.proposalId === p.id &&
              x.type === "Drawdown" &&
              x.status === "Pending",
          )
          .reduce((a, x) => a + x.amount, 0);
        check(
          r.amount <= v.eligible && r.amount >= v.outstanding + reserved,
          "Revised limit must cover exposure and pending draws, within current eligible collateral.",
        );
        p.sanction = r.amount;
      }
      if (r.type === "Refund") {
        const receipt = find(s.receipts, r.receiptId);
        check(
          receipt.status === "Allocated" && r.amount <= receipt.unallocated,
          "Refund exceeds unallocated receipt balance.",
        );
        receipt.unallocated = round(receipt.unallocated - r.amount);
        journal(s, r.id, r.amount, "Customer clearing", "Bank", "REFUND");
      }
      r.status = "Approved";
      r.approvedBy = u.username;
      marginScan(s);
      break;
    }
    case "receiptCreate": {
      const p = find(s.proposals, b.proposalId);
      check(p.stage === 80, "Choose an active facility.");
      const reference = text(b.reference, "Bank reference");
      check(
        !s.receipts.some((r) => r.reference === reference),
        "Bank reference has already been recorded.",
      );
      const r = {
        id: id("RCT"),
        proposalId: p.id,
        amount: number(b.amount, 0.01),
        tds: number(b.tds || 0),
        principal: !!b.principal,
        date: today(),
        reference,
        status: "Pending",
        createdBy: u.username,
        allocations: [],
        unallocated: 0,
      };
      s.receipts.unshift(r);
      entity = r.id;
      break;
    }
    case "receiptAllocate": {
      const r = find(s.receipts, b.id);
      own(u, r);
      check(r.status === "Pending", "Receipt has already been allocated.");
      accrue(s, today());
      allocate(s, r);
      break;
    }
    case "eod": {
      const asOf = date(b.date || today());
      check(
        !s.runs.some((r) => r.date === asOf),
        "End-of-day has already completed for this date.",
      );
      // Counted so the run log says what the run produced, not merely that it ran.
      const before = {
        invoices: s.invoices.length,
        presentations: s.presentations.length,
        notifications: s.notifications.length,
      };
      accrue(s, asOf);
      for (const p of s.proposals.filter((p) => p.stage === 80)) {
        const first = s.loans
          .filter((l) => l.proposalId === p.id)
          .sort((a, b) => a.disbursedAt.localeCompare(b.disbursedAt))[0];
        if (!first) continue;
        p.nextBilling =
          p.nextBilling ||
          addMonths(first.disbursedAt, p.frequency === "Quarterly" ? 3 : 1);
        if (p.nextBilling <= asOf) {
          issueInvoice(s, p, asOf, false);
          while (p.nextBilling <= asOf)
            p.nextBilling = addMonths(
              p.nextBilling,
              p.frequency === "Quarterly" ? 3 : 1,
            );
        }
      }
      marginScan(s, asOf);
      /*
       * Auto-debit. Every invoice that has reached its due date on a facility with an
       * active mandate is presented once. A presentation already awaiting its outcome
       * blocks another, and a return is not re-presented the same day — the sponsor
       * bank answers overnight, so a same-day retry would be a second debit against an
       * account that has just refused one.
       */
      for (const inv of s.invoices.filter(
        (i) => i.balance > 0 && i.due <= asOf,
      )) {
        const facility = s.proposals.find((x) => x.id === inv.proposalId);
        if (!facility || facility.stage !== 80) continue;
        const mandate = s.mandates.find(
          (m) => m.customerId === facility.customerId && m.status === "Active",
        );
        if (!mandate || inv.balance > mandate.maxAmount) continue;
        if (
          s.presentations.some(
            (x) =>
              x.invoiceId === inv.id &&
              (x.status === "Presented" ||
                (x.status === "Bounced" && x.settledOn === asOf)),
          )
        )
          continue;
        s.presentations.unshift({
          id: id("NACH"),
          proposalId: facility.id,
          invoiceId: inv.id,
          umrn: mandate.umrn,
          amount: inv.balance,
          presentedOn: asOf,
          status: "Presented",
        });
      }
      for (const l of s.loans) {
        if (!l.schedule) {
          l.schedule = repaymentSchedule(l, find(s.proposals, l.proposalId));
          applyPrincipal(l, l.original - l.principal);
        }
        const unpaid = s.invoices.filter(
          (i) => i.proposalId === l.proposalId && i.balance > 0 && i.due < asOf,
        );
        l.dpd = Math.max(
          overdueDays(l, asOf),
          unpaid.length
            ? Math.max(
                ...unpaid.map((i) =>
                  Math.floor((Date.parse(asOf) - Date.parse(i.due)) / 86400000),
                ),
              )
            : 0,
        );
      }
      for (const c of s.collateral.filter(
        (c) => c.status === "Pledged" && c.expiry <= addMonths(asOf, 1),
      )) {
        if (
          !s.notifications.some(
            (n) =>
              n.entity === c.id && n.subject === "Collateral expiry reminder",
          )
        )
          s.notifications.unshift({
            id: id("MSG"),
            entity: c.id,
            recipient: find(
              s.customers,
              find(s.proposals, c.proposalId).customerId,
            ).email,
            subject: "Collateral expiry reminder",
            body: `Collateral ${c.id} expires ${shown(c.expiry)}. Review cover and arrange renewal or replacement.`,
            status: "Draft · not sent",
            createdAt: asOf,
          });
      }
      s.runs.unshift({
        id: id("EOD"),
        date: asOf,
        status: "Completed",
        actor: u.username,
        ranAt: new Date().toISOString(),
        invoiced: s.invoices.length - before.invoices,
        presented: s.presentations.length - before.presentations,
        noticed: s.notifications.length - before.notifications,
        exceptions: s.margins.filter((m) => m.status !== "Resolved").length,
      });
      break;
    }
    case "invoice": {
      const p = find(s.proposals, b.proposalId);
      check(p.stage === 80, "Only active facilities can be invoiced.");
      accrue(s, today());
      entity = issueInvoice(s, p, today(), true).id;
      break;
    }
    case "securitySave": {
      let sec = s.securities.find((x) => x.id === b.id);
      check(
        [
          "Equity",
          "Equity MF",
          "Debt MF",
          "Insurance",
          "Fixed Deposit",
          "Bank Guarantee",
        ].includes(b.type),
        "Invalid security type.",
      );
      check(
        ["Group 1", "Group 2", "Group 3"].includes(b.group),
        "Choose a SEBI classification group.",
      );
      const v = {
        name: text(b.name, "Security name"),
        isin: text(b.isin, "ISIN / identifier"),
        classId: text(b.classId, "Class ID"),
        type: b.type,
        price: number(b.price, 0.001),
        priceDate: date(b.priceDate),
        eligible: !!b.eligible,
        // Shared credit risk, for the issuer concentration cap.
        issuer: text(b.issuer || b.name, "Issuer"),
        group: b.group,
      };
      check(v.priceDate <= today(), "Price date cannot be in the future.");
      check(
        !s.securities.some((x) => x.id !== b.id && x.isin === v.isin),
        "ISIN already exists.",
      );
      if (sec) Object.assign(sec, v);
      else {
        s.securities.unshift({ id: id("SEC"), ...v });
      }
      marginScan(s);
      break;
    }
    case "settingsSave": {
      for (const k of ["equityLtv", "equityMfLtv", "debtLtv", "insuranceLtv"])
        s.settings[k] = number(b[k], 1, 95);
      s.settings.priceMaxAge = number(b.priceMaxAge, 0, 30);
      s.settings.marginDays = number(b.marginDays, 1, 30);
      check(
        Number.isInteger(s.settings.marginDays),
        "Margin days must be an integer.",
      );
      s.settings.maintenanceBuffer = number(b.maintenanceBuffer, 0, 45);
      s.settings.penalRate = number(b.penalRate, 0, 30);
      s.settings.group1Threshold = number(b.group1Threshold, 0);
      s.settings.bounceCharge = number(b.bounceCharge, 0, 100000);
      for (const k of ["concentrationLimit", "issuerConcentrationLimit"])
        s.settings[k] = number(b[k], 1, 100);
      check(
        s.settings.issuerConcentrationLimit >= s.settings.concentrationLimit,
        "The issuer cap cannot be tighter than the single-security cap.",
      );
      /*
       * Cure bands arrive as a list and are stored sorted, because the lookup returns
       * the first band the LTV fits inside — unsorted bands would silently hand a
       * severe breach the window meant for a mild one.
       */
      if (b.marginBands !== undefined) {
        const bands = (
          typeof b.marginBands === "string"
            ? b.marginBands
                .split(",")
                .map((pair) => pair.split(":"))
                .map(([upto, days]) => ({ upto, days }))
            : b.marginBands
        ).map((band) => ({
          upto: number(band.upto, 0.1, 999),
          days: number(band.days, 1, 90),
        }));
        check(bands.length > 0, "Configure at least one cure band.");
        check(
          bands.every((band) => Number.isInteger(band.days)),
          "Cure days must be whole working days.",
        );
        bands.sort((x, y) => x.upto - y.upto);
        check(
          bands.every((band, i) => i === 0 || band.upto > bands[i - 1].upto),
          "Each cure band must start above the one before it.",
        );
        s.settings.marginBands = bands;
      }
      check(
        ["FIFO", "Proportional"].includes(b.allocation),
        "Invalid allocation method.",
      );
      s.settings.allocation = b.allocation;
      s.settings.company = text(b.company, "Company");
      s.settings.lenderDemat = text(b.lenderDemat, "Lender demat");
      s.settings.holidays = (b.holidays || "")
        .split(",")
        .map((d) => d.trim())
        .filter(Boolean)
        .map(date);
      marginScan(s);
      break;
    }
    case "marginNotice": {
      const m = find(s.margins, b.id);
      check(m.status === "Open", "Only an open call can be notified.");
      m.status = "Notice prepared";
      s.notifications.unshift({
        id: id("MSG"),
        entity: m.id,
        recipient: find(s.customers, find(s.proposals, m.proposalId).customerId)
          .email,
        subject: "Margin shortfall notice",
        body: `Please restore drawing power for ${m.proposalId}. Shortfall INR ${m.shortfall}. Due ${shown(m.due)}. Repay or provide additional eligible collateral.`,
        status: "Draft · not sent",
        createdAt: today(),
      });
      break;
    }
    case "saleCreate": {
      const m = find(s.margins, b.marginId);
      check(
        m.status !== "Resolved" && today() >= m.due,
        "The margin cure period has not elapsed.",
      );
      check(
        valuation(s, m.proposalId).shortfall > 0,
        "The margin shortfall has already been resolved.",
      );
      const c = find(s.collateral, b.collateralId);
      check(
        c.proposalId === m.proposalId && c.status === "Pledged",
        "Choose pledged collateral for this facility.",
      );
      check(
        !s.sales.some(
          (x) => x.collateralId === c.id && x.status !== "Completed",
        ),
        "This collateral already has an active sale.",
      );
      const sale = {
        id: id("SALE"),
        marginId: m.id,
        proposalId: m.proposalId,
        collateralId: c.id,
        quantity: number(b.quantity, 0.001, c.quantity),
        broker: text(b.broker, "Approved broker reference"),
        status: "Invocation approval",
        createdBy: u.username,
        createdAt: today(),
        step: 0,
      };
      s.sales.unshift(sale);
      entity = sale.id;
      break;
    }
    case "saleAdvance": {
      const sale = find(s.sales, b.id);
      own(u, sale);
      check(sale.status !== "Completed", "Sale has already completed.");
      const steps = [
        "Invocation approval",
        "Sale order prepared",
        "Broker confirmation",
        "Transfer recorded",
        "Awaiting realization",
        "Completed",
      ];
      if (sale.step === 2)
        sale.tradeReference = text(b.reference, "Broker confirmation");
      if (sale.step === 3) {
        sale.settlementDate = businessDate(today(), 2, s.settings.holidays);
      }
      if (sale.step === 4) {
        check(
          today() >= sale.settlementDate,
          "Settlement date has not arrived.",
        );
        const proceeds = number(b.amount, 0.01);
        const c = find(s.collateral, sale.collateralId);
        check(
          c.status === "Pledged" && sale.quantity <= c.quantity,
          "Pledged quantity is no longer available.",
        );
        c.quantity = Math.round((c.quantity - sale.quantity) * 1e6) / 1e6;
        if (c.quantity === 0) c.status = "Sold";
        const r = {
          id: id("RCT"),
          proposalId: sale.proposalId,
          amount: proceeds,
          tds: 0,
          principal: true,
          reference: `SALE-${sale.id}`,
          salePrincipalOnly: true,
          date: today(),
          status: "Pending",
          createdBy: u.username,
        };
        s.receipts.unshift(r);
        accrue(s, today());
        allocate(s, r);
        sale.proceeds = proceeds;
      }
      sale.history = [
        ...(sale.history || []),
        {
          stage: sale.status,
          reference: text(b.reference, "Stage reference"),
          actor: u.username,
          date: today(),
        },
      ];
      sale.step++;
      sale.status = steps[sale.step];
      break;
    }
    case "closeLoan": {
      const p = find(s.proposals, b.id);
      check(p.stage === 80, "Only an active facility can close.");
      accrue(s, today());
      check(
        valuation(s, p.id).outstanding === 0,
        "Clear principal, interest and accruals before closure.",
      );
      check(
        !s.collateral.some(
          (c) =>
            c.proposalId === p.id && ["Pledged", "Pending"].includes(c.status),
        ),
        "Release all collateral before closure.",
      );
      check(
        !s.requests.some(
          (r) => r.proposalId === p.id && r.status === "Pending",
        ) &&
          !s.receipts.some(
            (r) =>
              r.proposalId === p.id &&
              (r.status === "Pending" || r.unallocated > 0),
          ),
        "Resolve pending requests and receipts, including refunds, before closure.",
      );
      s.loans
        .filter((l) => l.proposalId === p.id)
        .forEach((l) => (l.status = "Closed"));
      p.stage = 90;
      break;
    }
    case "journalPost": {
      const j = find(s.journals, b.id);
      check(j.status === "Ready", "Journal has already been posted.");
      j.status = "Posted (simulation)";
      j.sapRef = `SIM-${j.id}`;
      break;
    }
    default:
      throw new DomainError("Unknown action.");
  }
  audit(s, u, action, entity, b.reference || b.reason || "");
  return { ...result, id: entity };
}
/*
 * The collections an administrator's reset empties: everything the workspace has
 * transacted. What is NOT here is the point of the list — the loan products and their
 * SAP product types, the securities master and the LTV and policy settings stay, because
 * they are how the product is configured rather than what it has done. The coded status
 * tables (stages, pledgeStages) live in code and cannot be reset at all.
 */
export const RESET_COLLECTIONS = [
  "customers",
  "proposals",
  "collateral",
  "loans",
  "requests",
  "receipts",
  "invoices",
  "margins",
  "sales",
  "mandates",
  "presentations",
  "journals",
  "notifications",
  "runs",
];
/**
 * Empties the workspace back to its configuration, and returns how many records of each
 * kind went. The audit trail is append-only and survives: a record of what was removed is
 * the one thing a reset must not remove, and the reset itself becomes its newest row.
 */
export function resetWorkspace(s, u) {
  const removed = {};
  for (const key of RESET_COLLECTIONS) {
    removed[key] = (s[key] || []).length;
    s[key] = [];
  }
  /* Customer codes are numbered from a counter in the workspace, not from the records,
     so it has to go back with them — otherwise the first customer created after a reset
     would be LASC-000006 on an empty book. */
  s.counters = { ...s.counters, customerCode: 0 };
  const detail =
    Object.entries(removed)
      .filter(([, n]) => n > 0)
      .map(([kind, n]) => `${kind}: ${n}`)
      .join(", ") || "nothing to remove";
  audit(s, u, "WORKSPACE_RESET", "LAS Central", detail);
  return removed;
}
export function snapshot(s) {
  migrate(s);
  const loans = s.loans.map((l) => {
    const copy = structuredClone(l);
    if (!copy.schedule) {
      copy.schedule = repaymentSchedule(copy, find(s.proposals, l.proposalId));
      applyPrincipal(copy, copy.original - copy.principal);
    }
    return copy;
  });
  return {
    ...s,
    loans,
    saleQuotes: Object.fromEntries(
      s.collateral
        .filter((c) => c.status === "Pledged")
        .map((c) => [c.id, saleQuote(s, c.proposalId, c.id)]),
    ),
    customers: s.customers.map((c) => ({
      ...c,
      documents: c.documents.map(({ content, ...d }) => d),
    })),
    stages,
    pledgeStages,
    valuations: Object.fromEntries(
      s.proposals.map((p) => [p.id, valuation(s, p.id)]),
    ),
    concentration: bookConcentration(s),
    /* A standing set of shocks so the risk page has something to draw without a
       round trip; the slider asks /api/scenario for anything else. */
    scenarios: [-10, -20, -30].map((shock) => stressTest(s, shock)),
  };
}
