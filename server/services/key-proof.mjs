/*
 * The proof that a PAN was verified (docs/KEY-INDIVIDUALS-PLAN.md, D4: LAS signs its own). When the verification
 * service answers "verified" for a PAN, the backend signs { check, value, status, time } with a secret only it holds
 * (KEY_PROOF_SECRET); the screen sends the proof back with the key individual's row, and the backend checks it before
 * the row is saved as verified. A proof is for one PAN and one check, so a changed PAN loses it, and it expires.
 * The proof is never stored and never shown back. Backend only: the secret never reaches a browser.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { DomainError } from "./errors.mjs";

export const PROOF_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const b64 = (s) => Buffer.from(s, "utf8").toString("base64url");
const unb64 = (s) => Buffer.from(String(s), "base64url").toString("utf8");

const secret = () => {
  const s = String(process.env.KEY_PROOF_SECRET ?? "").trim();
  if (s.length < 16) throw new DomainError("KEY_PROOF_SECRET is not set (at least 16 characters), so a verified PAN cannot be proved.", 503);
  return s;
};
const mac = (payload) => createHmac("sha256", secret()).update(payload).digest("hex");

/* The proof of a verified check: "<payload>.<signature>". `value` as the check normalised it (a PAN in capitals). */
export function signProof({ check, value, status = "verified" }, now = Date.now()) {
  const payload = b64(JSON.stringify({ c: String(check), v: String(value), s: String(status), t: new Date(now).toISOString() }));
  return `${payload}.${mac(payload)}`;
}

/* { ok, at } for a proof of `check` of `value` that the backend signed, verified, and not older than PROOF_MAX_AGE_MS;
   { ok: false, reason } otherwise. Never throws on a bad proof. */
export function readProof(proof, { check, value }, now = Date.now()) {
  const text = String(proof ?? "");
  const dot = text.indexOf(".");
  if (dot < 1) return { ok: false, reason: "no proof" };
  const payload = text.slice(0, dot);
  let expected;
  try {
    expected = Buffer.from(mac(payload), "hex");
  } catch (e) {
    return { ok: false, reason: e.message };
  }
  const given = Buffer.from(text.slice(dot + 1), "hex");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: "signature does not match" };
  let body;
  try {
    body = JSON.parse(unb64(payload));
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  if (body.c !== String(check) || body.v !== String(value) || body.s !== "verified") return { ok: false, reason: "not for this check and value" };
  const at = Date.parse(body.t);
  if (!Number.isFinite(at) || now - at > PROOF_MAX_AGE_MS || at - now > 5 * 60 * 1000) return { ok: false, reason: "expired" };
  return { ok: true, at: body.t };
}
