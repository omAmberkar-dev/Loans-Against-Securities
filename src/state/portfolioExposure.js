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
