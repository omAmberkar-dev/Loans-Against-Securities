/*
 * Collateral shortfall monitoring (human, 2026-11-03; integrations/collateral-monitor.mjs):
 *
 *   GET  /api/collateral-monitoring       the monitor's store as the screen shows it: every event,
 *                                         the last runs, and the config that matters (emails on or
 *                                         off, the run time, what the email footer lacks)
 *   POST /api/collateral-monitoring/run   Run now / Retry: today's run again, under the same lock
 *                                         as the scheduler's (409 while one is under way); sends
 *                                         only the notices still owed
 *
 * Limit Monitoring's valuation now is GET /api/collateral-monitoring/live
 * (collateral-live.controller.mjs).
 *
 * permissions.mjs: collateralMonitorView reads, collateralMonitorRun runs; only
 * collateralMonitorEmails sees a customer's email address (masked for the others).
 */
import { sendJson } from "../http/response.mjs";
import { monitoringView, runCollateralMonitoring } from "../integrations/collateral-monitor.mjs";
import { EXPOSURE_NOTE, eventView } from "../services/collateral-monitoring.mjs";
import { DomainError, permissions } from "../services/index.mjs";

const allowed = (key, user) => permissions[key].includes(user?.role);

/* GET /api/collateral-monitoring */
export async function getCollateralMonitoring({ res, user }, deps = {}) {
  if (!allowed("collateralMonitorView", user)) throw new DomainError(`You are signed in as ${user?.role}, which cannot see collateral shortfall monitoring.`, 403);
  const view = await monitoringView(deps.store ? { store: deps.store } : {});
  const fullEmail = allowed("collateralMonitorEmails", user);
  return sendJson(res, 200, {
    ...view,
    exposureNote: EXPOSURE_NOTE,
    canRun: allowed("collateralMonitorRun", user),
    events: view.events.map((e) => eventView(e, { fullEmail })),
    runs: view.runs.map(({ results, ...r }) => ({ ...r, results: results.map(({ customerName, ...x }) => x) })),
  });
}

/* POST /api/collateral-monitoring/run */
export async function postCollateralMonitoringRun({ res, user }) {
  if (!allowed("collateralMonitorRun", user)) throw new DomainError(`You are signed in as ${user?.role}, and only a checker runs collateral shortfall monitoring.`, 403);
  const r = await runCollateralMonitoring({ trigger: "manual", by: user.username, force: true });
  const { results, ...run } = r.run;
  return sendJson(res, 200, { ok: true, run });
}
