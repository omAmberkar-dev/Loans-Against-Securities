import { deleteSession, issueSession } from "../workspace/sessions.mjs";
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { SESSION_COOKIE } from "../middleware/auth.mjs";
import { isAllowedOrigin } from "../middleware/cors.mjs";
import { throttleLogin } from "../middleware/login-throttle.mjs";
import { credentialsValid, ROLES } from "../services/auth.mjs";
import { DomainError } from "../services/index.mjs";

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

/* POST /api/login — issues an eight-hour HttpOnly, SameSite=Strict session cookie. */
export async function login({ req, res }) {
  const b = await readJsonBody(req);
  throttleLogin(req.socket.remoteAddress);
  // Which part is wrong, said plainly, with the field to go to (the users are the demo roles,
  // listed on the sign-in page, so naming an unknown one gives nothing away).
  const username = typeof b.username === "string" ? b.username.trim() : "";
  if (!username) throw new DomainError("Enter your username.", 400, { field: "username" });
  if (!ROLES.includes(username))
    throw new DomainError(`There is no LAS user "${username.slice(0, 40)}". Use one of: ${ROLES.join(", ")}.`, 401, { field: "username" });
  if (typeof b.password !== "string" || !b.password) throw new DomainError("Enter your password.", 400, { field: "password" });
  if (!credentialsValid(username, b.password))
    throw new DomainError(`Wrong password for user ${username}. Check Caps Lock and try again.`, 401, { field: "password" });
  // A signed token any instance can check, after a restart too (workspace/sessions.mjs).
  const token = issueSession(username, Date.now() + SESSION_HOURS * 3600000);
  return sendJson(
    res,
    200,
    // The token in the body too: screens on another site send it as a Bearer header (middleware/auth.mjs).
    { user: { username, role: username }, token },
    {
      "Set-Cookie": `${SESSION_COOKIE}=${token}; HttpOnly; ${siteRules(req)}; Path=/; Max-Age=${SESSION_HOURS * 3600}`,
    },
  );
}

/* GET /api/me — the signed-in user, so a reload can skip the login page. */
export function me({ res, user }) {
  return sendJson(res, 200, {
    user: { username: user.username, role: user.role },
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
