/*
 * The checker's guard on a drawdown requested through the Customer Onboarding portal (human,
 * 2026-11-16): runCommand (controllers/command.controller.mjs) asks this before a requestDecide or a
 * drawdownResubmit. A request still with the maker, or returned to the customer, is refused
 * (src/utils/portalDrawdowns.js portalDrawdownHold); a drawdown raised in LAS is never held.
 * The frontend runs runCommand itself in relay mode: there this module is swapped for
 * src/local-api/browser/portal-drawdown-guard.js (vite.config.mjs), which asks the backend.
 */
import { portalDrawdownHold } from "../../src/utils/portalDrawdowns.js";
import { keyOfRequestId, loadPortalDrawdowns } from "../workspace/portal-drawdown-store.mjs";

export const GUARDED_ACTIONS = ["requestDecide", "drawdownResubmit", "drawdownEdit"];

export async function portalDrawdownRefusal(action, payload) {
  if (!GUARDED_ACTIONS.includes(action) || !payload?.id) return "";
  return portalDrawdownHold((await loadPortalDrawdowns())[keyOfRequestId(payload.id)], action);
}
