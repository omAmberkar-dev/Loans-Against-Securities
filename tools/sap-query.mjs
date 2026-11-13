/*
 * Read-only SAP queries for Claude Code in this project (human, 2026-11-13: "config claude with
 * SAP here only", read only). It reuses LAS's own SAP client and service registry
 * (server/integrations/sap/client.mjs, config/sap-services.json) and the login in .env, and calls
 * SAP straight over the VPN: never through the SAP local relay, whatever SAP_TRANSPORT says.
 *
 *   node --env-file-if-exists=.env tools/sap-query.mjs services
 *   node --env-file-if-exists=.env tools/sap-query.mjs metadata <service> [EntityType]
 *   node --env-file-if-exists=.env tools/sap-query.mjs get <service> <EntitySet or path> [query]
 *
 *   get lasDrawdown LasDrawdown "$filter=CompanyCode eq '9990'&$top=5"
 *   get trmFlowPost TreasuryFlow "$filter=CompanyCode eq '9990' and FinancialTransaction eq '80000000'"
 *   metadata trmDealItem MainFlow
 *
 * Read only, by construction: every call is a GET (no POST, PATCH, PUT, DELETE, no bound
 * action), and a path naming an action or function import is refused. Prints SAP's JSON (rows
 * capped by --max, default 50, with the total said) and never the login, cookies or tokens.
 */
import { request } from "node:https";
import { loadServices, sapRequest } from "../server/integrations/sap/client.mjs";

// LAS's per-call trace would print every reply in full on top of ours.
process.env.SAP_TRACE = "0";
/* Straight to SAP over the VPN, never through the SAP local relay (human, 2026-11-13: "directly
   read the SAP, no need to go through relay"): LAS's client takes the direct route whenever
   SAP_TRANSPORT is not "relay" (client.mjs relayMode, read per call). For this process only:
   .env and the LAS server keep their relay setting. */
process.env.SAP_TRANSPORT = "direct";

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const max = Math.max(1, Number(flag("max", 50)) || 50);
const [command, serviceName, target = "", query = ""] = args;

const usage = `Usage:
  node --env-file-if-exists=.env tools/sap-query.mjs services
  node --env-file-if-exists=.env tools/sap-query.mjs metadata <service> [EntityType]
  node --env-file-if-exists=.env tools/sap-query.mjs get <service> <EntitySet or path> ["$filter=…&$select=…&$top=…"] [--max N]`;
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const services = loadServices();
const serviceOf = (name) => {
  const s = services.get(name);
  if (!s) fail(`No SAP service "${name}" in config/sap-services.json. Run "services" for the list.`);
  if (s.unavailable) fail(`SAP service "${name}" cannot be used: ${s.unavailable}`);
  return s;
};

if (command === "services") {
  for (const [name, s] of services) {
    const path = String(s.base || "").split("/sap/opu/")[1] || s.base || "";
    const table = s.table ? ` — ${String(s.table).slice(0, 90)}` : "";
    console.log(`${name.padEnd(22)} ${path}${table}`);
  }
} else if (command === "metadata") {
  if (!serviceName) fail(usage);
  const s = serviceOf(serviceName);
  const xml = await metadataOf(s);
  const types = [...xml.matchAll(/<EntityType Name="([^"]+)"[\s\S]*?<\/EntityType>/g)];
  const sets = [...xml.matchAll(/<EntitySet Name="([^"]+)" EntityType="([^"]+)"/g)].map((m) => `${m[1]} (${m[2].split(".").pop()})`);
  if (!target) {
    console.log(`Entity sets: ${sets.join(", ") || "none"}`);
    console.log(`Entity types: ${types.map((m) => m[1]).join(", ")}`);
  } else {
    const t = types.find((m) => m[1] === target || m[1] === `${target}Type`);
    if (!t) fail(`No entity type "${target}" in ${serviceName}. Types: ${types.map((m) => m[1]).join(", ")}`);
    const keys = [...t[0].matchAll(/<PropertyRef Name="([^"]+)"/g)].map((m) => m[1]);
    console.log(`${t[1]}  key: ${keys.join(", ")}`);
    for (const p of t[0].matchAll(/<Property Name="([^"]+)" Type="([^"]+)"([^>]*)>/g)) {
      const len = /MaxLength="(\d+)"/.exec(p[3])?.[1];
      console.log(`  ${p[1].padEnd(32)} ${p[2]}${len ? `(${len})` : ""}${/Nullable="false"/.test(p[3]) ? " not null" : ""}`);
    }
    for (const n of t[0].matchAll(/<NavigationProperty Name="([^"]+)" Type="([^"]+)"/g)) console.log(`  → ${n[1].padEnd(30)} ${n[2]}`);
  }
} else if (command === "get") {
  if (!serviceName || !target) fail(usage);
  // Bound actions and function imports are calls, not reads: never through this tool.
  if (/com\.sap\.gateway\.|\/[A-Za-z_]+\.[A-Za-z_]+\(|^\$batch/.test(target)) fail("Refused: that names an action, function or batch. This tool only reads entity sets.");
  const s = serviceOf(serviceName);
  const res = await sapRequest(s, "GET", target, query.replace(/^\?/, ""));
  if (res.status === 502) fail(`SAP could not be reached (HTTP 502): is the VPN (FortiVPN) connected? ${JSON.stringify(res.body).slice(0, 300)}`);
  const body = res.body;
  if (Array.isArray(body?.value)) {
    const rows = body.value;
    console.log(JSON.stringify({ status: res.status, rows: rows.length, shown: Math.min(rows.length, max), value: rows.slice(0, max).map(strip) }, null, 2));
    if (rows.length > max) console.log(`… ${rows.length - max} more row(s): narrow with $filter/$select or raise --max.`);
  } else console.log(JSON.stringify({ status: res.status, body: strip(body) }, null, 2));
  if (res.status >= 400) process.exitCode = 1;
} else fail(usage);

/* OData bookkeeping that only adds noise (ETags, contexts). */
function strip(row) {
  if (!row || typeof row !== "object") return row;
  return Object.fromEntries(Object.entries(row).filter(([k]) => !k.startsWith("@odata.") && k !== "SAP__Messages"));
}

/* $metadata is XML, which sapRequest (JSON only) does not return, so it is read with the
   registry's own auth, client and TLS setting, as tools/probe-las-sanc.mjs does. */
function metadataOf(s) {
  const url = new URL(`${s.base}/$metadata?sap-client=${s.client}`);
  return new Promise((resolve, reject) => {
    const req = request(url, { method: "GET", headers: { authorization: s.authHeader, accept: "application/xml" }, rejectUnauthorized: s.rejectUnauthorized }, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (raw += c));
      res.on("end", () => (res.statusCode === 200 ? resolve(raw) : reject(new Error(`SAP answered HTTP ${res.statusCode} for ${s.name || "the service"}'s $metadata.`))));
    });
    req.setTimeout(s.timeoutMs || 60000, () => req.destroy(new Error("timed out")));
    req.on("error", reject);
    req.end();
  }).catch((e) => fail(`$metadata could not be read: ${e.message}`));
}
