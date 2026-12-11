/*
 * A signed-in user's access, read from SAP on every API call (human, 2026-12-10: "open pages without a reload"
 * must also see a role an admin just edited). The session token carries the grants from sign-in
 * (workspace/sessions.mjs), but they decide nothing here: each call runs with the user's roles as SAP holds them now.
 *
 * Nothing is kept between calls (AGENTS.md: all storage is SAP's). Calls of one user that arrive while a read is
 * still in flight share that read, so a page opening a dozen requests at once reads SAP once, not a dozen times.
 *
 *   - the user no longer holds session:login          → 401, the screen returns to sign-in
 *   - the roles or grants differ from the token's      → the call runs with the fresh grants, and the response
 *                                                         says X-Access-Changed so the open screen reloads who
 *                                                         the user is (/api/me) and hides what is no longer theirs
 *   - SAP cannot be read just now                      → the call runs with the token's grants (as before this check)
 */
import { accessOf } from "../integrations/sap/las-roles.mjs";
import { holds } from "../services/authorizations.mjs";
import { DomainError } from "../services/index.mjs";
import { usersFromSap } from "../controllers/auth.controller.mjs";

export const ACCESS_CHANGED_HEADER = "X-Access-Changed";

/* Today in India (YYYY-MM-DD): the day role assignments are valid on. */
const todayIst = (now = Date.now()) => new Date(now + 5.5 * 3600000).toISOString().slice(0, 10);

const inFlight = new Map(); // username → the read in progress
const read = (username, deps) => {
  if (!inFlight.has(username)) {
    const p = Promise.resolve()
      .then(() => (deps.accessOf || accessOf)(username, todayIst()))
      .finally(() => inFlight.delete(username));
    inFlight.set(username, p);
  }
  return inFlight.get(username);
};

const same = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...(b || [])].sort());

/* `user` as the token names it → the user to run this call as, with `accessChanged` when SAP's answer differs. */
export async function withCurrentAccess(user, deps = {}) {
  if (!user?.token || !(deps.usersFromSap || usersFromSap)()) return user;
  let access;
  try {
    access = await read(user.username, deps);
  } catch {
    return user;
  }
  if (!holds(access.grants, "session", "login")) throw new DomainError("Please sign in.", 401);
  if (same(access.grants, user.grants) && same(access.roles, user.roles)) return user;
  return { ...user, role: access.roles.join(", "), roles: access.roles, grants: access.grants, accessChanged: true };
}
