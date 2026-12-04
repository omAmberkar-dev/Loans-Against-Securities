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
 *   POST /api/limit-monitoring/report-run  the Limit Monitoring Report was run: today's alert for
 *                                        each facility below its sanctioned amount, sent at once,
 *                                        once a day per facility (human, 2026-11-11)
 *
 * permissions.mjs, as collateral monitoring: collateralMonitorView reads, collateralMonitorRun
 * runs; only collateralMonitorEmails sees a customer's e-mail address (masked for the others).
 */
import { appUrlFor, readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { istDay } from "../integrations/fsdb-rates.mjs";
import { limitMonitoringView, notifyLimitReport, runLimitMonitoring } from "../integrations/limit-monitor.mjs";
import { maskEmail } from "../services/collateral-monitoring.mjs";
import { DomainError, permissions } from "../services/index.mjs";

const allowed = (key, user) => permissions[key].includes(user?.role);

/* GET /api/limit-monitoring/eod */
export async function getLimitMonitoringEod({ res, user }) {
  if (!allowed("collateralMonitorView", user)) throw new DomainError(`You are signed in as ${user?.role}, which cannot see limit monitoring.`, 403);
  const view = await limitMonitoringView();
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

/* POST /api/limit-monitoring/report-run — anyone who may see the report runs it; the e-mails go
   once per facility per day whoever runs it (limit-monitor.mjs notifyLimitReport). `inject` is for tests: the
   store, the mail and the portal push stand in for the real ones. */
export async function postLimitReportRun({ req, res, user }, inject = {}) {
  if (!allowed("collateralMonitorView", user)) throw new DomainError(`You are signed in as ${user?.role}, which cannot see limit monitoring.`, 403);
  const link = appUrlFor(req);
  /* The facilities and customer e-mails come from the screen, which read them from SAP (human,
     2026-11-16: the backend makes no SAP call and no tab carries one for it). */
  const body = await readJsonBody(req, 5 * 1024 * 1024);
  if (!Array.isArray(body?.facilities)) throw new DomainError("Send the report's facilities (facilities: [...]) with the run.", 400);
  /* A past date's report (2026-11-23): its alerts go with that date's figures, once per facility per date. A future
     date is refused; none means today. */
  const asOf = body.asOf === undefined || body.asOf === null || body.asOf === "" ? "" : String(body.asOf);
  if (asOf && (!/^\d{4}-\d{2}-\d{2}$/.test(asOf) || Number.isNaN(Date.parse(asOf)) || asOf > istDay(Date.now())))
    throw new DomainError("The report's date must be a day up to today.", 400);
  const emails = body.emails && typeof body.emails === "object" ? body.emails : {};
  const emailErrors = body.emailErrors && typeof body.emailErrors === "object" ? body.emailErrors : {};
  // Older browsers send none: the mail still goes, the portal is simply not told (pushPortalNotice skips an empty id).
  const externalIds = body.externalIds && typeof body.externalIds === "object" ? body.externalIds : {};
  const portalIdOk = (v) => (/^PORTAL-\d{1,10}$/.test(String(v ?? "")) ? String(v) : "");
  const deps = {
    appUrl: () => link,
    readFacilities: async () => ({ facilities: body.facilities, errors: [] }),
    emailOf: async (customerNo) => {
      if (emailErrors[customerNo]) throw new Error(String(emailErrors[customerNo]));
      if (!(customerNo in emails)) throw new Error("the report did not read it");
      return { email: String(emails[customerNo] ?? ""), externalId: portalIdOk(externalIds[customerNo]) };
    },
  };
  const out = await notifyLimitReport({ by: user.username, ...(asOf && { asOf }) }, { ...deps, ...inject });
  return sendJson(res, 200, { ok: true, ...out, sent: out.sent.map((x) => ({ ...x })) });
}
