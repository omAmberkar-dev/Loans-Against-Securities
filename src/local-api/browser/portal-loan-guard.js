/*
 * Stands in for server/integrations/portal-loan-guard.mjs in the frontend build (vite.config.mjs): the portal loan
 * applications' origin records (and so whether one is with the customer for correction) are kept by the LAS backend
 * (GET /api/portal/loan-origins), asked here before the maker's or checker's move on an application. Unreadable: the
 * command is refused with the backend's reason, never let through unchecked.
 */
import { backend } from "./backend.js";
import { HELD, assertNotWithCustomer } from "../../../server/integrations/portal-loan-pushback.mjs";

export async function assertLoanNotWithCustomer(action, payload) {
  if (!HELD.includes(action) || !payload?.id) return;
  const { origins } = await backend("/portal/loan-origins");
  // The backend keys them "<companyCode>/<SrNo>"; the check reads "<companyCode>-<SrNo>".
  const byKey = Object.fromEntries(Object.entries(origins || {}).map(([key, origin]) => [key.replace("/", "-"), origin]));
  assertNotWithCustomer(action, payload, { readOrigins: () => byKey });
}
