import { seed as sampleWorkspace } from "../helpers/sample-workspace.mjs";

export function seed() {
  const state = sampleWorkspace();
  // Browser fixtures use the same product-type property as SAP's collateral lines.
  // Without it, the dashboard's composition chart was never exercised with data.
  for (const proposal of state.proposals) {
    for (const line of proposal.collateralLines || []) {
      const security = state.securities.find(s => s.id === line.securityId);
      line.productType ||= /MF/.test(security?.type || "") ? "23B" : "23C";
    }
  }
  return state;
}
