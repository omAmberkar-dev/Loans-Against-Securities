/*
 * Who is calling. The session token travels in the HttpOnly las_session cookie; a demo
 * user's role is their username.
 */
import { findSessionUsername } from "../workspace/sessions.mjs";
import { DomainError } from "../services/index.mjs";

export const SESSION_COOKIE = "las_session";

/* The token: the las_session cookie, else an Authorization: Bearer header. The hosted screens
   (Azure Storage) and API (Azure Functions) are different sites, so the browser treats the cookie
   as third-party and may drop it (human, 2026-11-13: "it's asking for the sign in again"); the
   screens send the same signed token as a header too (src/api/client.js). */
export function currentUser(req) {
  const fromCookie = (req.headers.cookie || "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(SESSION_COOKIE + "="))
    ?.slice(SESSION_COOKIE.length + 1);
  const bearer = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ""))?.[1];
  const token = (fromCookie && findSessionUsername(fromCookie) && fromCookie) || bearer || fromCookie;
  if (!token) return null;
  const username = findSessionUsername(token);
  return username ? { username, role: username, token } : null;
}

export function requireUser(req) {
  const u = currentUser(req);
  if (!u) throw new DomainError("Please sign in.", 401);
  return u;
}
