/*
 * Seeds the LAS roles and the seed users' role assignments into SAP (service "lasRole"; docs/ROLE-BASED-USERS.md).
 * The roles are built from today's server/services/permissions.mjs, so every seed user keeps exactly the access they
 * had with one role each:
 *
 *   MAKER, CHECKER, ADMIN, AUDIT   the grants of that old role (services/authorizations.mjs legacyGrants)
 *   SYSTEM                         no grants: the background jobs' user, which cannot sign in
 *   SUPERUSER                      *:* (SAP_ALL's equivalent)
 *
 *   node --env-file-if-exists=.env scripts/seed-roles.mjs            dry run: what would be written
 *   node --env-file-if-exists=.env scripts/seed-roles.mjs --write    writes the missing roles, grants and assignments
 *
 * Idempotent: saveRole and setUserRoles write only the differences. A user who already has assignments is left
 * alone. Writes are paced (las-roles.mjs WRITE_GAP_MS): at most 5-10 live requests in any 5 s.
 */
import { legacyGrants, SUPERUSER_GRANT } from "../server/services/authorizations.mjs";
import { listRoles, saveRole, setUserRoles, userRoles } from "../server/integrations/sap/las-roles.mjs";

export const SEED_ROLES = [
  { roleId: "MAKER", description: "Maker: raises and edits requests", grants: legacyGrants("maker") },
  { roleId: "CHECKER", description: "Checker: decides requests", grants: legacyGrants("checker") },
  { roleId: "ADMIN", description: "Administrator: maker and checker steps, users and roles", grants: legacyGrants("admin") },
  { roleId: "AUDIT", description: "Audit: read-only with export", grants: legacyGrants("audit") },
  { roleId: "SYSTEM", description: "Backend jobs (cannot sign in)", grants: [] },
  { roleId: "SUPERUSER", description: "Superuser: every authorization", grants: [SUPERUSER_GRANT] },
];

const FROM = "2026-12-09", TO = "9999-12-31";
export const SEED_ASSIGNMENTS = {
  "ananya.ops": ["MAKER"],
  "vikram.fin": ["CHECKER"],
  "rohan.it": ["ADMIN", "SUPERUSER"],
  "priya.audits": ["AUDIT"],
  system: ["SYSTEM"],
};

const write = process.argv.includes("--write");
const BY = "seed-roles";
let failed = 0;

const existing = new Map((await listRoles()).map((r) => [r.roleId, r]));
for (const r of SEED_ROLES) {
  const have = existing.get(r.roleId);
  const missing = r.grants.filter((g) => !have?.grants.includes(g));
  if (have && !missing.length) {
    console.log(`kept:    ${r.roleId} (${have.grants.length} grants)`);
    continue;
  }
  if (!write) {
    console.log(`would ${have ? "add" : "create"}: ${r.roleId} with ${missing.length} grants`);
    continue;
  }
  try {
    // Grants an admin added since are kept: the seed only adds.
    await saveRole({ ...r, composite: false, grants: [...new Set([...(have?.grants || []), ...r.grants])] }, BY);
    console.log(`saved:   ${r.roleId} (${r.grants.length} grants)`);
  } catch (e) {
    failed++;
    console.log(`FAILED:  ${r.roleId}: ${e.message}`);
  }
}

for (const [userId, roleIds] of Object.entries(SEED_ASSIGNMENTS)) {
  try {
    const held = await userRoles(userId);
    if (held.length) {
      console.log(`kept:    ${userId} holds ${held.map((a) => a.roleId).join(", ")}`);
      continue;
    }
    if (!write) {
      console.log(`would assign: ${userId} → ${roleIds.join(", ")}`);
      continue;
    }
    await setUserRoles(userId, roleIds.map((roleId) => ({ roleId, validFrom: FROM, validTo: TO })), BY);
    console.log(`assigned: ${userId} → ${roleIds.join(", ")}`);
  } catch (e) {
    failed++;
    console.log(`FAILED:  ${userId}: ${e.message}`);
  }
}
console.log(`${write ? "Done" : "Dry run"}: ${failed} failed.`);
process.exit(failed ? 1 : 0);
