// Rank active facilities by outstanding without changing the workspace's order.
export function topPortfolioExposures(proposals, valuations, limit = 5) {
  return proposals
    .filter((proposal) => proposal.stage === 80)
    .map((proposal) => ({ proposal, valuation: valuations[proposal.id] || {} }))
    .sort(
      (a, b) =>
        (b.valuation.outstanding || 0) - (a.valuation.outstanding || 0) ||
        a.proposal.id.localeCompare(b.proposal.id),
    )
    .slice(0, limit);
}

const money2 = (n) => Math.round(n * 100) / 100;

// SAP's sanction cover is not the local pledged-holdings valuation. A facility with no pledged holdings is
// covered by its sanctioned collateral lines (human, 2026-11-20): its collateral value is the lines' value, and
// its shortfall is what is outstanding beyond their max loan. A facility with neither holdings nor lines stays
// unvalued, so the overview cannot call its missing cover a breach.
export function overviewPortfolio(data) {
  const sap = data.sanctions?.source === "sap";
  const pledged = new Set(data.collateral.filter((c) => c.status === "Pledged").map((c) => c.proposalId));
  const unvalued = new Set();
  const lineCover = new Map(); // proposal id -> { value, maxLoan } from its sanctioned collateral lines
  if (sap) {
    for (const p of data.proposals) {
      if (p.stage !== 80 || pledged.has(p.id)) continue;
      const lines = p.collateralLines || [];
      if (!lines.length) {
        unvalued.add(p.id);
        continue;
      }
      lineCover.set(p.id, {
        value: money2(lines.reduce((sum, l) => sum + (Number(l.value) || 0), 0)),
        maxLoan:
          p.maxLoanAmount ?? money2(lines.reduce((sum, l) => sum + (Number(l.maxLoanAmount) || 0), 0)),
      });
    }
  }
  const shortfalls = new Map(); // proposal id -> margin shortfall (₹)
  for (const p of data.proposals) {
    if (unvalued.has(p.id)) continue;
    const cover = lineCover.get(p.id);
    const short = cover
      ? money2(Math.max(0, (data.valuations[p.id]?.outstanding || 0) - cover.maxLoan))
      : data.valuations[p.id]?.shortfall || 0;
    if (short > 0) shortfalls.set(p.id, short);
  }
  const market = money2(
    Object.values(data.valuations).reduce((sum, v) => sum + (v.market || 0), 0) +
      [...lineCover.values()].reduce((sum, c) => sum + c.value, 0),
  );
  const available = Object.values(data.drawingPower ?? data.valuations).reduce(
    (sum, entry) => sum + (typeof entry === "number" ? entry : entry.available || 0),
    0,
  );
  return {
    unvalued,
    lineCover,
    market,
    available,
    shortfalls: shortfalls.size,
    shortfall: money2([...shortfalls.values()].reduce((sum, s) => sum + s, 0)),
    // Each facility short of cover, largest shortfall first (the Overview's shortfall graph).
    shortfallList: [...shortfalls.entries()].map(([id, value]) => ({ id, value })).sort((a, b) => b.value - a.value),
  };
}
