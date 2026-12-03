/*
 * One-off: copy the refund requests from data/refund-requests.json into SAP T054-T056 (ZFS_SD_LASREQ, service "lasReq";
 * integrations/sap/refund-requests.mjs), for deleting the file (Rakshit's migration plan, #las 2026-12-02).
 *
 *   node --env-file-if-exists=.env scripts/migrate-refund-requests.mjs            dry run: reads SAP, lists what would be written, writes nothing
 *   node --env-file-if-exists=.env scripts/migrate-refund-requests.mjs --write    writes to SAP
 *
 * Run from the repository root. A request SAP does not have is created as the file has it. A request SAP holds only as an empty stub of an
 * earlier import (source "migrated", no receipts, no history) is filled in from the file, keeping SAP's own customerId and source. A request SAP
 * holds in full is left alone and reported: nothing real is overwritten. A request that is already identical is skipped, so it can be run again.
 * The file is not changed or deleted here.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { sapService } from "../server/integrations/sap/customer.mjs";
import { readRequestsFromSap, saveRequestsToSap } from "../server/integrations/sap/refund-requests.mjs";

const write = process.argv.includes("--write");
const file = process.env.REFUND_REQUEST_STORE || path.join("data", "refund-requests.json");
if (!existsSync(file)) {
  console.log(`No ${file}: nothing to copy.`);
  process.exit(0);
}
const requests = JSON.parse(readFileSync(file, "utf8")).requests || [];
const service = sapService("lasReq");
const held = await readRequestsFromSap(service);
const bySap = new Map(held.requests.map((r) => [r.id, r]));
const isStub = (r) => r.source === "migrated" && !(r.lines || []).length && !(r.history || []).length;
const toWrite = [];
const counts = { skipped: 0, left: 0 };

for (const r of requests) {
  const s = bySap.get(r.id);
  const label = `${r.id} (${r.status}, ${r.customerName || r.customer}, ${r.amount})`;
  if (!s) {
    console.log(`${write ? "write" : "would write"}: ${label}: not in SAP`);
    toWrite.push(r);
  } else if (JSON.stringify(s) === JSON.stringify(r)) {
    counts.skipped++;
    console.log(`already in SAP: ${label}`);
  } else if (isStub(s)) {
    console.log(`${write ? "fill in" : "would fill in"}: ${label}: SAP holds an empty stub (customer ${s.customer})`);
    toWrite.push({ ...r, customerId: s.customerId || s.customer, source: s.source });
  } else {
    counts.left++;
    console.log(`LEFT ALONE ${label}: SAP already holds a full request that differs from the file.`);
  }
}
if (write && toWrite.length) {
  // A fresh read with the same requests replaced: saveRequestsToSap writes the ones that differ from what it read.
  const data = await readRequestsFromSap(service);
  for (const r of toWrite) {
    const i = data.requests.findIndex((x) => x.id === r.id);
    if (i >= 0) data.requests[i] = r;
    else data.requests.push(r);
  }
  await saveRequestsToSap(service, data);
}
console.log(
  write
    ? `Done: ${toWrite.length} written, ${counts.skipped} already there, ${counts.left} left alone.`
    : `Dry run only: nothing written. Run with --write to copy. ${toWrite.length} to write, ${counts.skipped} already there, ${counts.left} left alone.`,
);
process.exit(counts.left ? 1 : 0);
