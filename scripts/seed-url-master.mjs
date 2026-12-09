/*
 * Seeds SAP's URL master (ZFS_LAS_WEB_URLM, service "lasUrlConfig"; docs/URL-CONFIG-IN-SAP.md) with today's
 * addresses: config/sap-services.json (group SAP), config/verification-services.json (TPI),
 * config/market-data-services.json (MARKET), SHARED_SERVICES_URL or its default (SHARED) and, when set in .env,
 * APP_URL and ALLOWED_ORIGINS (LINK). Never a secret.
 *
 *   node --env-file-if-exists=.env scripts/seed-url-master.mjs            dry run: what would be written
 *   node --env-file-if-exists=.env scripts/seed-url-master.mjs --write    writes the missing rows (rows already in SAP are left alone)
 *
 * Writes are paced: at most about 5 live requests a second.
 */
import { readFileSync } from "node:fs";
import { sapRequest } from "../server/integrations/sap/client.mjs";
import { sapService } from "../server/integrations/sap/customer.mjs";
import { readUrlMasterRows } from "../server/integrations/sap/url-master.mjs";
import { URL_MASTER_SERVICE, URL_MASTER_SET } from "../server/integrations/url-config.mjs";

const json = (f) => JSON.parse(readFileSync(new URL(`../config/${f}`, import.meta.url), "utf8"));
const rows = [];
const add = (grp, svc_key, url, extra = {}) => url && rows.push({ grp, svc_key, url: String(url).trim().replace(/\/+$/, ""), sap_client: "", tls_verify: false, timeout_ms: 0, active: true, descr: "", ...extra });

for (const [key, s] of Object.entries(json("sap-services.json").services))
  if (key !== URL_MASTER_SERVICE)
    add("SAP", key, s.base, { sap_client: String(s.client || ""), tls_verify: s.tlsVerify !== false, timeout_ms: Number(s.timeoutMs) || 0, descr: String(s.description || "").slice(0, 120) });
for (const [key, url] of Object.entries(json("verification-services.json"))) add("TPI", key, url, { descr: `TPI ${key}` });
add("MARKET", "FSDB", json("market-data-services.json").FSDB?.url, { descr: "FSDB market prices" });
add("SHARED", "SHARED_SERVICES", process.env.SHARED_SERVICES_URL || "https://fs-quad-shared.azurewebsites.net", { descr: "Shared services: e-mail, WhatsApp, e-mail verification" });
add("LINK", "APP_URL", process.env.APP_URL, { descr: "The address people open LAS at (links in e-mails)" });
add("LINK", "ALLOWED_ORIGINS", process.env.ALLOWED_ORIGINS, { descr: "Hosted screens' origins, comma-separated" });

const write = process.argv.includes("--write");
const have = new Set((await readUrlMasterRows()).map((r) => `${String(r.grp).trim()}|${String(r.svc_key).trim()}`));
let made = 0, failed = 0;
for (const r of rows) {
  if (have.has(`${r.grp}|${r.svc_key}`)) { console.log("exists ", r.grp, r.svc_key); continue; }
  if (!write) { console.log("would add", r.grp, r.svc_key, r.url); continue; }
  const res = await sapRequest(sapService(URL_MASTER_SERVICE), "POST", URL_MASTER_SET, "", r);
  if (res.status === 201 || res.status === 200) { made++; console.log("added  ", r.grp, r.svc_key); }
  else { failed++; console.log("FAILED ", r.grp, r.svc_key, res.status, JSON.stringify(res.body?.error?.message || res.body).slice(0, 200)); if (res.status === 401) break; }
  await new Promise((ok) => setTimeout(ok, 200));
}
console.log(`${rows.length} addresses; ${made} added${write ? "" : " (dry run: use --write)"}; ${failed} failed.`);
process.exit(failed ? 1 : 0);
