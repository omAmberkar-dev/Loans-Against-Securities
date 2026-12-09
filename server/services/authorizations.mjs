/*
 * LAS authorizations, modelled on SAP roles (docs/ROLE-BASED-USERS.md, user 2026-12-09).
 *
 *   SAP authorization object  → area      (customer, drawdown, userAdmin, …)
 *   SAP ACTVT                 → activity  (display, create, approve, …)
 *   PFCG single role          → a whitelist of "area:activity" grants (SAP table ZFS_LAS_RL_AUTH)
 *   PFCG composite role       → a role containing roles (ZFS_LAS_RL_COMP)
 *   AGR_USERS                 → user ↔ role with valid from / to (ZFS_LAS_USR_ROLE)
 *   SAP_ALL                   → the grant "*:*" (role SUPERUSER)
 *
 * Whitelisting: a user may do what one of their currently valid roles grants, nothing else. The grants are
 * resolved once at sign-in and carried in the signed session token, as SAP fills the user buffer at logon:
 * a changed role takes effect at the user's next sign-in.
 *
 * The catalog and checks (AREAS, ACTIVITIES, COMMANDS, can) live in src/utils/authorizations.js, shared with the
 * screens; admins only compose roles from them. Here: what only the server needs.
 */
import { permissions } from "./permissions.mjs";
import { ACTIVITIES, AREAS, COMMANDS, can as canWithGrants, grantKey } from "../../src/utils/authorizations.js";
export { ACTIVITIES, AREAS, COMMANDS, SUPERUSER_GRANT, grantKey, holds, isSuperuser, roleLabel } from "../../src/utils/authorizations.js";

/* Whether `user` may run command `key`. A user object without grants (the jobs' and tests' { username, role }, a
   pre-roles caller) has its old single role's grants. */
export const can = (user, key) => canWithGrants(Array.isArray(user?.grants) ? user : { ...user, grants: legacyGrants(user?.role) }, key);

/* A grant an admin may put in a role: an area and activity from the catalog, or the superuser wildcard. */
export const validGrant = (area, activity) =>
  (area === "*" && activity === "*") || (Object.hasOwn(AREAS, area) && Object.hasOwn(ACTIVITIES, activity));

/* The grants of a seeded role, from permissions.mjs: every command whose list names `role`, plus sign-in and display
   on every business area for a person. "system" (background jobs) gets none: the jobs call SAP directly and never pass
   a command check, and without session:login the system user cannot sign in. Also the grants of a demo user
   (LAS_USERS=demo, tests), whose username is their role. */
export function legacyGrants(role) {
  const out = new Set();
  if (role === "system" || role === "customer") return [];
  out.add(grantKey("session", "login"));
  for (const area of Object.keys(AREAS)) if (!["userAdmin", "roleAdmin", "audit", "session"].includes(area)) out.add(grantKey(area, "display"));
  for (const [key, [area, activity]] of Object.entries(COMMANDS)) if ((permissions[key] || []).includes(role)) out.add(grantKey(area, activity));
  if (role === "audit") out.add(grantKey("audit", "export"));
  return [...out];
}

/*
 * The grants of a user from their role rows, as SAP expands composite roles at logon.
 *   assignments: [{ role_id, valid_from: "YYYY-MM-DD", valid_to: "YYYY-MM-DD" }]  (the user's rows)
 *   roles:       Map role_id → { active, composite }
 *   children:    Map role_id → [child role_id]   (composite contents)
 *   auths:       Map role_id → ["area:activity"]
 * Returns { roles: [role ids held today], grants: [sorted "area:activity"] }.
 */
export function resolveAccess({ assignments, roles, children, auths, today }) {
  const held = assignments
    .filter((a) => a.valid_from <= today && today <= a.valid_to && roles.get(a.role_id)?.active !== false)
    .map((a) => a.role_id);
  const grants = new Set();
  const seen = new Set();
  // Walk the held roles and every role inside a composite. `seen` stops a cycle (SENIOR → NESTED → SENIOR) and a role
  // reached twice; an inactive role, held or contained, gives nothing.
  const stack = [...held];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    if (roles.get(id)?.active === false) continue;
    for (const g of auths.get(id) || []) grants.add(g);
    stack.push(...(children.get(id) || []));
  }
  return { roles: [...new Set(held)].sort(), grants: [...grants].sort() };
}

/* The composite roles `start` would reach if it contained `newChildren`: refused when the walk comes back to
   `start` (a role may not contain itself, directly or through other roles). */
export function wouldCycle(start, newChildren, children) {
  const stack = [...newChildren];
  const seen = new Set();
  while (stack.length) {
    const r = stack.pop();
    if (r === start) return true;
    if (seen.has(r)) continue;
    seen.add(r);
    stack.push(...(children.get(r) || []));
  }
  return false;
}
