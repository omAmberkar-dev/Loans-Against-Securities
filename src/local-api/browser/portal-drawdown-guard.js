/*
 * Stands in for server/integrations/portal-drawdown-guard.mjs in the frontend build (vite.config.mjs):
 * the portal drawdowns' stages are kept by the LAS backend (GET /api/portal/drawdown-origins), asked
 * here before the checker's decision or the maker's Edit & Resubmit on a drawdown. Unreadable: the
 * command is refused with the backend's reason, never let through unchecked.
 */
import { backend } from "./backend.js";
import { portalDrawdownHold } from "../../utils/portalDrawdowns.js";

export const GUARDED_ACTIONS = ["requestDecide", "drawdownResubmit", "drawdownEdit"];

export async function portalDrawdownRefusal(action, payload) {
  if (!GUARDED_ACTIONS.includes(action) || !payload?.id) return "";
  const { drawdowns } = await backend("/portal/drawdown-origins");
  return portalDrawdownHold(drawdowns?.[String(payload.id).replace("-", "/")], action);
}
