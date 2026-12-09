/*
 * LAS roles and the demo credentials. Every action is attributed to a role (docs/ROLE-BASED-USERS.md):
 * people sign in as maker, checker, checkerL2, admin or audit; "system" is the backend itself (jobs,
 * schedulers, automatic steps) and never signs in. Until the SAP users table lands, each sign-in role
 * is also a demo username, all sharing one password hashed once at startup with a per-process salt
 * and compared in constant time. Not part of the business-layer barrel (index.mjs): it holds a
 * server secret and is used only by the auth controller.
 */
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { demoPassword } from "../config.mjs";

export const ROLES = ["maker", "checker", "checkerL2", "admin", "audit", "system"];
/* The roles a person can sign in with: every role but the backend's own. */
export const LOGIN_ROLES = ROLES.filter((r) => r !== "system");

const salt = randomBytes(16);
const passwordHash = scryptSync(demoPassword, salt, 64);

export function credentialsValid(username, password) {
  return (
    LOGIN_ROLES.includes(username) &&
    typeof password === "string" &&
    password.length <= 200 &&
    timingSafeEqual(passwordHash, scryptSync(password, salt, 64))
  );
}

export const newSessionToken = () => randomBytes(32).toString("hex");
