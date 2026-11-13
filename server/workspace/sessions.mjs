/*
 * Signed-in sessions. The las_session cookie carries a signed token
 * (base64url(username).expires.hmac), so any server process, including one Azure has just
 * restarted, can check it without remembering it: LAS keeps no database (human, 2026-10-14).
 * The key is SESSION_SECRET; without it a random per-process key is used, and a restart signs
 * everyone out (the old behaviour). Signing out is remembered in this process only.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const SECRET = process.env.SESSION_SECRET || randomBytes(32).toString("hex");
if (!process.env.SESSION_SECRET) console.error("SESSION_SECRET is not set: a server restart signs everyone out.");
const revoked = new Map(); // token -> expires

const sign = (body) => createHmac("sha256", SECRET).update(body).digest("base64url");

/* A new session token for `username`, valid until `expires` (ms). */
export function createSession(username, expires) {
  const body = `${Buffer.from(username).toString("base64url")}.${Math.floor(expires)}`;
  return `${body}.${sign(body)}`;
}

/* The username behind a valid, unexpired, not signed-out token, or undefined. */
export function findSessionUsername(token, now = Date.now()) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return undefined;
  const [user, expires, mac] = parts;
  const want = Buffer.from(sign(`${user}.${expires}`));
  const got = Buffer.from(mac);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return undefined;
  if (!(Number(expires) > now) || revoked.has(token)) return undefined;
  return Buffer.from(user, "base64url").toString();
}

export function deleteSession(token) {
  const expires = Number(String(token).split(".")[1]) || Date.now();
  revoked.set(token, expires);
  for (const [t, e] of revoked) if (e <= Date.now()) revoked.delete(t);
}
