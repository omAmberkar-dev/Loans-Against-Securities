/*
 * Sign-in lockout (human, 2026-12-11): five wrong passwords block a user; the third wrong one warns that two chances
 * are left; a blocked user is unblocked only by an administrator or superuser (Users & roles), never by a password
 * reset. The count and the flag live on the user's SAP row (ZFS_LAS_WEB_USR: failed_count, blocked), so they hold across
 * restarts and servers. Until SAP has those two fields the lockout is off and sign-in works as before.
 */
import { updateUser } from "./las-users.mjs";

export const MAX_FAILS = 5;
export const WARN_FROM = 3;

/* Whether SAP's user row carries the lockout fields. */
export const lockSupported = (row) => !!row && Object.prototype.hasOwnProperty.call(row, "blocked");
export const isBlocked = (row) => lockSupported(row) && row.blocked === true;
const countOf = (row) => Math.max(0, Number(row?.failed_count) || 0);

/* A wrong password for an existing user: counts it, blocks at the fifth. Returns what to tell the user. A failure to
   save the count is not raised: the user gets the plain wrong-password answer. */
export async function registerFailure(row, deps = {}) {
  if (!lockSupported(row)) return { blocked: false, left: null };
  const count = countOf(row) + 1;
  const blocked = count >= MAX_FAILS;
  try {
    await (deps.updateUser || updateUser)(String(row.user_id), { failedCount: Math.min(count, 255), blocked }, "login");
  } catch {
    return { blocked: false, left: null };
  }
  return { blocked, left: blocked ? 0 : MAX_FAILS - count, warn: !blocked && count >= WARN_FROM };
}

/* A right password: the count goes back to zero when it was not. */
export async function clearFailures(row, deps = {}) {
  if (!lockSupported(row) || countOf(row) === 0) return;
  try {
    await (deps.updateUser || updateUser)(String(row.user_id), { failedCount: 0 }, "login");
  } catch {
    // The sign-in goes on; the count is cleared at the next one.
  }
}
