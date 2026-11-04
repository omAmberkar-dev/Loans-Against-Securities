/*
 * Limit monitoring's end-of-day alerts (human, 2026-11-04; integrations/limit-monitor.mjs):
 *
 *   GET  /api/limit-monitoring/eod       the EOD days captured (each facility's Sanctioned Amount
 *                                        and Updated Max Loan Amount), the alerts with their
 *                                        attempts, the last runs and the config that matters
 *   POST /api/limit-monitoring/eod/run   Run EOD check: today's run now, as the scheduler would
 *                                        (refused before the run time; 409 while one is under
 *                                        way). Today's snapshot is captured once: running again
 *                                        sends only what is still owed, never a duplicate
 *
 * permissions.mjs, as collateral monitoring: collateralMonitorView reads, collateralMonitorRun
 * runs; only collateralMonitorEmails sees a customer's e-mail address (masked for the others).
 */
import { sendJson } from "../http/response.mjs";
import { limitMonitoringView, runLimitMonitoring } from "../integrations/limit-monitor.mjs";
import { maskEmail } from "../services/collateral-monitoring.mjs";
import { DomainError, permissions } from "../services/index.mjs";

const allowed = (key, user) => permissions[key].includes(user?.role);

/* GET /api/limit-monitoring/eod */
export async function getLimitMonitoringEod({ res, user }) {
  if (!allowed("collateralMonitorView", user)) throw new DomainError(`You are signed in as ${user?.role}, which cannot see limit monitoring.`, 403);
  const view = limitMonitoringView();
  const full = allowed("collateralMonitorEmails", user);
  return sendJson(res, 200, {
    ...view,
    canRun: allowed("collateralMonitorRun", user),
    alerts: view.alerts.map((a) => ({ ...a, attempts: a.attempts.map((x) => ({ ...x, recipient: full ? x.recipient : maskEmail(x.recipient) })) })),
  });
}

/* POST /api/limit-monitoring/eod/run */
export async function postLimitMonitoringEodRun({ res, user }) {
  if (!allowed("collateralMonitorRun", user)) throw new DomainError(`You are signed in as ${user?.role}, and only a checker runs the end-of-day limit check.`, 403);
  const { run } = await runLimitMonitoring({ trigger: "manual", by: user.username });
  const { results, ...rest } = run;
  return sendJson(res, 200, { ok: true, run: { ...rest, due: results.filter((r) => r.due).length, facilities: results.length } });
}
