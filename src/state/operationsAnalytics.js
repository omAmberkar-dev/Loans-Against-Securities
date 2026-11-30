/*
 * The Overview's operations charts (the LAS Operations Dashboard v2 design), worked out from the
 * workspace LAS already holds; the one SAP read, the DPD report, stays in the screen.
 *
 *   ltvBands               active facilities by outstanding ÷ collateral value, in LTV bands
 *   originationPipeline    applications in each stage before the facility is active
 *   sanctionedVsDisbursed  sanctions and disbursements by how long ago, total and per business day
 *   overdueAgeing          the DPD report's lines: what is not due, and each overdue band
 *   marginWatchlist        the facilities at or above the margin-call LTV, highest first
 *
 * Pure functions: pages/overview/OperationsCharts.jsx only draws what these return.
 */
const money2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/* The band limits are the dashboard's (its note: "illustrative; set them to your credit policy"). */
export const LTV_BANDS = [
  { band: "Healthy",      range: "<45",   below: 45, tone: "ok" },
  { band: "Watch",        range: "45-50", below: 50, tone: "muted" },
  { band: "Margin Call",  range: "50-60", below: 60, tone: "warn" },
  { band: "Liquidation",  range: "60+",    below: Infinity, tone: "bad" },
];
export const MARGIN_CALL_LTV = 50;
export const LIQUIDATION_LTV = 60;

/* Every active facility with something outstanding and a collateral value: its LTV. A facility not valued yet
   (portfolio.unvalued) has no LTV, so it is in no band. `name` is the customer's name. */
export function facilityLtvs(data, portfolio, nameOf = () => "") {
  const out = [];
  for (const p of data.proposals) {
    if (p.stage !== 80 || portfolio.unvalued.has(p.id)) continue;
    const v = data.valuations[p.id] || {};
    const outstanding = Number(v.outstanding) || 0;
    const value = portfolio.lineCover.get(p.id)?.value ?? (Number(v.market) || 0);
    if (!(outstanding > 0) || !(value > 0)) continue;
    out.push({
      id: p.id,
      account: p.sanctionNo || p.id,
      client: nameOf(p.customerId) || p.partnerDesc || p.id,
      outstanding: money2(outstanding),
      value: money2(value),
      ltv: Math.round((outstanding / value) * 1000) / 10,
      shortfall: portfolio.shortfallList.find((s) => s.id === p.id)?.value || 0,
    });
  }
  return out;
}

export function ltvBands(facilities) {
  return LTV_BANDS.map((b, i) => {
    const lo = i ? LTV_BANDS[i - 1].below : -Infinity;
    const mine = facilities.filter((f) => f.ltv >= lo && f.ltv < b.below);
    const exposure = mine.reduce((s, f) => s + f.outstanding, 0);
    const value = mine.reduce((s, f) => s + f.value, 0);
    return {
      band: b.band,
      range: b.range,
      tone: b.tone,
      accounts: mine.length,
      facilities: mine,
      exposure: money2(exposure),
      avgLtv: value ? Math.round((exposure / value) * 1000) / 10 : 0,
    };
  });
}

/* The facilities in margin call or liquidation, highest LTV first. */
export const marginWatchlist = (facilities, limit = 10) =>
  facilities
    .filter((f) => f.ltv >= MARGIN_CALL_LTV)
    .sort((a, b) => b.ltv - a.ltv || b.outstanding - a.outstanding)
    .slice(0, limit)
    .map((f) => ({ ...f, status: f.ltv >= LIQUIDATION_LTV ? "Liquidation" : "Margin call" }));

/* The stages an application passes before it is an active facility (proposal.stage), in the order it takes them. */
export const PIPELINE_STAGES = [
  [10, "Application"],
  [20, "Assessment"],
  [30, "Sanction approval"],
  [25, "Agreement & pledging"],
  [60, "Pledge"],
];
export const originationPipeline = (proposals) =>
  PIPELINE_STAGES.map(([stage, label]) => {
    const mine = proposals.filter((p) => p.stage === stage);
    return { stage: label, count: mine.length, returned: mine.filter((p) => p.returned).length };
  });

/* Sanctions and disbursements by how long ago, the dashboard's periods. */
const PERIODS = [
  ["Today", 0, 0],
  ["Last 1 week", 1, 7],
  ["1 week – 15 days", 8, 15],
  ["15 days – 1 month", 16, 30],
  ["1 – 3 months", 31, 91],
  ["3 – 6 months", 92, 182],
  ["Over 6 months", 183, Infinity],
];
const dayOf = (v) => String(v ?? "").slice(0, 10);
const ageOf = (date, today) => {
  const a = Date.parse(dayOf(date));
  return Number.isNaN(a) ? null : Math.round((Date.parse(today) - a) / 864e5);
};
/* Monday to Friday among the days that are `lo` to `hi` days before `today`. */
function businessDays(today, lo, hi) {
  let n = 0;
  for (let age = lo; age <= hi; age++) {
    const d = new Date(Date.parse(today) - age * 864e5).getUTCDay();
    if (d !== 0 && d !== 6) n++;
  }
  return n;
}

/* `today`: YYYY-MM-DD. Sanctions are the facilities SAP approved (on their approval date), disbursements the
   drawdowns' loans (on the day they were made). A record dated after today is not counted. */
export function sanctionedVsDisbursed(data, today) {
  const sanctioned = data.proposals
    .filter((p) => p.approvedOn && Number(p.sanction) > 0)
    .map((p) => ({ age: ageOf(p.approvedOn, today), value: Number(p.sanction) }));
  const disbursed = data.loans
    .filter((l) => l.disbursedAt && Number(l.original) > 0)
    .map((l) => ({ age: ageOf(l.disbursedAt, today), value: Number(l.original) }));
  const oldest = Math.max(0, ...[...sanctioned, ...disbursed].map((r) => r.age ?? 0));
  return PERIODS.map(([period, lo, hi]) => {
    const inside = (r) => r.age !== null && r.age >= lo && r.age <= hi;
    const s = sanctioned.filter(inside).reduce((a, r) => a + r.value, 0);
    const d = disbursed.filter(inside).reduce((a, r) => a + r.value, 0);
    const days = businessDays(today, lo, Math.min(hi, oldest));
    return {
      period,
      businessDays: days,
      sanctioned: money2(s),
      disbursed: money2(d),
      sanctionedAvg: days ? money2(s / days) : 0,
      disbursedAvg: days ? money2(d / days) : 0,
      disbursedPct: s ? Math.round((d / s) * 1000) / 10 : 0,
    };
  });
}

/* The DPD report's analysis.byClass: the first line (Standard, DPD 0) is not due; the others are overdue bands. */
export function overdueAgeing(byClass) {
  const [current, ...overdue] = byClass || [];
  return {
    notDue: money2(current?.principal),
    buckets: overdue.map((b) => ({ bucket: b.classification || "Unclassified", range: b.range, accounts: b.accounts, outstanding: money2(b.principal) })),
  };
}

/* Portfolio LTV: what is outstanding on the valued facilities ÷ their collateral value, in %; null when none is valued. */
export function portfolioLtv(facilities) {
  const value = facilities.reduce((s, f) => s + f.value, 0);
  const out = facilities.reduce((s, f) => s + f.outstanding, 0);
  return value ? Math.round((out / value) * 1000) / 10 : null;
}

/* What happened today: the drawdowns made (their loans' original amounts) and the receipts collected (approved or
   already allocated; a receipt is dated by its own receipt date). `today`: YYYY-MM-DD. */
export function todaysFigures(data, today) {
  const sum = (list, amount) => money2(list.reduce((s, x) => s + (Number(amount(x)) || 0), 0));
  return {
    disbursed: sum(data.loans.filter((l) => dayOf(l.disbursedAt) === today), (l) => l.original),
    collected: sum(
      (data.receipts || []).filter((r) => dayOf(r.date) === today && (r.status === "Approved" || r.status === "Allocated")),
      (r) => r.amount,
    ),
  };
}
