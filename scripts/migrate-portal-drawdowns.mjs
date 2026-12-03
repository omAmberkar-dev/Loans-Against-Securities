/*
 * One-off: copy the portal drawdown workflow records from data/portal-drawdowns.json onto their LasDrawdown rows in SAP (the Portal* columns
 * of T004; integrations/sap/portal-drawdowns.mjs), for the cutover to LAS_SAP_PORTAL_DRAWDOWNS=on (Rakshit's migration plan, #las 2026-12-02).
 *
 *   node --env-file-if-exists=.env scripts/migrate-portal-drawdowns.mjs            dry run: reads SAP, lists what would be written, writes nothing
 *   node --env-file-if-exists=.env scripts/migrate-portal-drawdowns.mjs --write    writes to SAP (needs the live-round OK)
 *
 * Run from the repository root. Each record is PATCHed onto the drawdown row it belongs to (key "<companyCode>-<SrNo>"); the row must already
 * exist in SAP (the portal request created it). A row that already holds a different portal record is left alone and reported: nothing is
 * overwritten. A row that already holds this same record is skipped, so the script can be run again. The dry run only reads. The file is not
 * changed or deleted here (step 4 of the plan, the owner's).
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { sapRequest } from "../server/integrations/sap/client.mjs";
import { sapService } from "../server/integrations/sap/customer.mjs";
import { drawdownRowPath } from "../server/integrations/sap/drawdown.mjs";
import { columnsOf, recordOf, updatePortalDrawdownInSap } from "../server/integrations/sap/portal-drawdowns.mjs";

const write = process.argv.includes("--write");
const file = process.env.PORTAL_DRAWDOWN_STORE || path.join("data", "portal-drawdowns.json");
if (!existsSync(file)) {
  console.log(`No ${file}: nothing to copy.`);
  process.exit(0);
}
const drawdowns = JSON.parse(readFileSync(file, "utf8")).drawdowns || {};
const service = sapService("lasDrawdown");
const same = (a, b) => JSON.stringify(columnsOf(a)) === JSON.stringify(columnsOf(b));
const counts = { written: 0, skipped: 0, failed: 0 };

for (const [key, record] of Object.entries(drawdowns)) {
  const [companyCode, ...rest] = key.split("-");
  const label = `${key} (portal ${record.portalId}, stage ${record.stage}, round ${record.round}, ${(record.history || []).length} history entries)`;
  const read = await sapRequest(service, "GET", drawdownRowPath(companyCode, rest.join("-")));
  if (read.status === 404) {
    counts.failed++;
    console.log(`SKIPPED ${label}: SAP has no such drawdown row.`);
    continue;
  }
  if (read.status !== 200) {
    counts.failed++;
    console.log(`FAILED ${label}: SAP answered HTTP ${read.status} reading the row.`);
    continue;
  }
  const held = recordOf(read.body);
  if (held && same(held, record)) {
    counts.skipped++;
    console.log(`already in SAP: ${label}`);
    continue;
  }
  if (held) {
    counts.failed++;
    console.log(`LEFT ALONE ${label}: SAP already holds a different portal record for it (portal ${held.portalId}, stage ${held.stage}, round ${held.round}).`);
    continue;
  }
  console.log(`${write ? "write" : "would write"}: ${label}`);
  if (!write) continue;
  try {
    await updatePortalDrawdownInSap(service, key, (cur) => {
      if (cur) throw new Error("the row got a portal record meanwhile");
      return record;
    });
    counts.written++;
  } catch (e) {
    counts.failed++;
    console.log(`  FAILED: ${e.message}`);
  }
}
console.log(
  write
    ? `Done: ${counts.written} written, ${counts.skipped} already there, ${counts.failed} left or failed.`
    : `Dry run only: nothing written. Run with --write after the live-round OK.${counts.failed ? ` ${counts.failed} would be left or fail (above).` : ""}`,
);
process.exit(counts.failed ? 1 : 0);
