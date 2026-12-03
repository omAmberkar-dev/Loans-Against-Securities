/*
 * Saved table layouts and the standard layout, kept in SAP instead of data/table-layouts.json (AGENTS.md; Rakshit's migration plan,
 * #las 2026-12-02: table-layouts.json → T076–T078). Service ZFS_SD_LASPREF (config "lasPref"), properties snake_case, as read from the
 * live $metadata on 2026-12-02:
 *
 *   LasTableLayout      T076  key username (12) + table_id_hash (64); table_id (300), selected (40), changed_at
 *   LasTableLayoutItem  T077  key username + table_id_hash + item_no ("001".."100"); name (40), description (60), is_default,
 *                             layout_json (string), client_changed_on (30)
 *   LasUserPref         T078  key username + pref_key (40); pref_value (255), changed_at. username "*" holds the standard layout
 *                             (std.density, std.unit, std.pageSize, std.changedBy).
 *
 * table_id_hash is the SHA-256 of the table id in lower-case hex (64 characters): a table id can be up to 300 characters, too long for a
 * key. The raw id is kept in table_id. The shapes the controller returns are the file store's, unchanged:
 *
 *   readUserTables(service, username)                     { [tableId]: { layouts: [{ name, description, isDefault, layout, changedOn }], selected } }
 *   saveUserTable(service, username, id, layouts, sel)    that table's layouts, saved whole (items beyond the new count are deleted)
 *   readStandard(service)                                 { density, unit, pageSize, changedBy, changedOn } or null
 *   saveStandard(service, standard)                       the standard layout's prefs
 *
 * The service publishes no deep create, so a table's header and its items are separate calls: a failure part way leaves the items
 * written so far, and the error names what failed. Saving the same table again finishes it.
 */
import { createHash } from "node:crypto";
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readAll } from "./security-class.mjs";

export const LAYOUT_SET = "LasTableLayout";
export const ITEM_SET = "LasTableLayoutItem";
export const PREF_SET = "LasUserPref";
export const STANDARD_USER = "*";
const STANDARD_KEYS = { density: "std.density", unit: "std.unit", pageSize: "std.pageSize", changedBy: "std.changedBy" };
const USERNAME_MAX = 12;

const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v ?? "").replace(/'/g, "''");
const pad = (n) => String(n).padStart(3, "0");
const ok = (res) => res.status >= 200 && res.status < 300;
const refused = (what, res) =>
  new DomainError(`SAP ${res.status === 502 ? "could not be reached, so" : "refused"} ${what}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);

export const hashOf = (tableId) => createHash("sha256").update(String(tableId), "utf8").digest("hex");
const layoutPath = (u, h) => `${LAYOUT_SET}(username='${quote(u)}',table_id_hash='${quote(h)}')`;
const itemPath = (u, h, no) => `${ITEM_SET}(username='${quote(u)}',table_id_hash='${quote(h)}',item_no='${pad(no)}')`;
const prefPath = (u, k) => `${PREF_SET}(username='${quote(u)}',pref_key='${quote(k)}')`;
const filter = (expr) => `$filter=${encodeURIComponent(expr)}`;

/* SAP's username column is 12 characters: a longer LAS username would be cut and mixed with another user's layouts. */
function userOf(username) {
  const u = text(username);
  if (!u) throw new DomainError("No signed-in user to save the table layout for.", 401);
  if (u.length > USERNAME_MAX) throw new DomainError(`The username ${u} is longer than SAP's ${USERNAME_MAX} characters, so its table layouts cannot be kept in SAP.`, 400);
  return u;
}

/* A T077 row → a layout as the screen takes it. A row whose layout_json cannot be read is skipped, not shown broken. */
function layoutOf(row) {
  try {
    const layout = JSON.parse(row.layout_json || "null");
    if (!layout || !Array.isArray(layout.columns)) return null;
    return { name: text(row.name), description: text(row.description), isDefault: row.is_default === true, layout, changedOn: text(row.client_changed_on) };
  } catch {
    return null;
  }
}

export async function readUserTables(service, username, deps = {}) {
  const all = deps.readAll || readAll;
  const u = userOf(username);
  const byUser = filter(`username eq '${quote(u)}'`);
  const [heads, items] = await Promise.all([all(service, LAYOUT_SET, byUser, "saved table layouts"), all(service, ITEM_SET, byUser, "saved table layout items")]);
  const tables = {};
  const idOf = new Map();
  for (const h of heads) {
    const id = text(h.table_id);
    if (!id) continue;
    idOf.set(text(h.table_id_hash), id);
    tables[id] = { layouts: [], selected: text(h.selected) };
  }
  for (const row of [...items].sort((a, b) => String(a.item_no).localeCompare(String(b.item_no)))) {
    const id = idOf.get(text(row.table_id_hash));
    const layout = id && layoutOf(row);
    if (layout) tables[id].layouts.push(layout);
  }
  return tables;
}

export async function saveUserTable(service, username, tableId, layouts, selected, deps = {}) {
  const request = deps.request || sapRequest;
  const all = deps.readAll || readAll;
  const now = (deps.now || (() => new Date().toISOString()))();
  const u = userOf(username);
  const id = text(tableId);
  const h = hashOf(id);

  // The header (T076): created the first time, then its selected layout updated.
  const head = { table_id: id.slice(0, 300), selected: text(selected).slice(0, 40), changed_at: now };
  const held = await request(service, "GET", layoutPath(u, h));
  if (held.status === 404) {
    const made = await request(service, "POST", LAYOUT_SET, "", { username: u, table_id_hash: h, ...head });
    if (!ok(made)) throw refused(`the table layouts of ${id}`, made);
  } else if (ok(held)) {
    const patched = await request(service, "PATCH", layoutPath(u, h), "", head, { "If-Match": held.body?.["@odata.etag"] || "*" });
    if (!ok(patched)) throw refused(`the table layouts of ${id}`, patched);
  } else throw refused(`the table layouts of ${id}`, held);

  // The items (T077): item i is layout i. Existing rows are updated in place, new ones created, the rest deleted.
  const existing = new Map(
    (await all(service, ITEM_SET, filter(`username eq '${quote(u)}' and table_id_hash eq '${h}'`), "saved table layout items")).map((r) => [Number(r.item_no), r]),
  );
  for (const [i, l] of layouts.entries()) {
    const no = i + 1;
    const body = {
      name: text(l.name).slice(0, 40),
      description: String(l.description ?? "").slice(0, 60),
      is_default: l.isDefault === true,
      layout_json: JSON.stringify(l.layout),
      client_changed_on: text(l.changedOn).slice(0, 30),
    };
    const old = existing.get(no);
    const res = old
      ? await request(service, "PATCH", itemPath(u, h, no), "", body, { "If-Match": old["@odata.etag"] || "*" })
      : await request(service, "POST", ITEM_SET, "", { username: u, table_id_hash: h, item_no: pad(no), ...body });
    if (!ok(res)) throw refused(`layout "${body.name}" of ${id}`, res);
  }
  for (const [no, old] of existing) {
    if (no <= layouts.length) continue;
    const del = await request(service, "DELETE", itemPath(u, h, no), "", undefined, { "If-Match": old["@odata.etag"] || "*" });
    if (!ok(del) && del.status !== 404) throw refused(`the removal of an old layout of ${id}`, del);
  }
}

export async function readStandard(service, deps = {}) {
  const rows = await (deps.readAll || readAll)(service, PREF_SET, filter(`username eq '${STANDARD_USER}'`), "standard table layout");
  const pref = new Map(rows.map((r) => [text(r.pref_key), r]));
  if (!pref.has(STANDARD_KEYS.density) && !pref.has(STANDARD_KEYS.unit) && !pref.has(STANDARD_KEYS.pageSize)) return null;
  const value = (k) => text(pref.get(STANDARD_KEYS[k])?.pref_value);
  const latest = rows.map((r) => text(r.changed_at)).sort().pop() || "";
  return { density: value("density"), unit: value("unit"), pageSize: Number(value("pageSize")) || 0, changedBy: value("changedBy"), changedOn: latest };
}

export async function saveStandard(service, standard, deps = {}) {
  const request = deps.request || sapRequest;
  const now = text(standard.changedOn) || (deps.now || (() => new Date().toISOString()))();
  for (const [field, key] of Object.entries(STANDARD_KEYS)) {
    const value = String(standard[field] ?? "").slice(0, 255);
    const held = await request(service, "GET", prefPath(STANDARD_USER, key));
    const res =
      held.status === 404
        ? await request(service, "POST", PREF_SET, "", { username: STANDARD_USER, pref_key: key, pref_value: value, changed_at: now })
        : ok(held)
          ? await request(service, "PATCH", prefPath(STANDARD_USER, key), "", { pref_value: value, changed_at: now }, { "If-Match": held.body?.["@odata.etag"] || "*" })
          : held;
    if (!ok(res)) throw refused(`the standard table layout (${key})`, res);
  }
}
