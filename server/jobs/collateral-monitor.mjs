/*
 * The daily collateral shortfall monitoring run from the command line (human, 2026-11-03), for an
 * external scheduler (Windows Task Scheduler, cron) instead of, or beside, the server's own
 * (integrations/collateral-monitor.mjs startCollateralMonitor). Run from the repository root:
 *
 *   node --env-file-if-exists=.env server/jobs/collateral-monitor.mjs [--date YYYY-MM-DD] [--force]
 *
 *   --date    the monitoring date (IST; default today): the date key, the due-date cut-off of the
 *             exposure and FSDB's price day. SAP's paid amounts and TPI's statuses are as they are now
 *   --force   run again although the day already has a completed run (as Run now does)
 *
 * The same lock as the server's: while a run is under way anywhere, this one stops (exit 2).
 * Exit 0: done, or the day was already done; 1: the run failed (SAP unreadable) or could not
 * start. The summary is printed as JSON; never a customer's email address.
 */
import { runCollateralMonitoring } from "../integrations/collateral-monitor.mjs";

const args = process.argv.slice(2);
const option = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const date = option("--date");
const force = args.includes("--force");

try {
  const r = await runCollateralMonitoring({ date, trigger: "cli", by: "cli", force });
  const { results, ...run } = r.run;
  console.log(JSON.stringify({ skipped: !!r.skipped, ...(r.reason && { reason: r.reason }), ...run }, null, 2));
  process.exitCode = r.run.status === "Failed" ? 1 : 0;
} catch (e) {
  console.error(`COLLATERAL_MONITOR_FAILED ${e.message}`);
  process.exitCode = e.status === 409 ? 2 : 1;
}
// SAP's and SMTP's kept-alive connections would hold the process open.
process.exit(process.exitCode);
