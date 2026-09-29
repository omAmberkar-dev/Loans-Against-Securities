import { readWorkspace } from "../db/workspace.repository.mjs";
import { sendJson } from "../http/response.mjs";
import { effectiveSapMode } from "../integrations/sap/customer.mjs";
import { snapshot, stressTest } from "../services/index.mjs";

/* GET /api/state — the whole workspace as the client sees it.
   The SAP mode travels with the workspace so every screen can say the same thing
   about it. It is not part of the workspace state — it is how this server was
   started — so it is attached here rather than inside snapshot(). */
export function getState({ res }) {
  return sendJson(res, 200, {
    ...snapshot(readWorkspace()),
    mode: effectiveSapMode(),
  });
}

/* GET /api/scenario?shock=N — read-only what-if.
   A GET with no side effects, so it needs no transaction and no CSRF check; the shock
   is clamped rather than rejected so a slider can never produce an error the operator
   has to dismiss. */
export function getScenario({ res, url }) {
  const raw = Number(url.searchParams.get("shock"));
  const shock = Number.isFinite(raw) ? Math.max(-90, Math.min(90, raw)) : 0;
  return sendJson(res, 200, stressTest(readWorkspace(), shock));
}
