/*
 * The scheduled SAP jobs, carried by a signed-in browser tab (human, 2026-11-13: "All SAP calls
 * through the FE only ... all SAP calls via the relay running at 3001"). In relay mode the server
 * never calls SAP itself, so its timers cannot run these; instead each signed-in tab calls
 * POST /api/jobs/catch-up when it opens and every few minutes (src/App.jsx), and whatever is due
 * runs inside that request: its SAP calls go through that tab and its relay, as every user call.
 *
 *   drawdown auto-settle     every LAS drawdown deal SAP still holds as a contract (each call)
 *   collateral shortfall     today's run, once its time has passed and it has not completed
 *   limit monitoring EOD     today's end-of-day check, likewise
 *
 * Each job keeps its own due check and lock, so two tabs asking at once run it once. Outside relay
 * mode the server's own timers run them (server/index.mjs) and this does nothing.
 */
import { sendJson } from "../http/response.mjs";
import { loadServices, relayMode } from "../integrations/sap/client.mjs";
import { settleDrawdowns } from "../integrations/sap/drawdown-settler.mjs";
import { readMonitoringConfig, runCollateralMonitoring, scheduleCheck } from "../integrations/collateral-monitor.mjs";
import { limitScheduleCheck, limitStoreFile, readLimitConfig, runLimitMonitoring } from "../integrations/limit-monitor.mjs";
import { readStore } from "../workspace/collateral-monitoring-store.mjs";

const text = (v) => String(v ?? "").trim().toLowerCase();
let busy = false;

/* One job, its outcome in words; a failure is said, never thrown (the other jobs still run). */
async function job(name, run) {
  try {
    return { job: name, ...(await run()) };
  } catch (e) {
    if (e?.status === 409) return { job: name, skipped: "already running" };
    console.error(`JOB_CATCH_UP_FAILED ${name}: ${e?.message}`);
    return { job: name, error: String(e?.message || e) };
  }
}

export async function postJobsCatchUp({ res, user, env = process.env, now = Date.now }) {
  if (!relayMode()) return sendJson(res, 200, { ran: [], skipped: "the server's own schedulers run the jobs" });
  if (busy) return sendJson(res, 200, { ran: [], skipped: "another tab is running them" });
  busy = true;
  const ran = [];
  try {
    if (text(env.DRAWDOWN_AUTO_SETTLE) !== "off")
      ran.push(
        await job("drawdown auto-settle", async () => {
          const all = loadServices();
          const services = { drawdown: all.get("lasDrawdown"), instrument: all.get("trmIrate"), flowPost: all.get("trmFlowPost") };
          if (!services.drawdown || !services.instrument || services.drawdown.unavailable || services.instrument.unavailable) return { skipped: "SAP is not set up" };
          if (services.flowPost?.unavailable) services.flowPost = undefined;
          await settleDrawdowns(services, console);
          return { done: true };
        }),
      );
    if (text(env.COLLATERAL_MONITOR) !== "off")
      ran.push(
        await job("collateral shortfall", async () => {
          const c = readMonitoringConfig();
          const why = c.scheduler.enabled ? scheduleCheck(readStore(), c, now()) : "scheduler off";
          if (why !== "run") return { skipped: why };
          const { run } = await runCollateralMonitoring({ trigger: "scheduler", by: user.username }, { config: c, now, env });
          return { done: run.status };
        }),
      );
    if (text(env.LIMIT_MONITOR) !== "off")
      ran.push(
        await job("limit monitoring EOD", async () => {
          const c = readLimitConfig();
          const why = c.enabled ? limitScheduleCheck(readStore(limitStoreFile()), c, now()) : "off";
          if (why !== "run") return { skipped: why };
          const { run } = await runLimitMonitoring({ trigger: "scheduler", by: user.username }, { config: c, now, env });
          return { done: run.runId };
        }),
      );
  } finally {
    busy = false;
  }
  return sendJson(res, 200, { ran });
}
