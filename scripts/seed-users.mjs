/*
 * Seeds the LAS users into SAP (ZFS_LAS_WEB_USR, service "lasUser"; docs/ROLE-BASED-USERS.md). The user ids and names
 * were chosen by the business (2026-12-09). Each user's first password is their role name; change it after the first
 * sign-in. The "system" user stamps the backend's own steps and cannot sign in.
 *
 *   node --env-file-if-exists=.env scripts/seed-users.mjs            dry run: lists what would be written, writes nothing
 *   node --env-file-if-exists=.env scripts/seed-users.mjs --write    creates the users missing from SAP
 *
 * Idempotent: a user already in SAP is left as it is (its password is never reset here). Refuses a SAP host that is not
 * the DS4 development system unless --force is given, so role-name passwords never reach a production system.
 */
import { sapService } from "../server/integrations/sap/customer.mjs";
import { createUser, findUser } from "../server/integrations/sap/las-users.mjs";

const EMAIL = (tag) => `rakshit.s+${tag}@fourthsignal.com`;
const PHONE = "918452012557";

export const SEED_USERS = [
  { userId: "ananya.ops", name: "Ananya Banerjee", email: EMAIL("maker"), department: "Operations", designation: "Operations Consultant", role: "maker", phone: PHONE },
  { userId: "vikram.fin", name: "Vikram Gupta", email: EMAIL("checker"), department: "Finance", designation: "Finance & Accounts Manager", role: "checker", phone: PHONE },
  { userId: "rohan.it", name: "Rohan Mehta", email: EMAIL("admin"), department: "IT", designation: "IT Administrator", role: "admin", phone: PHONE },
  { userId: "priya.audits", name: "Priya Nair", email: EMAIL("audit"), department: "Internal Audit", designation: "Auditor", role: "audit", phone: PHONE },
  { userId: "system", name: "System", email: EMAIL("system"), department: "IT", designation: "Automated Process", role: "system", phone: PHONE },
];

const write = process.argv.includes("--write");
const force = process.argv.includes("--force");
const service = sapService("lasUser");
const host = new URL(service.base).hostname;
if (!/ds4/i.test(host) && !force) {
  console.error(`Refused: ${host} is not the DS4 development system. Seed passwords are role names; pass --force only for a test system.`);
  process.exit(1);
}

let created = 0, kept = 0, failed = 0;
// Keep SAP load to at most 5-10 requests in any 5 seconds: one user (up to 3 requests) per 2 seconds.
const pause = () => new Promise((r) => setTimeout(r, 2000));
for (const [i, u] of SEED_USERS.entries()) {
  if (i) await pause();
  try {
    if (await findUser(u.userId)) {
      kept++;
      console.log(`kept:    ${u.userId} (already in SAP)`);
      continue;
    }
    if (!write) {
      console.log(`would create: ${u.userId} ${u.name} (${u.role})`);
      continue;
    }
    await createUser({ ...u, password: u.role }, "seed-users");
    created++;
    console.log(`created: ${u.userId} ${u.name} (${u.role})`);
  } catch (e) {
    failed++;
    console.log(`FAILED:  ${u.userId}: ${e.message}`);
  }
}
console.log(`${write ? "" : "Dry run. "}${created} created, ${kept} already there, ${failed} failed.`);
process.exit(failed ? 1 : 0);
