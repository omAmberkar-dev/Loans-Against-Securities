/*
 * LAS roles in SAP (service ZFS_SD_LASROLE, "lasRole" in config/sap-services.json; docs/ROLE-BASED-USERS.md):
 *
 *   LasRole       ZFS_LAS_ROLE      role_id, description, composite, active
 *   LasRoleAuth   ZFS_LAS_RL_AUTH   role_id, area, activity            (a single role's grants)
 *   LasRoleComp   ZFS_LAS_RL_COMP   role_id, child_role_id             (a composite role's roles)
 *   LasUserRole   ZFS_LAS_USR_ROLE  user_id, role_id, valid_from, valid_to
 *
 *   accessOf(userId, today)              { roles, grants } at sign-in (services/authorizations.mjs resolveAccess)
 *   listRoles()                          every role with its grants and child roles
 *   saveRole(input, by)                  creates or changes a role, its grants and children
 *   userRoles(userId) / setUserRoles()   a user's assignments
 *
 * Writes go one at a time, WRITE_GAP_MS apart: at most 5-10 live requests in any 5 s (human, 2026-12-09).
 */
import { DomainError } from "../../services/index.mjs";
import { currentGrant, resolveAccess, validGrant, wouldCycle } from "../../services/authorizations.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { sapService } from "./customer.mjs";
import { readAll } from "./security-class.mjs";

export const ROLE_ID = /^[A-Z0-9_]{2,30}$/;
export const WRITE_GAP_MS = 600;
const text = (v) => String(v ?? "").trim();
const quote = (v) => text(v).replace(/'/g, "''");
const ok = (res) => res.status >= 200 && res.status < 300;
const service = (deps) => deps.service || sapService("lasRole");
const request = (deps) => deps.request || sapRequest;
const reader = (deps) => deps.readAll || readAll;
const pause = (deps) => (deps.pause || ((ms) => new Promise((r) => setTimeout(r, ms))))(WRITE_GAP_MS);
const isoDate = (v) => text(v).slice(0, 10);

function refused(what, res) {
  const why = odataErrorMessage(res.body, `HTTP ${res.status}.`);
  if (res.status === 502) return new DomainError(`SAP could not be reached, so ${what}: ${why}`, 503);
  return new DomainError(`SAP refused ${what}: ${why}`, res.status === 404 ? 404 : 502);
}

/* Every role, grant and composite link, as maps resolveAccess takes. Three reads. */
export async function readRoleTables(deps = {}) {
  const read = reader(deps);
  const s = service(deps);
  const roleRows = await read(s, "LasRole", "", "LAS roles");
  const authRows = await read(s, "LasRoleAuth", "", "LAS role authorizations");
  const compRows = await read(s, "LasRoleComp", "", "LAS composite roles");
  const roles = new Map(roleRows.map((r) => [text(r.role_id), { description: text(r.description), composite: r.composite === true, active: r.active !== false }]));
  const auths = new Map();
  for (const r of authRows) {
    const id = text(r.role_id);
    const g = currentGrant(`${text(r.area)}:${text(r.activity)}`);
    if (g) auths.set(id, [...new Set([...(auths.get(id) || []), g])]);
  }
  const children = new Map();
  for (const r of compRows) {
    const id = text(r.role_id);
    children.set(id, [...(children.get(id) || []), text(r.child_role_id)]);
  }
  return { roles, auths, children };
}

const assignmentOf = (r) => ({ roleId: text(r.role_id), validFrom: isoDate(r.valid_from), validTo: isoDate(r.valid_to) });

export async function userRoles(userId, deps = {}) {
  const id = text(userId).toLowerCase();
  const rows = await reader(deps)(service(deps), "LasUserRole", `$filter=user_id eq '${quote(id)}'`, `roles of ${id}`);
  return rows.map(assignmentOf).sort((a, b) => a.roleId.localeCompare(b.roleId));
}

/* Every user's assignments, one read: Map user_id → [{ roleId, validFrom, validTo }]. */
export async function allAssignments(deps = {}) {
  const rows = await reader(deps)(service(deps), "LasUserRole", "", "LAS role assignments");
  const out = new Map();
  for (const r of rows) {
    const id = text(r.user_id);
    out.set(id, [...(out.get(id) || []), assignmentOf(r)].sort((a, b) => a.roleId.localeCompare(b.roleId)));
  }
  return out;
}

/* The roles and grants `userId` holds on `today` (YYYY-MM-DD). */
export async function accessOf(userId, today, deps = {}) {
  const assignments = (await userRoles(userId, deps)).map((a) => ({ role_id: a.roleId, valid_from: a.validFrom, valid_to: a.validTo }));
  if (!assignments.length) return { roles: [], grants: [] };
  return resolveAccess({ assignments, ...(await readRoleTables(deps)), today });
}

export async function listRoles(deps = {}) {
  const { roles, auths, children } = await readRoleTables(deps);
  return [...roles.entries()]
    .map(([roleId, r]) => ({ roleId, ...r, grants: (auths.get(roleId) || []).sort(), children: (children.get(roleId) || []).sort() }))
    .sort((a, b) => a.roleId.localeCompare(b.roleId));
}

async function write(deps, method, path, body, what) {
  await pause(deps);
  const res = await request(deps)(service(deps), method, path, "", body, method === "POST" ? undefined : { "If-Match": "*" });
  if (!ok(res)) throw refused(what, res);
  return res;
}

/* Creates or changes a role: its header, then the grants (single role) or child roles (composite) it gains or loses. */
export async function saveRole(input, by, deps = {}) {
  const roleId = text(input.roleId).toUpperCase();
  if (!ROLE_ID.test(roleId)) throw new DomainError("Role id: 2 to 30 capital letters, digits or underscores.", 400);
  const composite = input.composite === true;
  const description = text(input.description).slice(0, 80);
  if (!description) throw new DomainError("A role needs a description.", 400);
  const who = text(by).slice(0, 40);
  const { roles, auths, children } = await readRoleTables(deps);
  const exists = roles.has(roleId);
  if (exists && roles.get(roleId).composite !== composite) throw new DomainError(`${roleId} is a ${roles.get(roleId).composite ? "composite" : "single"} role; that cannot change.`, 400);

  const wantGrants = composite ? [] : [...new Set((input.grants || []).map(text))];
  for (const g of wantGrants) {
    const [area, activity] = g.split(":");
    if (!validGrant(area, activity)) throw new DomainError(`${g} is not an authorization LAS knows.`, 400);
  }
  const wantChildren = composite ? [...new Set((input.children || []).map((c) => text(c).toUpperCase()))] : [];
  for (const c of wantChildren) if (!roles.has(c)) throw new DomainError(`There is no role ${c}.`, 400);
  if (wouldCycle(roleId, wantChildren, children)) throw new DomainError(`${roleId} would end up containing itself.`, 400);

  const header = { description, active: input.active !== false, changed_by: who };
  if (exists) await write(deps, "PATCH", `LasRole('${quote(roleId)}')`, header, `the change to role ${roleId}`);
  else await write(deps, "POST", "LasRole", { role_id: roleId, composite, ...header, created_by: who }, `the new role ${roleId}`);

  const haveGrants = new Set(auths.get(roleId) || []);
  for (const g of wantGrants.filter((g) => !haveGrants.has(g))) {
    const [area, activity] = g.split(":");
    await write(deps, "POST", "LasRoleAuth", { role_id: roleId, area, activity, created_by: who, changed_by: who }, `the grant ${g} in ${roleId}`);
  }
  for (const g of [...haveGrants].filter((g) => !wantGrants.includes(g))) {
    const [area, activity] = g.split(":");
    await write(deps, "DELETE", `LasRoleAuth(role_id='${quote(roleId)}',area='${quote(area)}',activity='${quote(activity)}')`, undefined, `the removal of ${g} from ${roleId}`);
  }
  const haveChildren = new Set(children.get(roleId) || []);
  for (const c of wantChildren.filter((c) => !haveChildren.has(c)))
    await write(deps, "POST", "LasRoleComp", { role_id: roleId, child_role_id: c, created_by: who, changed_by: who }, `${c} in ${roleId}`);
  for (const c of [...haveChildren].filter((c) => !wantChildren.includes(c)))
    await write(deps, "DELETE", `LasRoleComp(role_id='${quote(roleId)}',child_role_id='${quote(c)}')`, undefined, `the removal of ${c} from ${roleId}`);
  return { roleId, description, composite, active: header.active, grants: wantGrants.sort(), children: wantChildren.sort() };
}

/* Replaces a user's assignments with `wanted` ([{ roleId, validFrom, validTo }]): adds, changes dates, removes. */
export async function setUserRoles(userId, wanted, by, deps = {}) {
  const id = text(userId).toLowerCase();
  const who = text(by).slice(0, 40);
  const { roles } = await readRoleTables(deps);
  const want = new Map();
  for (const a of wanted || []) {
    const roleId = text(a.roleId).toUpperCase();
    const validFrom = isoDate(a.validFrom), validTo = isoDate(a.validTo || "9999-12-31");
    if (!roles.has(roleId)) throw new DomainError(`There is no role ${roleId}.`, 400);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(validFrom) || !/^\d{4}-\d{2}-\d{2}$/.test(validTo)) throw new DomainError(`${roleId}: give valid from and valid to as dates.`, 400);
    if (validTo < validFrom) throw new DomainError(`${roleId}: valid to must be on or after valid from.`, 400);
    want.set(roleId, { roleId, validFrom, validTo });
  }
  const have = new Map((await userRoles(id, deps)).map((a) => [a.roleId, a]));
  const key = (roleId) => `LasUserRole(user_id='${quote(id)}',role_id='${quote(roleId)}')`;
  for (const a of want.values()) {
    const h = have.get(a.roleId);
    if (!h) await write(deps, "POST", "LasUserRole", { user_id: id, role_id: a.roleId, valid_from: a.validFrom, valid_to: a.validTo, created_by: who, changed_by: who }, `${a.roleId} for ${id}`);
    else if (h.validFrom !== a.validFrom || h.validTo !== a.validTo)
      await write(deps, "PATCH", key(a.roleId), { valid_from: a.validFrom, valid_to: a.validTo, changed_by: who }, `the dates of ${a.roleId} for ${id}`);
  }
  for (const roleId of have.keys()) if (!want.has(roleId)) await write(deps, "DELETE", key(roleId), undefined, `the removal of ${roleId} from ${id}`);
  return [...want.values()].sort((a, b) => a.roleId.localeCompare(b.roleId));
}
