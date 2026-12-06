/*
 * The Customer Onboarding portal's id of a business partner (human, 2026-12-03). A customer created from the portal carries
 * PORTAL-<id> on its partner (portal-customer.mjs). A customer LAS created through its customer request has no PORTAL- prefix
 * (customer.mjs writes the request id as the external id), but the request id is that customer's portal id: its LasWebTP row
 * (ZFS_LAS_WEB_T009) names the partner, and RequestID is the id (e.g. CR00000107).
 *
 * Rule: PORTAL-<id> on the partner first; otherwise the RequestID of the one LasWebTP row naming the partner. Exactly one row
 * with a non-empty RequestID gives it; none or several give "" (the caller skips the portal and logs why). The id is a string
 * throughout. A failed SAP read gives "" too, logged, so a notice is never sent under a guessed id.
 */
import { sapService } from "./sap/customer.mjs";
import { listRequests } from "./sap/customer-requests.mjs";

const PORTAL_PREFIX = /^PORTAL-(\d+)$/;
const str = (v) => String(v ?? "").trim();

/* The partner number as SAP keys it in LasWebTP: 10 digits with leading zeros. */
const keyOf = (bp) => (/^\d+$/.test(bp) ? bp.padStart(10, "0") : bp);

/* The RequestIDs of the LasWebTP rows naming this partner (at most two are read: more than one is ambiguous). */
export async function requestIdsOfPartner(partner) {
  const bp = str(partner);
  if (!bp) return [];
  const { rows } = await listRequests(sapService("lasWeb"), { where: `BusinessPartner eq '${keyOf(bp).replace(/'/g, "''")}'`, top: 2 });
  return rows.map((r) => str(r.RequestID)).filter(Boolean);
}

let lookup = requestIdsOfPartner;
/* Tests only: answers the lookup in place of SAP's. Returns the lookup it replaced, to put back. */
export function setRequestIdLookup(fn) {
  const previous = lookup;
  lookup = fn;
  return previous;
}

/* The portal id of a partner, as a string, or "". `externalId` is the partner's BusinessPartnerIDByExtSystem. */
export async function portalIdOfPartner({ partner, externalId } = {}) {
  const fromExternal = PORTAL_PREFIX.exec(str(externalId))?.[1];
  if (fromExternal) return fromExternal;
  const bp = str(partner);
  if (!bp) return "";
  let ids;
  try {
    ids = await lookup(bp);
  } catch (e) {
    console.error(`PORTAL_ID_LOOKUP_FAILED partner=${bp}: ${e.message}. Not told to the portal.`);
    return "";
  }
  if (ids.length === 1) return ids[0];
  console.debug(`PORTAL_ID_NOT_FOUND partner=${bp}: ${ids.length} customer request rows name it, so it is not a portal customer`);
  return "";
}
