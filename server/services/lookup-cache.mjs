/*
 * The pick lists' SAP reference data, kept for a few minutes (human, 2026-11-12: "keep the data of
 * company code, customer, collateral type, security, collateral value, LTV fetching faster"). Every
 * read of them goes to SAP (in relay mode through a browser tab and the relay), so the sanction form
 * re-read the same lists each time it opened. Now one copy per list is shared by every user:
 *
 *   ttl        how long a list is reused (LOOKUP_TTL_MS per list below)
 *   one read   requests that arrive while a list is being read wait for that same read
 *   failures   never kept: the next request reads SAP again
 *   saves      any successful write (POST) to this server clears every list (app.mjs), so a new
 *              customer, security class or LTV shows at once, never after the ttl
 *
 * The data is SAP's master data, the same for every user (one technical SAP login), so sharing it
 * reveals nothing a user could not read anyway.
 */
export const LOOKUP_TTL_MS = {
  companyCodes: 30 * 60 * 1000,
  productTypes: 30 * 60 * 1000,
  sanctionCollateralTypes: 30 * 60 * 1000,
  businessPartners: 5 * 60 * 1000,
  collateralMaster: 2 * 60 * 1000,
};

const lists = new Map(); // key → { at, value } | { pending }

export async function cachedLookup(key, load, { now = Date.now, ttlMs = LOOKUP_TTL_MS[key] ?? 60000 } = {}) {
  const hit = lists.get(key);
  if (hit?.pending) return hit.pending;
  if (hit && now() - hit.at < ttlMs) return hit.value;
  const pending = Promise.resolve()
    .then(load)
    .then(
      (value) => {
        if (lists.get(key)?.pending === pending) lists.set(key, { at: now(), value });
        return value;
      },
      (e) => {
        if (lists.get(key)?.pending === pending) lists.delete(key);
        throw e;
      },
    );
  lists.set(key, { pending });
  return pending;
}

/* After a save: every list is read from SAP again on its next use. */
export function invalidateLookups() {
  lists.clear();
}
