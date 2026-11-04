/*
 * Collateral shortfall monitoring (human, 2026-11-03; integrations/collateral-monitor.mjs):
 *
 *   GET  /api/collateral-monitoring       the monitor's store as the screen shows it: every event,
 *                                         the last runs, and the config that matters (emails on or
 *                                         off, the run time, what the email footer lacks)
 *   POST /api/collateral-monitoring/run   Run now / Retry: today's run again, under the same lock
 *                                         as the scheduler's (409 while one is under way); sends
 *                                         only the notices still owed
 *   GET  /api/collateral-monitoring/live  Limit Monitoring's valuation now (human, 2026-11-04):
 *                                         read only, no email, nothing stored, no lock; kept 60 s
 *                                         (fresh=1 reads again). SAP unreadable: 502
 *
 * permissions.mjs: collateralMonitorView reads, collateralMonitorRun runs; only
 * collateralMonitorEmails sees a customer's email address (masked for the others).
 */
import { sendJson } from "../http/response.mjs";
import { liveValuationCached, monitoringView, runCollateralMonitoring } from "../integrations/collateral-monitor.mjs";
import { EXPOSURE_NOTE, eventView } from "../services/collateral-monitoring.mjs";
import { DomainError, permissions } from "../services/index.mjs";

const allowed = (key, user) => permissions[key].includes(user?.role);

/* GET /api/collateral-monitoring */
export async function getCollateralMonitoring({ res, user }) {
  if (!allowed("collateralMonitorView", user)) throw new DomainError(`You are signed in as ${user?.role}, which cannot see collateral shortfall monitoring.`, 403);
  const view = monitoringView();
  const fullEmail = allowed("collateralMonitorEmails", user);
  return sendJson(res, 200, {
    ...view,
    exposureNote: EXPOSURE_NOTE,
    canRun: allowed("collateralMonitorRun", user),
    events: view.events.map((e) => eventView(e, { fullEmail })),
    runs: view.runs.map(({ results, ...r }) => ({ ...r, results: results.map(({ customerName, ...x }) => x) })),
  });
}

/* GET /api/collateral-monitoring/live */
export async function getLiveValuation({ res, url, user }) {
  if (!allowed("collateralMonitorView", user)) throw new DomainError(`You are signed in as ${user?.role}, which cannot see collateral valuations.`, 403);
  try {
    return sendJson(res, 200, await liveValuationCached({ fresh: url?.searchParams?.get("fresh") === "1" }));
  } catch (e) {
    if (e instanceof DomainError) throw e;
    throw new DomainError(`SAP could not be reached for the collateral valuation: ${e.message}`, 502);
  }
}

/* POST /api/collateral-monitoring/run */
export async function postCollateralMonitoringRun({ res, user }) {
  if (!allowed("collateralMonitorRun", user)) throw new DomainError(`You are signed in as ${user?.role}, and only a checker runs collateral shortfall monitoring.`, 403);
  const r = await runCollateralMonitoring({ trigger: "manual", by: user.username, force: true });
  const { results, ...run } = r.run;
  return sendJson(res, 200, { ok: true, run });
}
