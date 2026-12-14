import { deleteSession, issueSession } from "../workspace/sessions.mjs";
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { SESSION_COOKIE } from "../middleware/auth.mjs";
import { isAllowedOrigin } from "../middleware/cors.mjs";
import { throttleLogin } from "../middleware/login-throttle.mjs";
import { credentialsValid, LOGIN_ROLES } from "../services/auth.mjs";
import { DomainError } from "../services/index.mjs";
import { passwordMatches } from "../services/passwords.mjs";
import { findUser } from "../integrations/sap/las-users.mjs";
import { requireSapReachable } from "../integrations/sap/connection.mjs";
import { clearFailures, isBlocked, registerFailure } from "../integrations/sap/login-lock.mjs";
import { accessOf } from "../integrations/sap/las-roles.mjs";
import { holds, legacyGrants } from "../services/authorizations.mjs";

export const SESSION_HOURS = 8; // the absolute limit, from sign-in (the idle limit is IDLE_MS in workspace/sessions.mjs)
/* "; Secure" when the browser came over https (human, 2026-11-12: the screens and API served from
   Azure; its front end hands this server plain http and says the scheme in x-forwarded-proto), so
   the session cookie never travels over plain http. Not locally (http://127.0.0.1), where a Secure
   cookie would never come back. */
export const secureFlag = (req) =>
  String(req?.headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase() === "https" ? "; Secure" : "";

/* The cookie's site rules: a frontend on another allowed origin (middleware/cors.mjs) needs
   SameSite=None; Secure for the browser to send it back; otherwise Strict as before. */
export const siteRules = (req) =>
  isAllowedOrigin(req.headers.origin) ? "SameSite=None; Secure" : `SameSite=Strict${secureFlag(req)}`;

/* Where users come from: the SAP users table (ZFS_LAS_WEB_USR, docs/ROLE-BASED-USERS.md), or, with LAS_USERS=demo
   (tests and local demos only), the demo roles sharing LAS_DEMO_PASSWORD. */
export const usersFromSap = (env = process.env) => String(env.LAS_USERS || "sap").trim().toLowerCase() !== "demo";

const WRONG = "Wrong user id or password. Check Caps Lock and try again.";
const BLOCKED = "This LAS user is blocked after too many wrong passwords. Ask an administrator or superuser to unblock it.";

/* The signed-in user from the SAP users table, or a refusal that does not say which part was wrong. */
async function sapUser(userId, password, deps) {
  const row = await (deps.findUser || findUser)(userId);
  // A blocked user stays blocked, even with the right password: only an administrator or superuser unblocks.
  if (isBlocked(row)) throw new DomainError(BLOCKED, 403, { field: "username" });
  // The password is checked even for an unknown user, so the answer takes as long either way.
  const matches = passwordMatches(password, row?.salt || "0".repeat(32), row?.hash || "0".repeat(128));
  if (!row || !matches) {
    // The third wrong password warns, the fifth blocks (integrations/sap/login-lock.mjs).
    const failed = row ? await registerFailure(row, deps) : { left: null };
    if (failed.blocked) throw new DomainError(BLOCKED, 403, { field: "username" });
    if (failed.warn) throw new DomainError(`${WRONG} Only ${failed.left} ${failed.left === 1 ? "chance is" : "chances are"} left before this user is blocked.`, 401, { field: "password" });
    throw new DomainError(WRONG, 401, { field: "password" });
  }
  await clearFailures(row, deps);
  if (row.active === false) throw new DomainError("This LAS user is disabled. Ask an admin to enable it.", 403, { field: "username" });
  const username = String(row.user_id).trim();
  // Whitelisting (docs/ROLE-BASED-USERS.md): the roles valid today decide, and signing in is itself a grant
  // (session:login), which the SYSTEM role does not hold.
  const access = await (deps.accessOf || accessOf)(username, todayIst());
  if (!holds(access.grants, "session", "login")) throw new DomainError("This LAS user cannot sign in.", 403, { field: "username" });
  return { username, role: access.roles.join(", "), roles: access.roles, grants: access.grants, name: String(row.uname || "").trim(), designation: String(row.designation || "").trim() };
}

/* Today in India (YYYY-MM-DD): the day role assignments are valid on. */
const todayIst = (now = Date.now()) => new Date(now + 5.5 * 3600000).toISOString().slice(0, 10);

/* The demo users: each sign-in role is a username, all with LAS_DEMO_PASSWORD. Which part is wrong is said plainly
   (the users are listed on the sign-in page, so naming an unknown one gives nothing away). */
function demoUser(username, password) {
  if (!LOGIN_ROLES.includes(username))
    throw new DomainError(`There is no LAS user "${username.slice(0, 40)}". Use one of: ${LOGIN_ROLES.join(", ")}.`, 401, { field: "username" });
  if (!credentialsValid(username, password))
    throw new DomainError(`Wrong password for user ${username}. Check Caps Lock and try again.`, 401, { field: "password" });
  return { username, role: username, roles: [username], grants: legacyGrants(username), name: "" };
}

/* POST /api/login — issues an eight-hour HttpOnly, SameSite=Strict session cookie. */
export async function login({ req, res }, deps = {}) {
  const b = await readJsonBody(req);
  throttleLogin(req.socket.remoteAddress);
  const raw = typeof b.username === "string" ? b.username.trim() : "";
  if (!raw) throw new DomainError("Enter your user id.", 400, { field: "username" });
  if (typeof b.password !== "string" || !b.password) throw new DomainError("Enter your password.", 400, { field: "password" });
  // SAP user ids are lower case; the demo roles keep their own spelling (checkerL2).
  // SAP's connection is checked first, so an unreachable SAP is named as VPN, SAP Bridge or relay (connection.mjs).
  if (usersFromSap()) await (deps.requireSapReachable || requireSapReachable)();
  const user = usersFromSap() ? await sapUser(raw.toLowerCase(), b.password, deps) : demoUser(raw, b.password);
  // A signed token any instance can check, after a restart too (workspace/sessions.mjs).
  const token = issueSession(user.username, Date.now() + SESSION_HOURS * 3600000, user.role, user.name, { roles: user.roles, grants: user.grants, designation: user.designation });
  return sendJson(
    res,
    200,
    // The token in the body too: screens on another site send it as a Bearer header (middleware/auth.mjs).
    { user: shown(user), token },
    {
      "Set-Cookie": `${SESSION_COOKIE}=${token}; HttpOnly; ${siteRules(req)}; Path=/; Max-Age=${SESSION_HOURS * 3600}`,
    },
  );
}

/* What the screens get of a user: who, their roles, and the grants that decide which pages, cards and buttons show. */
const shown = (user) => ({ username: user.username, role: user.role, roles: user.roles || [user.role], grants: user.grants || [], name: user.name || "", designation: user.designation || "" });

/* GET /api/me — the signed-in user, so a reload can skip the login page.
   The grants ride in the signed token from sign-in, so a role an admin edits meanwhile would not reach an open
   session until it expired. A reload therefore re-reads the user's roles from SAP, as a fresh logon would, and when
   they differ issues a new token (same expiry) in the cookie and the body. A user who no longer holds session:login is
   signed out (401). If SAP cannot be read just now, the session carries on with the grants it has. */
export async function me({ req, res, user }, deps = {}) {
  if (!usersFromSap() || !user.token) return sendJson(res, 200, { user: shown(user) });
  let access;
  try {
    access = await (deps.accessOf || accessOf)(user.username, todayIst());
  } catch {
    return sendJson(res, 200, { user: shown(user) });
  }
  if (!holds(access.grants, "session", "login")) throw new DomainError("Please sign in.", 401);
  const same = (a, b) => JSON.stringify([...(a || [])].sort()) === JSON.stringify([...(b || [])].sort());
  if (same(access.grants, user.grants) && same(access.roles, user.roles)) return sendJson(res, 200, { user: shown(user) });
  const fresh = { ...user, role: access.roles.join(", "), roles: access.roles, grants: access.grants };
  const token = issueSession(user.username, user.expires, fresh.role, user.name, { roles: fresh.roles, grants: fresh.grants, designation: user.designation });
  const maxAge = Math.max(0, Math.floor((user.expires - Date.now()) / 1000));
  return sendJson(res, 200, { user: shown(fresh), token }, { "Set-Cookie": `${SESSION_COOKIE}=${token}; HttpOnly; ${siteRules(req)}; Path=/; Max-Age=${maxAge}` });
}

/* POST /api/logout */
export function logout({ req, res, user }) {
  deleteSession(user.token);
  return sendJson(
    res,
    200,
    { ok: true },
    {
      "Set-Cookie": `${SESSION_COOKIE}=; HttpOnly; ${siteRules(req)}; Path=/; Max-Age=0`,
    },
  );
}
