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

// SAP's sanction cover is not the local pledged-holdings valuation. Until a
// facility has valued holdings, the overview cannot call its missing cover a breach.
export function overviewPortfolio(data) {
  const unvalued = new Set(
    data.sanctions?.source === "sap"
      ? data.proposals
          .filter((p) => p.stage === 80 && !data.collateral.some((c) => c.proposalId === p.id && c.status === "Pledged"))
          .map((p) => p.id)
      : [],
  );
  const shortfalls = data.proposals.filter((p) => !unvalued.has(p.id) && data.valuations[p.id]?.shortfall > 0);
  const available = Object.values(data.drawingPower ?? data.valuations).reduce(
    (sum, entry) => sum + (typeof entry === "number" ? entry : entry.available || 0),
    0,
  );
  return {
    unvalued,
    available,
    shortfalls: shortfalls.length,
    shortfall: shortfalls.reduce((sum, p) => sum + data.valuations[p.id].shortfall, 0),
  };
}
