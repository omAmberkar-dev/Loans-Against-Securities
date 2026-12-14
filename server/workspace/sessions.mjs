/*
 * Signed-in sessions, behind the las_session cookie. LAS keeps no database (human, 2026-10-14).
 *
 * The token carries the username and its expiry, signed (HMAC-SHA256) with the server's secret,
 * so any LAS instance can check it, after a restart too (human, 2026-11-13: hosted on Azure
 * Functions, which restarts and scales the process, signing everyone out while sessions were
 * held in memory only):
 *
 *   v1.<base64url {"u":username,"e":expiry ms}>.<base64url signature>
 *
 * The secret: SESSION_SECRET, else one derived from LAS_DEMO_PASSWORD (the same on every instance
 * that shares the settings), else a random one for this process (sessions then end with it).
 * Sign-out forgets the token on this instance and clears the cookie; the browser no longer has it.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { legacyGrants } from "../services/authorizations.mjs";

const secretOf = (env = process.env) => {
  if (String(env.SESSION_SECRET || "").trim()) return String(env.SESSION_SECRET).trim();
  if (String(env.LAS_DEMO_PASSWORD || "").trim()) return createHmac("sha256", "las-session-v1").update(String(env.LAS_DEMO_PASSWORD)).digest("hex");
  return randomBytes(32).toString("hex");
};
let secret = secretOf();
/* For the tests: the secret as if the process started with `env`. */
export const resetSessionSecret = (env = process.env) => (secret = secretOf(env));

/* A session ends after this long without a request (human, 2026-12-14: sign out after 30 minutes of no action).
   Each request issues a fresh token that runs this long again (renewSession), capped at the 8-hour limit `a`. */
export const IDLE_MS = 30 * 60000;

const signed = new Set(["v1"]);
const b64 = (s) => Buffer.from(s).toString("base64url");
const sign = (body) => createHmac("sha256", secret).update(body).digest("base64url");
const signedOut = new Map(); // token → expiry, for tokens signed out on this instance

/* A new session's token for `username` acting as `role`, valid until `expires` (ms). The claims are
   {"u":username,"r":role,"n":full name,"d":designation,"rs":[role ids],"g":["area:activity"],"e":expiry}: the grants resolved at
   sign-in (services/authorizations.mjs), as SAP fills the user buffer at logon. A token from before roles were
   separate from usernames has no "r", and its role is its username; one without "g" has its old role's grants. */
export function issueSession(username, expires, role = username, name = "", access = {}, now = Date.now()) {
  // e: the idle limit (IDLE_MS from now, never past the absolute limit); a: the absolute limit (8 hours from sign-in).
  const claims = { u: username, r: role, ...(name && { n: name }), ...(access.designation && { d: access.designation }), ...(access.roles && { rs: access.roles }), ...(access.grants && { g: access.grants }), e: Math.min(now + IDLE_MS, expires), a: expires };
  const body = `v1.${b64(JSON.stringify(claims))}`;
  return `${body}.${sign(body)}`;
}

/* The same session with a fresh idle limit: the token a request's answer carries (app.mjs), so an active user stays in. */
export function renewSession(session, now = Date.now()) {
  return issueSession(session.username, session.absolute, session.role, session.name, { designation: session.designation, roles: session.roles, grants: session.grants }, now);
}

/* The username behind an unexpired, genuine token, or undefined. */
export const findSessionUsername = (token, now = Date.now()) => findSession(token, now)?.username;

/* The user behind an unexpired, genuine token, { username, role }, or undefined. */
export function findSession(token, now = Date.now()) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3 || !signed.has(parts[0])) return undefined;
  const body = `${parts[0]}.${parts[1]}`;
  const given = Buffer.from(parts[2]),
    expected = Buffer.from(sign(body));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
  if (signedOut.has(token)) return undefined;
  let claims;
  try {
    claims = JSON.parse(Buffer.from(parts[1], "base64url").toString());
  } catch {
    return undefined;
  }
  if (!claims || typeof claims.u !== "string" || !(Number(claims.e) > now)) return undefined;
  // Tokens from before the idle limit have no "a": their "e" was the absolute limit.
  const absolute = Number(claims.a) || Number(claims.e);
  if (!(absolute > now)) return undefined;
  const role = typeof claims.r === "string" && claims.r ? claims.r : claims.u;
  const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : undefined);
  return {
    username: claims.u,
    expires: Number(claims.e),
    absolute,
    role,
    name: typeof claims.n === "string" ? claims.n : "",
    designation: typeof claims.d === "string" ? claims.d : "",
    roles: list(claims.rs) || [role],
    grants: list(claims.g) || legacyGrants(role),
  };
}

/* Sign-out: this token no longer works here (kept until it would have expired anyway). */
export function deleteSession(token, now = Date.now()) {
  for (const [t, e] of signedOut) if (e <= now) signedOut.delete(t);
  const parts = String(token || "").split(".");
  let e = now + 24 * 3600000;
  try {
    e = Number(JSON.parse(Buffer.from(parts[1], "base64url").toString()).e) || e;
  } catch {
    // not a signed token: nothing to remember beyond a day
  }
  signedOut.set(token, e);
}
