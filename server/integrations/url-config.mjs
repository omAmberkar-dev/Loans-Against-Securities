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
 *   a failed  reload keeps the rows already read and says why; a failed first read leaves no rows, so every
 *             address is refused until a reload succeeds.
 *
 * Groups (column grp) and keys (svc_key):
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

const text = (v) => String(v ?? "").trim();
const keyOf = (group, key) => `${text(group).toUpperCase()}|${text(key).toUpperCase()}`;

let state = { on: false, rows: new Map(), loadedAt: "", error: "", version: 0 };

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
});

/* The row of a group and key, or null. */
export const urlRow = (group, key) => state.rows.get(keyOf(group, key)) || null;

/* Why an address is not there, for the user and the log. */
export const missingUrlMessage = (group, key) =>
  `No address for ${text(group).toUpperCase()} ${text(key)} in SAP's URL master (${URL_MASTER_TABLE})` +
  (state.error ? `: the table could not be read (${state.error})` : "") +
  ". Add the row in SAP, then use Reload addresses.";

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
  try {
    const rows = (await read()).map(urlRowFromSap).filter((r) => r.active && r.group && r.key);
    state.rows = new Map(rows.map((r) => [keyOf(r.group, r.key), r]));
    state.error = "";
  } catch (e) {
    state.error = e?.message || String(e);
    console.error(`URL_MASTER_READ_FAILED ${state.error}`);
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
  count: state.rows.size,
  rows: [...state.rows.values()].map(({ group, key, url, sapClient, tlsVerify, timeoutMs, description }) => ({ group, key, url, sapClient, tlsVerify, timeoutMs, description })),
});

/* Tests only: back to "never turned on". */
export function resetUrlConfigForTests() {
  state = { on: false, rows: new Map(), loadedAt: "", error: "", version: state.version + 1 };
}
