/*
 * One-off: copy the saved table layouts from data/table-layouts.json into SAP T076–T078 (ZFS_SD_LASPREF, service "lasPref";
 * integrations/sap/table-layouts.mjs), for the cutover to LAS_SAP_STORES=on (Rakshit's migration plan, #las 2026-12-02).
 *
 *   node --env-file-if-exists=.env scripts/migrate-table-layouts.mjs            dry run: lists what would be written, writes nothing
 *   node --env-file-if-exists=.env scripts/migrate-table-layouts.mjs --write    writes to SAP (needs the live-round OK)
 *
 * Run from the repository root. Each user's tables are saved whole (saveUserTable), the standard layout ("_standard") under
 * username "*". Idempotent: running it again rewrites the same rows in place. A user or table that fails is reported and the
 * others go on. The file is not changed or deleted here (step 4 of the plan, the owner's).
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { sapService } from "../server/integrations/sap/customer.mjs";
import { saveStandard, saveUserTable } from "../server/integrations/sap/table-layouts.mjs";
import { cleanLayouts } from "../server/controllers/table-layouts.controller.mjs";

const write = process.argv.includes("--write");
const file = process.env.TABLE_LAYOUTS_STORE || path.join("data", "table-layouts.json");
if (!existsSync(file)) {
  console.log(`No ${file}: nothing to copy.`);
  process.exit(0);
}
const data = JSON.parse(readFileSync(file, "utf8"));
const service = write ? sapService("lasPref") : null;
let done = 0;
let failed = 0;

for (const [user, tables] of Object.entries(data)) {
  if (user === "_standard") {
    console.log(`${write ? "write" : "would write"}: standard layout ${JSON.stringify(tables)}`);
    if (write)
      await saveStandard(service, tables).then(
        () => done++,
        (e) => (failed++, console.log(`  FAILED: ${e.message}`)),
      );
    continue;
  }
  for (const [id, t] of Object.entries(tables || {})) {
    let layouts;
    try {
      layouts = cleanLayouts(t.layouts || []);
    } catch (e) {
      failed++;
      console.log(`  SKIPPED ${user} / ${id}: ${e.message}`);
      continue;
    }
    console.log(`${write ? "write" : "would write"}: ${user} / ${id}: ${layouts.length} layout(s), selected "${t.selected || ""}"`);
    if (!write) continue;
    try {
      await saveUserTable(service, user, id, layouts, t.selected || "");
      done++;
    } catch (e) {
      failed++;
      console.log(`  FAILED: ${e.message}`);
    }
  }
}
console.log(write ? `Done: ${done} written, ${failed} failed.` : `Dry run only: nothing written. Run with --write after the live-round OK.${failed ? ` ${failed} would be skipped.` : ""}`);
process.exit(failed ? 1 : 0);
