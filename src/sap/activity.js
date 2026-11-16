/*
 * When SAP last answered this tab (any HTTP status: SAP was reached). Set by the browser's SAP client
 * (src/local-api/browser/sap-client.js); read by the "VPN is down" check (components/VpnStatus.jsx),
 * which asks SAP itself only when no screen has heard from it lately (human, 2026-11-14: "remove the
 * extra or redundant API calls").
 */
let answeredAt = 0;
export const noteSapAnswer = (at = Date.now()) => {
  answeredAt = at;
};
export const lastSapAnswer = () => answeredAt;
