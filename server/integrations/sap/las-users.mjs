/*
 * LAS users in SAP (ZFS_LAS_WEB_USR through ZFS_SD_LASUSER, entity set LasUser; docs/abap/ZFS_LAS_WEB_USR-users.md).
 * Backend only: rows carry the salt and hash, which never leave the server. publicUser() is the shape any
 * response may carry.
 *
 *   findUser(userId)            the row, or null when SAP has no such user
 *   listUsers()                 every row, public fields only
 *   createUser(input, by)       a new user; the password is hashed here
 *   updateUser(userId, input, by)   changed fields (and a new password, if given), with the row's ETag
 *   deleteUser(userId)          removes the row
 */
import { DomainError } from "../../services/index.mjs";
import { hashPassword } from "../../services/passwords.mjs";
import { ROLES } from "../../services/auth.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { sapService } from "./customer.mjs";
import { readAll } from "./security-class.mjs";

const SET = "LasUser";
const SERVICE_MISSING = /service group|not published|no service found/i;
const text = (v) => String(v ?? "").trim();
const quote = (v) => text(v).replace(/'/g, "''");
const path = (userId) => `${SET}('${quote(userId)}')`;
const ok = (res) => res.status >= 200 && res.status < 300;
const service = (deps) => deps.service || sapService("lasUser");
const request = (deps) => deps.request || sapRequest;

export const USER_ID = /^[a-z0-9._-]{3,40}$/;

function refused(what, res) {
  const why = odataErrorMessage(res.body, `HTTP ${res.status}.`);
  if (res.status === 502) return new DomainError(`SAP could not be reached, so ${what}: ${why}`, 503);
  return new DomainError(`SAP refused ${what}: ${why}`, res.status === 404 ? 404 : 502);
}

/* What a screen may see of a user: everything but the salt and hash. */
export const publicUser = (r) => ({
  userId: text(r.user_id),
  name: text(r.uname),
  email: text(r.email_id),
  department: text(r.department),
  designation: text(r.designation),
  role: text(r.role),
  phone: text(r.phone_number),
  active: r.active === true,
  // The lockout (login-lock.mjs): present once SAP's users table has failed_count and blocked.
  lockFields: Object.prototype.hasOwnProperty.call(r, "blocked"),
  blocked: r.blocked === true,
  failedCount: Number(r.failed_count) || 0,
});

export async function findUser(userId, deps = {}) {
  const id = text(userId).toLowerCase();
  if (!USER_ID.test(id)) return null;
  const res = await request(deps)(service(deps), "GET", path(id), "");
  // 404 also comes back when the whole service is missing ("Service group ... not published");
  // only a 404 about the row itself means "no such user".
  if (res.status === 404 && !SERVICE_MISSING.test(odataErrorMessage(res.body, ""))) return null;
  if (!ok(res)) throw refused(`the sign-in check for ${id}`, res);
  return res.body;
}

export async function listUsers(deps = {}) {
  const rows = await (deps.readAll || readAll)(service(deps), SET, "", "LAS users");
  return rows.map(publicUser).sort((a, b) => a.userId.localeCompare(b.userId));
}

/* The fields of a user, checked and cut to SAP's lengths. `partial` allows missing fields (an update). */
function fields(input, partial) {
  const out = {};
  const put = (key, value, max, label, required) => {
    if (value === undefined && partial) return;
    const v = text(value);
    if (required && !v) throw new DomainError(`${label} is required.`, 400);
    if (v.length > max) throw new DomainError(`${label} has at most ${max} characters.`, 400);
    out[key] = v;
  };
  put("uname", input.name, 80, "Full name", true);
  put("email_id", input.email, 241, "Email", false);
  if (out.email_id && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(out.email_id)) throw new DomainError("Enter a valid email address.", 400);
  put("department", input.department, 40, "Department", false);
  put("designation", input.designation, 40, "Designation", false);
  put("phone_number", input.phone, 15, "Phone number", false);
  if (out.phone_number && !/^\+?\d{10,15}$/.test(out.phone_number)) throw new DomainError("Enter a phone number of 10 to 15 digits.", 400);
  // The single role column is retired: roles are assignments in ZFS_LAS_USR_ROLE (las-roles.mjs). Kept only when given.
  if (input.role !== undefined) {
    if (!ROLES.includes(input.role)) throw new DomainError(`Role must be one of: ${ROLES.join(", ")}.`, 400);
    out.role = input.role;
  }
  if (input.active !== undefined) out.active = input.active !== false;
  if (input.blocked !== undefined) out.blocked = input.blocked === true;
  if (input.failedCount !== undefined) {
    const n = Number(input.failedCount);
    if (!Number.isInteger(n) || n < 0 || n > 255) throw new DomainError("The failed sign-in count is a whole number from 0 to 255.", 400);
    out.failed_count = n;
  }
  if (input.password !== undefined && input.password !== "") Object.assign(out, hashPassword(String(input.password)));
  return out;
}

export async function createUser(input, by, deps = {}) {
  const id = text(input.userId).toLowerCase();
  if (!USER_ID.test(id)) throw new DomainError("User id: 3 to 40 lower case letters, digits, dot, dash or underscore.", 400);
  if (!input.password) throw new DomainError("A password is required for a new user.", 400);
  const body = { user_id: id, ...fields(input, false), active: input.active !== false, created_by: text(by).slice(0, 40), changed_by: text(by).slice(0, 40) };
  const res = await request(deps)(service(deps), "POST", SET, "", body);
  if (res.status === 409 || /already exists|duplicate/i.test(odataErrorMessage(res.body, "")))
    throw new DomainError(`There is already a LAS user ${id}.`, 409);
  if (!ok(res)) throw refused(`the new user ${id}`, res);
  return publicUser(res.body && typeof res.body === "object" ? res.body : body);
}

export async function updateUser(userId, input, by, deps = {}) {
  const id = text(userId).toLowerCase();
  const held = await request(deps)(service(deps), "GET", path(id), "");
  if (held.status === 404) throw new DomainError(`There is no LAS user ${id}.`, 404);
  if (!ok(held)) throw refused(`the user ${id}`, held);
  const body = { ...fields(input, true), changed_by: text(by).slice(0, 40) };
  const res = await request(deps)(service(deps), "PATCH", path(id), "", body, { "If-Match": held.body?.["@odata.etag"] || "*" });
  if (res.status === 412) throw new DomainError(`Someone else changed ${id} just now. Open it again and repeat your change.`, 409);
  if (!ok(res)) throw refused(`the change to ${id}`, res);
  return publicUser({ ...held.body, ...body });
}

export async function deleteUser(userId, deps = {}) {
  const id = text(userId).toLowerCase();
  const res = await request(deps)(service(deps), "DELETE", path(id), "", undefined, { "If-Match": "*" });
  if (res.status === 404) throw new DomainError(`There is no LAS user ${id}.`, 404);
  if (!ok(res)) throw refused(`the removal of ${id}`, res);
}
