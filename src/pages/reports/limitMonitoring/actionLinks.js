/*
 * The Limit Monitoring alert e-mail's three actions as links into LAS (human, 2026-11-11: "in the
 * email we have to pass those three options which would redirect me to the specific pages").
 * Shared by the server, which writes them into the e-mail (integrations/limit-monitor.mjs), and
 * the Limit Monitoring Report, which opens the facility's action from them
 * (LimitMonitoringReport.jsx): one format, so a link always opens what it names.
 *
 *   link   <the LAS address, LINK/APP_URL>/#limits/<action>.<company code>.<facility>, e.g. #limits/pledge.9990.100105
 *          (App.jsx reads "#page/tab"; the tab names the action and the facility)
 *   action prepayment | pledge | sell, the report's own options (LimitActionModal.jsx
 *          LIMIT_ACTIONS): the link runs the same workflow as choosing it in the report
 *
 * Signing in is still needed: a link only says what to open.
 */
export const LIMIT_ACTION_LINKS = [
  { id: "prepayment", label: "Do Prepayment" },
  { id: "pledge", label: "Pledge Extra Collateral" },
  { id: "sell", label: "Authority to Sell the Collateral" },
];
const SAFE = /^[A-Za-z0-9]+$/;

/* The report's tab for an action on a facility: "pledge.9990.100105"; "" for a bad one. */
export const actionTab = (id, companyCode, facilityId) => {
  const c = String(companyCode ?? "").trim(),
    f = String(facilityId ?? "").trim();
  return LIMIT_ACTION_LINKS.some((a) => a.id === id) && SAFE.test(c) && SAFE.test(f) ? `${id}.${c}.${f}` : "";
};

/* A tab back to { id, companyCode, facilityId }, or null when it names no action. */
export function parseActionTab(tab) {
  const m = /^(prepayment|pledge|sell)\.([A-Za-z0-9]+)\.([A-Za-z0-9]+)$/.exec(String(tab ?? ""));
  return m ? { id: m[1], companyCode: m[2], facilityId: m[3] } : null;
}

/* The e-mail's links: [{ id, label, url }]; none without an address or a facility. */
export function actionLinks(appUrl, companyCode, facilityId) {
  const base = String(appUrl ?? "").replace(/\/+$/, "");
  if (!/^https?:\/\//.test(base)) return [];
  return LIMIT_ACTION_LINKS.map((a) => ({ ...a, tab: actionTab(a.id, companyCode, facilityId) }))
    .filter((a) => a.tab)
    .map(({ id, label, tab }) => ({ id, label, url: `${base}/#limits/${tab}` }));
}
