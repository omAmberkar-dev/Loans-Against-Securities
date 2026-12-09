/*
 * Password hashing for LAS users (SAP table ZFS_LAS_WEB_USR, docs/abap/ZFS_LAS_WEB_USR-users.md):
 * scrypt with a random 16-byte salt per user, a 64-byte key, both kept as hex. Compared in constant time.
 */
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

const KEY_BYTES = 64;
const MAX_PASSWORD = 200;

export function hashPassword(password, salt = randomBytes(16).toString("hex")) {
  if (typeof password !== "string" || !password) throw new Error("A password is required.");
  if (password.length > MAX_PASSWORD) throw new Error(`A password has at most ${MAX_PASSWORD} characters.`);
  return { salt, hash: scryptSync(password, Buffer.from(salt, "hex"), KEY_BYTES).toString("hex") };
}

export function passwordMatches(password, salt, hash) {
  if (typeof password !== "string" || !password || password.length > MAX_PASSWORD) return false;
  if (!/^[0-9a-f]{32}$/i.test(String(salt || "")) || !/^[0-9a-f]{128}$/i.test(String(hash || ""))) return false;
  const given = scryptSync(password, Buffer.from(salt, "hex"), KEY_BYTES);
  return timingSafeEqual(given, Buffer.from(hash, "hex"));
}
