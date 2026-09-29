/*
 * Demo credentials. Every role signs in with the same password, hashed once at startup
 * with a per-process salt and compared in constant time. Not part of the business-layer
 * barrel (index.mjs): it holds a server secret and is used only by the auth controller.
 */
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { demoPassword } from "../config.mjs";

export const ROLES = ["maker", "checker", "operations", "auditor", "admin"];

const salt = randomBytes(16);
const passwordHash = scryptSync(demoPassword, salt, 64);

export function credentialsValid(username, password) {
  return (
    ROLES.includes(username) &&
    typeof password === "string" &&
    password.length <= 200 &&
    timingSafeEqual(passwordHash, scryptSync(password, salt, 64))
  );
}

export const newSessionToken = () => randomBytes(32).toString("hex");
