import { loadWorkspace } from "../workspace/sap-workspace.mjs";
import { customerStore } from "../config.mjs";
import { sendJson } from "../http/response.mjs";
import { sapState } from "./customer-request-sap.controller.mjs";
import { snapshot, stressTest } from "../services/index.mjs";

/* GET /api/state — the whole workspace as the client sees it.
   The SAP mode travels with the workspace so every screen can say the same thing
   about it. It is not part of the workspace state — it is how this server was
   started — so it is attached here rather than inside snapshot(). */
export async function getState({ res }) {
  const state = { ...snapshot(readWorkspace()), mode: effectiveSapMode() };
  /* With SAP as the customer request store, the requests are SAP's rows and the workspace's own
     (unused) list is replaced; with the default store, the workspace's list stands. */
  const requests =
    customerStore === "sap"
      ? await sapState()
      : { customerStore: { mode: "workspace", canReject: true, canReturn: true, canResubmit: true } };
  return sendJson(res, 200, { ...state, ...requests });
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
