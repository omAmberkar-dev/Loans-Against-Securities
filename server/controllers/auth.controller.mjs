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

const SESSION_HOURS = 8;
/* "; Secure" when the browser came over https (human, 2026-11-12: the screens and API served from
   Azure; its front end hands this server plain http and says the scheme in x-forwarded-proto), so
   the session cookie never travels over plain http. Not locally (http://127.0.0.1), where a Secure
   cookie would never come back. */
export const secureFlag = (req) =>
  String(req?.headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase() === "https" ? "; Secure" : "";

/* The cookie's site rules: a frontend on another allowed origin (middleware/cors.mjs) needs
   SameSite=None; Secure for the browser to send it back; otherwise Strict as before. */
const siteRules = (req) =>
  isAllowedOrigin(req.headers.origin) ? "SameSite=None; Secure" : `SameSite=Strict${secureFlag(req)}`;

/* Where users come from: the SAP users table (ZFS_LAS_WEB_USR, docs/ROLE-BASED-USERS.md), or, with LAS_USERS=demo
   (tests and local demos only), the demo roles sharing LAS_DEMO_PASSWORD. */
export const usersFromSap = (env = process.env) => String(env.LAS_USERS || "sap").trim().toLowerCase() !== "demo";

const WRONG = "Wrong user id or password. Check Caps Lock and try again.";

/* The signed-in user from the SAP users table, or a refusal that does not say which part was wrong. */
async function sapUser(userId, password, deps) {
  const row = await (deps.findUser || findUser)(userId);
  // The password is checked even for an unknown user, so the answer takes as long either way.
  const matches = passwordMatches(password, row?.salt || "0".repeat(32), row?.hash || "0".repeat(128));
  if (!row || !matches) throw new DomainError(WRONG, 401, { field: "password" });
  if (row.active === false) throw new DomainError("This LAS user is disabled. Ask an admin to enable it.", 403, { field: "username" });
  const role = String(row.role || "").trim();
  if (!LOGIN_ROLES.includes(role)) throw new DomainError("This LAS user cannot sign in.", 403, { field: "username" });
  return { username: String(row.user_id).trim(), role, name: String(row.uname || "").trim() };
}

/* The demo users: each sign-in role is a username, all with LAS_DEMO_PASSWORD. Which part is wrong is said plainly
   (the users are listed on the sign-in page, so naming an unknown one gives nothing away). */
function demoUser(username, password) {
  if (!LOGIN_ROLES.includes(username))
    throw new DomainError(`There is no LAS user "${username.slice(0, 40)}". Use one of: ${LOGIN_ROLES.join(", ")}.`, 401, { field: "username" });
  if (!credentialsValid(username, password))
    throw new DomainError(`Wrong password for user ${username}. Check Caps Lock and try again.`, 401, { field: "password" });
  return { username, role: username, name: "" };
}

/* POST /api/login — issues an eight-hour HttpOnly, SameSite=Strict session cookie. */
export async function login({ req, res }, deps = {}) {
  const b = await readJsonBody(req);
  throttleLogin(req.socket.remoteAddress);
  const raw = typeof b.username === "string" ? b.username.trim() : "";
  if (!raw) throw new DomainError("Enter your user id.", 400, { field: "username" });
  if (typeof b.password !== "string" || !b.password) throw new DomainError("Enter your password.", 400, { field: "password" });
  // SAP user ids are lower case; the demo roles keep their own spelling (checkerL2).
  const user = usersFromSap() ? await sapUser(raw.toLowerCase(), b.password, deps) : demoUser(raw, b.password);
  // A signed token any instance can check, after a restart too (workspace/sessions.mjs).
  const token = issueSession(user.username, Date.now() + SESSION_HOURS * 3600000, user.role, user.name);
  return sendJson(
    res,
    200,
    // The token in the body too: screens on another site send it as a Bearer header (middleware/auth.mjs).
    { user, token },
    {
      "Set-Cookie": `${SESSION_COOKIE}=${token}; HttpOnly; ${siteRules(req)}; Path=/; Max-Age=${SESSION_HOURS * 3600}`,
    },
  );
}

/* GET /api/me — the signed-in user, so a reload can skip the login page. */
export function me({ res, user }) {
  return sendJson(res, 200, {
    user: { username: user.username, role: user.role, name: user.name || "" },
  });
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
