/*
 * User and role administration (docs/ROLE-BASED-USERS.md, step 3). Backend only reads and writes the SAP tables;
 * the screens get users without their salt and hash.
 *
 *   GET    /api/admin/catalog                 areas and activities a role may grant          roleDisplay
 *   GET    /api/admin/roles                   every role, its grants and child roles         roleDisplay
 *   PUT    /api/admin/roles/<ROLE_ID>         creates or changes a role                      roleMaintain
 *   GET    /api/admin/users                   every user with their role assignments         userDisplay
 *   POST   /api/admin/users                   a new user (and their roles)                   userMaintain
 *   PATCH  /api/admin/users/<user_id>         changes fields, password and roles             userMaintain
 *   DELETE /api/admin/users/<user_id>         deactivates (never deletes: history keeps the name)  userMaintain
 *
 * Self-protection (user 2026-12-09): an admin may not change their own roles or deactivate themselves, and the
 * system user is not edited here. Changes take effect at the user's next sign-in, as SAP's user buffer.
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { DomainError, can, roleLabel } from "../services/index.mjs";
import { ACTIVITIES, AREAS } from "../services/authorizations.mjs";
import { createUser, findUser, listUsers, publicUser, updateUser } from "../integrations/sap/las-users.mjs";
import { notifyRoleChange, rolesChanged } from "../integrations/role-notice.mjs";
import { allAssignments, listRoles, saveRole, setUserRoles } from "../integrations/sap/las-roles.mjs";

export const ADMIN_PREFIX = "/api/admin/";
const LOCKED_USERS = new Set(["system"]);

function require(user, key, words) {
  if (!can(user, key)) throw new DomainError(`You are signed in as ${roleLabel(user)}: ${words}`, 403);
}

/* One handler for every /api/admin/ path: the path names the object, the method the action. */
/* The SAP description of each role, for the e-mail. A failed read leaves the role id as its name. */
async function roleNamesOf(d) {
  try {
    const roles = await d.listRoles();
    return Object.fromEntries(roles.map((r) => [r.roleId, r.description || ""]));
  } catch {
    return {};
  }
}

export async function adminApi({ req, res, url, user }, deps = {}) {
  const parts = url.pathname.slice(ADMIN_PREFIX.length).split("/").filter(Boolean).map(decodeURIComponent);
  const [what, id] = parts;
  const m = req.method;
  const d = { listUsers, createUser, updateUser, findUser, listRoles, saveRole, setUserRoles, allAssignments, notifyRoleChange, ...deps };

  if (what === "catalog" && m === "GET") {
    require(user, "roleDisplay", "only an administrator sees the authorization catalog.");
    return sendJson(res, 200, { areas: AREAS, activities: ACTIVITIES });
  }
  if (what === "roles" && !id && m === "GET") {
    require(user, "roleDisplay", "only an administrator sees the roles.");
    return sendJson(res, 200, { roles: await d.listRoles() });
  }
  if (what === "roles" && id && m === "PUT") {
    require(user, "roleMaintain", "only an administrator changes roles.");
    const b = (await readJsonBody(req)) || {};
    return sendJson(res, 200, { role: await d.saveRole({ ...b, roleId: id }, user.username) });
  }
  if (what === "users" && !id && m === "GET") {
    require(user, "userDisplay", "only an administrator sees the LAS users.");
    const [users, assignments] = [await d.listUsers(), await d.allAssignments()];
    return sendJson(res, 200, { users: users.map((u) => ({ ...u, roles: assignments.get(u.userId) || [] })) });
  }
  if (what === "users" && !id && m === "POST") {
    require(user, "userMaintain", "only an administrator creates LAS users.");
    const b = (await readJsonBody(req)) || {};
    const created = await d.createUser(b, user.username);
    const roles = Array.isArray(b.roles) ? await d.setUserRoles(created.userId, b.roles, user.username) : [];
    const notified = roles.length ? await d.notifyRoleChange({ email: created.email, name: created.name, userId: created.userId, after: roles, names: await roleNamesOf(d), created: true }) : "no-change";
    return sendJson(res, 201, { user: { ...created, roles }, notified });
  }
  if (what === "users" && id && (m === "PATCH" || m === "DELETE")) {
    require(user, "userMaintain", "only an administrator changes LAS users.");
    const target = id.toLowerCase();
    if (LOCKED_USERS.has(target)) throw new DomainError(`${target} is the backend's own user and is not changed here.`, 400);
    const b = m === "DELETE" ? { active: false } : (await readJsonBody(req)) || {};
    const self = target === user.username.toLowerCase();
    if (self && b.active === false) throw new DomainError("You cannot deactivate yourself. Ask another administrator.", 400);
    if (self && b.roles !== undefined) throw new DomainError("You cannot change your own roles. Ask another administrator.", 400);
    const { roles, ...fields } = b;
    const changed = Object.keys(fields).length ? await d.updateUser(target, fields, user.username) : { userId: target };
    const before = Array.isArray(roles) ? ((await d.allAssignments()).get(target) || []) : [];
    const held = Array.isArray(roles) ? await d.setUserRoles(target, roles, user.username) : undefined;
    let notified = "no-change";
    if (held && rolesChanged(before, held)) {
      // The mail goes to the address SAP holds for the user. A failure is reported, not raised: the roles are saved.
      const row = await d.findUser(target).catch(() => null);
      const who = row ? publicUser(row) : {};
      notified = await d.notifyRoleChange({ email: who.email, name: who.name, userId: target, after: held, names: await roleNamesOf(d) });
    }
    return sendJson(res, 200, { user: { ...changed, ...(held && { roles: held }) }, notified });
  }
  throw new DomainError("No such administration request.", 404);
}
