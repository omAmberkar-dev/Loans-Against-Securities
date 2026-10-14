import { loadWorkspace } from "../workspace/sap-workspace.mjs";
import { sendJson } from "../http/response.mjs";
import { snapshot, stressTest } from "../services/index.mjs";

/* GET /api/state — the whole workspace as the client sees it, read from SAP now: LAS
   keeps no data of its own (sap-workspace.mjs). */
export async function getState({ res }) {
  return sendJson(res, 200, snapshot(await loadWorkspace()));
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
