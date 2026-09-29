import { createSession, deleteSession } from "../db/session.repository.mjs";
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { SESSION_COOKIE } from "../middleware/auth.mjs";
import { throttleLogin } from "../middleware/login-throttle.mjs";
import { credentialsValid, newSessionToken } from "../services/auth.mjs";
import { DomainError } from "../services/index.mjs";

const SESSION_HOURS = 8;

/* POST /api/login — issues an eight-hour HttpOnly, SameSite=Strict session cookie. */
export async function login({ req, res }) {
  const b = await readJsonBody(req);
  throttleLogin(req.socket.remoteAddress);
  if (!credentialsValid(b.username, b.password))
    throw new DomainError("Incorrect username or password.", 401);
  const token = newSessionToken();
  createSession(token, b.username, Date.now() + SESSION_HOURS * 3600000);
  return sendJson(
    res,
    200,
    { user: { username: b.username, role: b.username } },
    {
      "Set-Cookie": `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_HOURS * 3600}`,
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
export function logout({ res, user }) {
  deleteSession(user.token);
  return sendJson(
    res,
    200,
    { ok: true },
    {
      "Set-Cookie": `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`,
    },
  );
}
