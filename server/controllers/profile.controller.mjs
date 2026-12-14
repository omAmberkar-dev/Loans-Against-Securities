/*
 * The signed-in user's own profile, and the forgot-password flow (human, 2026-12-11).
 *
 *   GET  /api/me/profile      the user's details and roles from SAP                           any signed-in user
 *   POST /api/me/password     { currentPassword, newPassword }                                  any signed-in user
 *   POST /api/password/forgot { username }  a code goes to the email SAP holds for the user   public
 *   POST /api/password/reset  { verificationId, code, newPassword }  sets the new password   public
 *
 * Passwords live only as a salted hash in SAP's users table (las-users.mjs). A reset never unblocks or enables a user.
 * Which user a code was sent for is kept in memory only until the code expires, as the codes themselves are.
 */
import { randomUUID } from "node:crypto";
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { throttleLogin } from "../middleware/login-throttle.mjs";
import { DomainError } from "../services/index.mjs";
import { passwordMatches } from "../services/passwords.mjs";
import { findUser, publicUser, updateUser } from "../integrations/sap/las-users.mjs";
import { allAssignments, listRoles } from "../integrations/sap/las-roles.mjs";
import { sendEmailCode, verifyEmailCode } from "../integrations/email-otp.mjs";
import { isBlocked } from "../integrations/sap/login-lock.mjs";
import { usersFromSap } from "./auth.controller.mjs";

export const MIN_PASSWORD = 8;
const RESET_VALID_MS = 15 * 60 * 1000;
const pending = new Map(); // verification id → { username, at }

/* The rules for a new password chosen by the user. */
export function checkNewPassword(password, username = "", current = "") {
  if (typeof password !== "string" || !password) throw new DomainError("Enter a new password.", 400, { field: "newPassword" });
  if (password.length < MIN_PASSWORD) throw new DomainError(`The new password needs at least ${MIN_PASSWORD} characters.`, 400, { field: "newPassword" });
  if (password.length > 200) throw new DomainError("The new password has at most 200 characters.", 400, { field: "newPassword" });
  if (username && password.toLowerCase() === String(username).toLowerCase()) throw new DomainError("The new password cannot be your user id.", 400, { field: "newPassword" });
  if (current && password === current) throw new DomainError("The new password must be different from the current one.", 400, { field: "newPassword" });
}

const needSap = () => {
  if (!usersFromSap()) throw new DomainError("Profiles and passwords are kept in SAP; this server is running with demo users.", 400);
};

/* GET /api/me/profile */
export async function myProfile({ res, user }, deps = {}) {
  needSap();
  const row = await (deps.findUser || findUser)(user.username);
  if (!row) throw new DomainError("Your user was not found in SAP.", 404);
  const [assignments, roles] = await Promise.all([(deps.allAssignments || allAssignments)(), (deps.listRoles || listRoles)().catch(() => [])]);
  const names = Object.fromEntries(roles.map((r) => [r.roleId, r.description || ""]));
  const held = (assignments.get(user.username) || []).map((a) => ({ ...a, description: names[a.roleId] || "" }));
  return sendJson(res, 200, { profile: { ...publicUser(row), roles: held } });
}

/* POST /api/me/password/check { currentPassword }: is it the user's current password? Read only, nothing is changed. */
export async function checkMyPassword({ req, res, user }, deps = {}) {
  needSap();
  const b = (await readJsonBody(req)) || {};
  const row = await (deps.findUser || findUser)(user.username);
  if (!row) throw new DomainError("Your user was not found in SAP.", 404);
  if (!passwordMatches(String(b.currentPassword ?? ""), row.salt, row.hash)) throw new DomainError("Your current password is not correct.", 400, { field: "currentPassword" });
  return sendJson(res, 200, { ok: true });
}

/* POST /api/me/password */
export async function changeMyPassword({ req, res, user }, deps = {}) {
  needSap();
  const b = (await readJsonBody(req)) || {};
  const row = await (deps.findUser || findUser)(user.username);
  if (!row) throw new DomainError("Your user was not found in SAP.", 404);
  if (!passwordMatches(String(b.currentPassword ?? ""), row.salt, row.hash)) throw new DomainError("Your current password is not correct.", 400, { field: "currentPassword" });
  checkNewPassword(b.newPassword, user.username, b.currentPassword);
  await (deps.updateUser || updateUser)(user.username, { password: b.newPassword }, user.username);
  return sendJson(res, 200, { ok: true });
}

const SENT = "If this user exists and can sign in, a code has been sent to the email address kept for it.";

/* POST /api/password/forgot: the answer is the same for an unknown or a disabled user, so it names nobody. */
export async function passwordForgot({ req, res }, deps = {}) {
  needSap();
  throttleLogin(req.socket.remoteAddress);
  const b = (await readJsonBody(req)) || {};
  const username = String(b.username ?? "").trim().toLowerCase();
  if (!username) throw new DomainError("Enter your user id.", 400, { field: "username" });
  const row = await (deps.findUser || findUser)(username).catch(() => null);
  const t = Date.now();
  for (const [id, r] of pending) if (t - r.at > RESET_VALID_MS) pending.delete(id);
  if (!row || row.active === false || isBlocked(row) || !String(row.email_id || "").trim()) return sendJson(res, 200, { verificationId: randomUUID(), message: SENT });
  const sent = await (deps.sendEmailCode || sendEmailCode)(String(row.email_id).trim());
  if (!sent.body?.success) return sendJson(res, sent.status, { error: sent.body?.message || "The code could not be sent.", retryAfter: sent.body?.retry_after });
  pending.set(sent.body.verification_id, { username, at: t });
  return sendJson(res, 200, { verificationId: sent.body.verification_id, message: SENT });
}

/* POST /api/password/reset */
export async function passwordReset({ req, res }, deps = {}) {
  needSap();
  throttleLogin(req.socket.remoteAddress);
  const b = (await readJsonBody(req)) || {};
  const id = String(b.verificationId ?? "").trim();
  const entry = pending.get(id);
  if (!entry || Date.now() - entry.at > RESET_VALID_MS) throw new DomainError("This reset has expired or the code is wrong. Start again.", 400, { field: "code" });
  checkNewPassword(b.newPassword, entry.username);
  const checked = (deps.verifyEmailCode || verifyEmailCode)(id, b.code);
  if (!checked.body?.success) throw new DomainError(checked.body?.message || "That code is not correct.", checked.status, { field: "code" });
  const row = await (deps.findUser || findUser)(entry.username);
  if (!row || row.active === false || isBlocked(row)) throw new DomainError("This user cannot sign in. If it is blocked, ask an administrator or superuser to unblock it.", 403);
  await (deps.updateUser || updateUser)(entry.username, { password: b.newPassword }, entry.username);
  pending.delete(id);
  return sendJson(res, 200, { ok: true });
}
