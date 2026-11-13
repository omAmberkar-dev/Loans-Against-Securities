/*
 * Read-only probe of ZFS_LAS_SANC_2026_SRV (service "lasSanc" in config/sap-services.json).
 * Prints what the loan application's customer-code mapping must be built from: the OData
 * version, every entity set with its entity type's properties, and the envelope and keys of
 * one real businessPartnerSet response. It never writes to SAP and prints no record values.
 *
 *   node --env-file-if-exists=.env tools/probe-las-sanc.mjs
 *
 * Needs the NIIF VPN tunnel, like every live call (the SAP password is built into server/integrations/sap/client.mjs).
 */
import { request } from "node:https";
import { loadServices, sapRequest } from "../server/integrations/sap/client.mjs";

const service = loadServices().get("lasSanc");
if (!service) throw new Error('Service "lasSanc" is not defined in config/sap-services.json.');
if (service.unavailable) throw new Error(service.unavailable);

/* $metadata is XML, which sapRequest (JSON-only by design) would replace with a fixed
   sentence, so it is read here with the registry's own auth, client and TLS setting. */
function getMetadata() {
  const url = new URL(`${service.base}/$metadata?sap-client=${service.client}`);
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        method: "GET",
        headers: { authorization: service.authHeader, accept: "application/xml" },
        rejectUnauthorized: service.rejectUnauthorized,
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (raw += c));
        res.on("end", () => resolve({ status: res.statusCode, raw }));
      },
    );
    req.setTimeout(service.timeoutMs, () => req.destroy(new Error("timed out")));
    req.on("error", reject);
    req.end();
  });
}

const attr = (tag, name) => tag.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];

const meta = await getMetadata();
console.log(`$metadata: HTTP ${meta.status}`);
if (meta.status !== 200) {
  console.log(meta.raw.slice(0, 500));
  process.exit(1);
}
const version = attr(meta.raw.match(/<edmx:Edmx[^>]*>/)?.[0] ?? "", "Version");
console.log(`edmx Version: ${version} (${version === "1.0" ? "OData V2" : version === "4.0" ? "OData V4" : "unknown"})\n`);

const types = new Map();
for (const [, head, body] of meta.raw.matchAll(/<EntityType\b([^>]*)>([\s\S]*?)<\/EntityType>/g)) {
  const keys = [...body.matchAll(/<PropertyRef\b[^>]*>/g)].map((t) => attr(t[0], "Name"));
  const props = [...body.matchAll(/<Property\b[^>]*>/g)].map((t) => ({
    name: attr(t[0], "Name"),
    type: attr(t[0], "Type"),
    label: attr(t[0], "sap:label"),
  }));
  types.set(attr(head, "Name"), { keys, props });
}
for (const t of meta.raw.matchAll(/<EntitySet\b[^>]*>/g)) {
  const set = attr(t[0], "Name"),
    typeName = attr(t[0], "EntityType")?.split(".").pop();
  const type = types.get(typeName);
  console.log(`EntitySet ${set}  (EntityType ${typeName}, key ${type?.keys.join(", ")})`);
  for (const p of type?.props ?? [])
    console.log(`  ${p.name.padEnd(32)} ${String(p.type).padEnd(16)} ${p.label ?? ""}`);
  console.log();
}

const res = await sapRequest(service, "GET", "businessPartnerSet", "$top=3&$format=json");
console.log(`businessPartnerSet: HTTP ${res.status}`);
const rows = Array.isArray(res.body?.d?.results)
  ? (console.log("envelope: d.results (OData V2)"), res.body.d.results)
  : Array.isArray(res.body?.value)
    ? (console.log("envelope: value (OData V4)"), res.body.value)
    : (console.log("envelope: unrecognised —", JSON.stringify(res.body).slice(0, 300)), []);
console.log(`rows returned (of $top=3): ${rows.length}`);
if (rows[0]) console.log("keys of first row:", Object.keys(rows[0]).join(", "));
