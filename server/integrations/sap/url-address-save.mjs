/*
 * An admin changes one address in SAP's URL tables (human, 2026-12-11): ZFS_LAS_WEB_URLM (OData services) or
 * ZFS_LAS_WEB_EAPI (external APIs). Only the address (`url`) is written; the company (grp) and the API name are the
 * row's key and stay as SAP has them. The write goes through the connector of SAP_CONNECTION_MODE, like the role
 * writes (las-roles.mjs), and the addresses are read again afterwards so LAS uses the new one at once.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { sapService } from "./customer.mjs";
import { reloadUrlConfig } from "./url-master.mjs";
import { EXT_API_SERVICE, EXT_API_SET, URL_MASTER_SERVICE, URL_MASTER_SET } from "../url-config.mjs";

/* The two tables, by the name the page sends. keyField is the key column of each table. */
export const ADDRESS_TABLES = {
  urlm: { service: URL_MASTER_SERVICE, set: URL_MASTER_SET, keyField: "svc_key" },
  eapi: { service: EXT_API_SERVICE, set: EXT_API_SET, keyField: "api_key" },
};
const SAFE_NAME = /^[A-Za-z0-9_.-]{1,40}$/;

/* A usable address: an absolute http(s) URL, no more than 500 characters, without trailing slashes. */
export function checkAddress(url) {
  const value = String(url ?? "").trim();
  if (!value) throw new DomainError("The address is empty.", 400);
  if (value.length > 500) throw new DomainError("The address is longer than 500 characters.", 400);
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new DomainError("The address is not a valid web address.", 400);
  }
  if (!["https:", "http:"].includes(parsed.protocol)) throw new DomainError("The address must start with https:// or http://.", 400);
  return value.replace(/\/+$/, "");
}

/* Writes one address, then reloads the addresses. `request` is the connector call (sapRequest by default). */
export async function saveAddress({ table, group, key, url } = {}, by = "", deps = {}) {
  const target = ADDRESS_TABLES[table];
  if (!target) throw new DomainError("Unknown address table.", 400);
  const company = String(group ?? "").trim().toUpperCase();
  const apiName = String(key ?? "").trim();
  if (!SAFE_NAME.test(company) || !SAFE_NAME.test(apiName)) throw new DomainError("The company or API name is not valid.", 400);
  const value = checkAddress(url);
  const request = deps.request || sapRequest;
  const path = `${target.set}(grp='${company}',${target.keyField}='${apiName}')`;
  // Same write as the role changes (las-roles.mjs): PATCH of the one row, If-Match "*".
  const res = await request(sapService(target.service), "PATCH", path, "", { url: value }, { "If-Match": "*" });
  if (res.status === 404) throw new DomainError(`SAP has no ${company} row for ${apiName} in this table.`, 404);
  if (res.status === 502) throw new DomainError("SAP is not reachable, so the address was not changed.", 502);
  if (res.status < 200 || res.status > 299)
    throw new DomainError(`SAP did not accept the address: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
  const reloaded = await reloadUrlConfig();
  return { table, group: company, key: apiName, url: value, by, reloaded };
}
