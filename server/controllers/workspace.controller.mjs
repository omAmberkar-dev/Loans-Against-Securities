import { loadWorkspace } from "../workspace/sap-workspace.mjs";
import { sendJson } from "../http/response.mjs";
import { sapState } from "./customer-request-sap.controller.mjs";
import { snapshot, stressTest } from "../services/index.mjs";

/* GET /api/state — the whole workspace as the client sees it, read from SAP now: LAS keeps no
   data of its own (sap-workspace.mjs). The customer requests are SAP's rows too
   (ZFS_SD_LASWEB, customer-request-sap.controller.mjs); a failure there leaves their list
   empty with the reason, never the rest of the screens. */
export async function getState({ res }) {
  const [s, requests] = await Promise.all([loadWorkspace(), sapState()]);
  return sendJson(res, 200, { ...snapshot(s), ...requests });
}

/* GET /api/scenario?shock=N — read-only what-if.
   A GET with no side effects, so it needs no transaction and no CSRF check; the shock
   is clamped rather than rejected so a slider can never produce an error the operator
   has to dismiss. */
export async function getScenario({ res, url }) {
  const raw = Number(url.searchParams.get("shock"));
  const shock = Number.isFinite(raw) ? Math.max(-90, Math.min(90, raw)) : 0;
  return sendJson(res, 200, stressTest(await loadWorkspace(), shock));
}
