/*
 * One-off: copies data/collateral-monitoring.json (shortfall events with their drawdowns, lines, history and notices; runs with their
 * results; the audit entries) into SAP (ZFS_SD_LASMON, sap/collateral-monitoring.mjs; the audit into T075 LasMonAudit). What SAP already
 * holds is not written again, so it can be run twice.
 *
 *   node --env-file=.env scripts/migrate-collateral-monitoring.mjs           dry run: lists what would be written
 *   node --env-file=.env scripts/migrate-collateral-monitoring.mjs --write   writes it
 *
 * The events keep their notice state (notified shortfall, last notice), so no customer is sent a notice again. The file is not deleted here.
 */
import { readFileSync } from "node:fs";
import { sapRequest } from "../server/integrations/sap/client.mjs";
import { sapService } from "../server/integrations/sap/customer.mjs";
import { readAll } from "../server/integrations/sap/security-class.mjs";
import { sapCollateralStore } from "../server/integrations/sap/collateral-monitoring.mjs";

const WRITE = process.argv.includes("--write");
const data = JSON.parse(readFileSync(new URL("../data/collateral-monitoring.json", import.meta.url), "utf8"));
const written = {};
const tally = (method, path) => (written[`${method} ${path.split("(")[0]}`] = (written[`${method} ${path.split("(")[0]}`] || 0) + 1);
const request = async (service, method, path, query, body, headers) => {
  if (method === "GET") return sapRequest(service, method, path, query, body, headers);
  tally(method, path);
  return WRITE ? sapRequest(service, method, path, query, body, headers) : { status: 201, body: {} };
};
const store = sapCollateralStore({ request });
const held = await store.load();
const auditHeld = new Set((await readAll(sapService("lasMon"), "LasMonAudit", "$select=audit_id", "audit ids")).map((r) => String(r.audit_id).trim()));
console.log(`SAP holds: ${held.events.length} events, ${held.runs.length} runs, ${auditHeld.size} audit entries`);
console.log(`File holds: ${data.events.length} events, ${data.runs.length} runs, ${data.audit.length} audit entries`);
await store.save({ events: data.events, runs: data.runs, audit: data.audit.filter((a) => !auditHeld.has(a.id)) });
console.log(WRITE ? "Written:" : "DRY RUN, would write:", written);
