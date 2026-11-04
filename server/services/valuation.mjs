/* Collateral valuation, stress testing, book concentration and sale quotes. */
import { cureDaysFor, ltv, maintenanceLtv, migrate } from "./policy.mjs";
import { check, find, round, today } from "./validation.mjs";
/*
 * What a sanction may still draw. Pledged holdings, revalued at market, govern whenever
 * there are any (valuation's own figure). Until something is pledged, an approved
 * sanction's cover is its collateral lines (the loan application form): each line's max
 * loan is quantity × collateral value × LTV ÷ 100, stored with the line when it was
 * saved, and the limit is the lower of the sanctioned amount and their total. Either way,
 * what is outstanding is taken off.
 */
export function drawingPower(s, p) {
  const v = valuation(s, p.id);
  const pledged = s.collateral.some((c) => c.proposalId === p.id && c.status === "Pledged");
  if (pledged || !p.collateralLines?.length) return v.available;
  /* What the facility may still draw (human, 2026-10-14): SAP's Max Loan Amount (the
     application row's MaxLoanAmount, collateral value × LTV) less what its approved
     drawdowns have drawn; pending ones are taken off by the drawdown check. */
  const maxLoan = p.maxLoanAmount ?? round(p.collateralLines.reduce((a, l) => a + (l.maxLoanAmount || 0), 0));
  /* Never more than was sanctioned (human, 2026-11-04: "out of 600000 I have utilised all", so
     0 is available, not what the collateral's max loan would still allow): the lower of the
     sanctioned amount and the max loan. */
  const sanctioned = Number(p.sanction ?? p.requested);
  const cover = sanctioned > 0 ? Math.min(sanctioned, maxLoan) : maxLoan;
  return round(Math.max(0, cover - v.outstanding));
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
