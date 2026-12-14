/*
 * The URL master (human, 2026-12-10; docs/URL-CONFIG-IN-SAP.md): every address LAS calls is a row of SAP table
 * ZFS_LAS_WEB_URLM (service "lasUrlConfig", entity set LasUrlMaster), so an address changes in SAP with no change
 * to the application.
 *
 *   rows      read at the server's start and on Reload addresses (POST /api/sap/url-config/reload); kept in
 *             this process's memory only (AGENTS.md: no file, no database). Only active rows count.
 *   SAP only  once the server has turned this on (index.mjs), an address comes from a row or nowhere: a key
 *             without a row is refused in words naming it, never taken from a file or .env. The one exception
 *             is the bootstrap, the address of this table itself ("lasUrlConfig" in config/sap-services.json),
 *             and the way to SAP (SAP_CONNECTION_MODE and the relay or bridge address).
 *   off       never turned on (tests, scripts): the callers keep reading their files and .env as before.
 *   a failed  read keeps the rows already read and says why; a failed first read leaves no rows, so every
 *             address is refused until a read succeeds. The server then retries by itself, waiting longer each
 *             time (RETRY_FIRST_MS, doubling up to RETRY_MAX_MS), so a SAP Bridge that connects late, or a VPN that
 *             comes back, loads the addresses with nobody pressing Reload. The screens say so (sap/connection).
 *
 * Two SAP tables, both read through the connector of SAP_CONNECTION_MODE (integrations/sap/url-master.mjs):
 *   ZFS_LAS_WEB_URLM  groups SAP and LINK: the SAP OData addresses and the links
 *   ZFS_LAS_WEB_EAPI  groups TPI, MARKET and SHARED: the services that are not SAP OData (docs/abap/ZFS_LAS_WEB_EAPI-external-api-master.md)
 *
 * Groups (column grp) and keys (svc_key, api_key in the external table):
 *   SAP     a service key of config/sap-services.json (lasDrawdown, trmFlowPost, ...): base url, sap_client,
 *           tls_verify, timeout_ms
 *   TPI     PAN, GSTIN, AADHAAR, DEMAT, UDYAM, BANK, PLEDGING, UNPLEDGE (identity-verification.mjs)
 *   MARKET  FSDB (fsdb-rates.mjs)
 *   SHARED  SHARED_SERVICES (config.mjs: email, WhatsApp and email-verification calls)
 *   LINK    APP_URL (links in e-mails), ALLOWED_ORIGINS (comma-separated, the hosted screens' origins)
 */
import { DomainError } from "../services/errors.mjs";

export const URL_MASTER_TABLE = "ZFS_LAS_WEB_URLM";
export const URL_MASTER_SET = "LasUrlMaster";
/* The registry entry that is the bootstrap: never overlaid from the table it reads. */
export const URL_MASTER_SERVICE = "lasUrlConfig";
/* The second table, the addresses of the services that are not SAP OData (ZFS_LAS_WEB_EAPI): also a bootstrap. */
export const EXT_API_SERVICE = "lasExtApi";
export const EXT_API_SET = "LasExtApi";
export const BOOTSTRAP_SERVICES = new Set([URL_MASTER_SERVICE, EXT_API_SERVICE]);

const text = (v) => String(v ?? "").trim();
const keyOf = (group, key) => `${text(group).toUpperCase()}|${text(key).toUpperCase()}`;

/* Retry wait after a failed read: 5 s, then 10, 20, 40 ... never more than 5 min. */
export const RETRY_FIRST_MS = 5000;
export const RETRY_MAX_MS = 300000;
export const retryDelayMs = (attempts) => Math.min(RETRY_FIRST_MS * 2 ** Math.max(0, attempts - 1), RETRY_MAX_MS);

let state = { on: false, rows: new Map(), loadedAt: "", error: "", version: 0 };
let retry = { timer: null, attempts: 0, nextAt: 0 };
const stopRetry = () => {
  clearTimeout(retry.timer);
  retry.timer = null;
  retry.nextAt = 0;
};

/* Whether the server reads its addresses from SAP (index.mjs turns it on); off in tests and scripts. */
export const urlConfigOn = () => state.on;
/* Changes on every load: registries built from the rows are rebuilt when it moves (customer.mjs, lookups.mjs). */
export const urlConfigVersion = () => state.version;

/* One SAP row → what the callers use. */
export const urlRowFromSap = (r) => ({
  group: text(r.grp).toUpperCase(),
  key: text(r.svc_key),
  url: text(r.url).replace(/\/+$/, ""),
  sapClient: text(r.sap_client),
  tlsVerify: r.tls_verify === true,
  timeoutMs: Number(r.timeout_ms) > 0 ? Number(r.timeout_ms) : 0,
  active: r.active === true,
  description: text(r.descr),
  table: text(r.table),
});

/* The row of a group and key, or null. */
export const urlRow = (group, key) => state.rows.get(keyOf(group, key)) || null;

/* Why an address is not there, for the user and the log. */
export const missingUrlMessage = (group, key) =>
  state.error
    ? `The address of ${text(group).toUpperCase()} ${text(key)} is not loaded yet: SAP's URL master (${URL_MASTER_TABLE}) could not be read. ${state.error} Use Reload addresses once SAP is reachable.`
    : `No address for ${text(group).toUpperCase()} ${text(key)} in SAP's URL master (${URL_MASTER_TABLE}). Add the row in SAP, then use Reload addresses.`;

/* The address of a group and key: from its row, else refused (503) naming the key. */
export function urlOf(group, key) {
  const row = urlRow(group, key);
  if (!row || !/^https?:\/\//i.test(row.url)) throw new DomainError(missingUrlMessage(group, key), 503);
  return row.url;
}

/*
 * Reads the table with `read` (a function returning SAP's rows, integrations/sap/url-master.mjs) and keeps its
 * active rows. Turns SAP-only on. A failure keeps the rows already read and is said in the status.
 */
export async function loadUrlConfig(read) {
  state.on = true;
  stopRetry();
  try {
    const rows = (await read()).map(urlRowFromSap).filter((r) => r.active && r.group && r.key);
    state.rows = new Map(rows.map((r) => [keyOf(r.group, r.key), r]));
    state.error = "";
    retry.attempts = 0;
  } catch (e) {
    state.error = e?.message || String(e);
    retry.attempts++;
    const wait = retryDelayMs(retry.attempts);
    retry.nextAt = Date.now() + wait;
    retry.timer = setTimeout(() => loadUrlConfig(read), wait);
    retry.timer.unref?.();
    console.error(`URL_MASTER_READ_FAILED ${state.error} (retry ${retry.attempts} in ${Math.round(wait / 1000)} s)`);
  }
  state.loadedAt = new Date().toISOString();
  state.version++;
  return urlConfigStatus();
}

/* What Settings shows: when it was read, how many rows, why not, and each address with its key (no secret is in the table). */
export const urlConfigStatus = () => ({
  on: state.on,
  table: URL_MASTER_TABLE,
  loadedAt: state.loadedAt,
  error: state.error,
  /* Read at least once and the last read worked: false while the connection to SAP is not established. */
  loaded: !!state.loadedAt && !state.error,
  attempts: retry.attempts,
  retryInSeconds: retry.nextAt ? Math.max(0, Math.ceil((retry.nextAt - Date.now()) / 1000)) : 0,
  count: state.rows.size,
  rows: [...state.rows.values()].map(({ group, key, url, sapClient, tlsVerify, timeoutMs, description, table }) => ({ group, key, url, sapClient, tlsVerify, timeoutMs, description, table })),
});

/* Tests only: back to "never turned on". */
export function resetUrlConfigForTests() {
  stopRetry();
  retry.attempts = 0;
  state = { on: false, rows: new Map(), loadedAt: "", error: "", version: state.version + 1 };
}
