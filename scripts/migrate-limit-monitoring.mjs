/*
 * One-off: copies data/limit-monitoring.json (days with their snapshots, alerts with their windows and attempts, runs) into SAP
 * (ZFS_SD_LASMON, sap/limit-monitoring.mjs). What SAP already holds is not written again, so it can be run twice.
 *
 *   node --env-file=.env scripts/migrate-limit-monitoring.mjs           dry run: lists what would be written
 *   node --env-file=.env scripts/migrate-limit-monitoring.mjs --write   writes it
 *
 * The alerts are copied with their status and attempts, so an alert already sent is never sent again from SAP.
 * The file is not deleted here.
 */
import { readFileSync } from "node:fs";
import { sapRequest } from "../server/integrations/sap/client.mjs";
import { sapLimitStore } from "../server/integrations/sap/limit-monitoring.mjs";

const WRITE = process.argv.includes("--write");
const file = new URL("../data/limit-monitoring.json", import.meta.url);
const data = JSON.parse(readFileSync(file, "utf8"));
const written = {};
const request = async (service, method, path, query, body, headers) => {
  if (method === "GET" || WRITE) {
    const res = await sapRequest(service, method, path, query, body, headers);
    if (method !== "GET") written[`${method} ${path.split("(")[0]}`] = (written[`${method} ${path.split("(")[0]}`] || 0) + 1;
    return res;
  }
  written[`${method} ${path.split("(")[0]}`] = (written[`${method} ${path.split("(")[0]}`] || 0) + 1;
  return { status: 201, body: {} };
};
const store = sapLimitStore({ request });
const held = await store.load();
console.log(`SAP holds: ${held.days.length} days, ${held.alerts.length} alerts, ${held.runs.length} runs`);
console.log(`File holds: ${(data.days || []).length} days, ${(data.alerts || []).length} alerts, ${(data.runs || []).length} runs`);
await store.save({ days: data.days || [], alerts: data.alerts || [], runs: data.runs || [] });
console.log(WRITE ? "Written:" : "DRY RUN, would write:", written);
