/*
 * Who is calling. The session token travels in the HttpOnly las_session cookie; a demo
 * user's role is their username.
 */
import { findSessionUsername } from "../db/session.repository.mjs";
import { DomainError } from "../services/index.mjs";

export const SESSION_COOKIE = "las_session";

export function currentUser(req) {
  const token = (req.headers.cookie || "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(SESSION_COOKIE + "="))
    ?.slice(SESSION_COOKIE.length + 1);
  if (!token) return null;
  const username = findSessionUsername(token);
  return username ? { username, role: username, token } : null;
}

export function requireUser(req) {
  const u = currentUser(req);
  if (!u) throw new DomainError("Please sign in.", 401);
  return u;
}
