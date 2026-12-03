/*
 * Saved table layouts, per user, on the server (human, 2026-11-05: "the save layout ... not
 * getting saved in both maker and checker"). The browser's own storage lost them: it is per
 * browser and per address (localhost and 127.0.0.1 are two), and cleared with the cache. Each
 * user's layouts, and the one they last chose, now live here, whichever browser they sign in from.
 *
 *   GET  /api/table-layouts   the signed-in user's tables: { tables: { [tableId]: { layouts, selected } } }
 *   POST /api/table-layouts   { id, layouts, selected }: that table's layouts, saved whole
 *
 *   store  data/table-layouts.json (TABLE_LAYOUTS_STORE names another; gitignored with data/):
 *          { [username]: { [tableId]: { layouts, selected, changedOn } } }, written whole to a
 *          temporary file and renamed over the old one. Display preferences only: no record data.
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import path from "node:path";
import { rootDir, sapStores } from "../config.mjs";
import { sapService } from "../integrations/sap/customer.mjs";
import { readStandard, readUserTables, saveStandard, saveUserTable } from "../integrations/sap/table-layouts.mjs";
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { DomainError } from "../services/errors.mjs";
import { permissions } from "../services/permissions.mjs";

const storeFile = () => process.env.TABLE_LAYOUTS_STORE || path.join(rootDir, "data", "table-layouts.json");
const MAX_LAYOUTS = 100;

function readStore(file = storeFile()) {
  if (!existsSync(file)) return {};
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch (e) {
    throw new DomainError(`The saved table layouts could not be read (${e.message}). Nothing was overwritten.`, 500);
  }
}
function writeStore(data, file = storeFile()) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(tmp, "w");
  try {
    writeSync(fd, JSON.stringify(data));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(tmp, file);
      return;
    } catch (e) {
      // OneDrive or an antivirus may hold the file a moment.
      if (attempt >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) {
        rmSync(tmp, { force: true });
        throw new DomainError(`The table layout could not be saved (${e.code || e.message}).`, 500);
      }
    }
  }
}

/* A table's layouts as sent: each { name, description, isDefault, layout: { columns: [...] } }. */
export function cleanLayouts(list) {
  if (!Array.isArray(list)) throw new DomainError("Send the table's layouts as a list.", 400);
  if (list.length > MAX_LAYOUTS) throw new DomainError(`A table keeps at most ${MAX_LAYOUTS} layouts.`, 400);
  return list.map((x) => {
    if (!x || typeof x.name !== "string" || !x.name.trim() || !Array.isArray(x.layout?.columns))
      throw new DomainError("Each layout needs a name and its columns.", 400);
    return {
      name: x.name.trim().slice(0, 40),
      description: String(x.description ?? "").slice(0, 60),
      isDefault: x.isDefault === true,
      layout: x.layout,
      changedOn: String(x.changedOn ?? ""),
    };
  });
}

/* GET /api/table-layouts */
export async function getTableLayouts({ res, user }) {
  // With LAS_SAP_STORES=on the layouts are T076/T077 in SAP (integrations/sap/table-layouts.mjs); otherwise the file, as before.
  if (sapStores()) return sendJson(res, 200, { tables: await readUserTables(sapService("lasPref"), user.username) });
  return sendJson(res, 200, { tables: readStore()[user.username] || {} });
}

/*
 * The standard table layout (2026-11-23): one for the whole app, set by an admin, that every table opens with where a
 * user has no layout of their own. Only the look the tables share: density, unit and rows per page (columns and sorts
 * stay each table's). Kept under the reserved key STANDARD_KEY in the same store, so it is read by everyone.
 *   GET  /api/table-layouts/standard   { standard: { density, unit, pageSize, changedBy, changedOn } | null }
 *   POST /api/table-layouts/standard   { density?, unit?, pageSize? }: admin only; what is sent replaces what was there
 */
const STANDARD_KEY = "_standard";
const DENSITIES = ["compact", "comfortable"];
const UNIT_IDS = ["actual", "thousands", "lakhs", "crores", "millions"];

export async function getStandardTableLayout({ res }) {
  if (sapStores()) return sendJson(res, 200, { standard: await readStandard(sapService("lasPref")) });
  return sendJson(res, 200, { standard: readStore()[STANDARD_KEY] || null });
}

export async function saveStandardTableLayout({ req, res, user }) {
  if (!permissions.tableStandard.includes(user.role)) throw new DomainError("Only an admin sets the standard table layout.", 403);
  const b = (await readJsonBody(req)) || {};
  const onSap = sapStores();
  const data = onSap ? {} : readStore();
  const current = (onSap ? await readStandard(sapService("lasPref")) : data[STANDARD_KEY]) || {};
  const next = { ...current };
  if (b.density !== undefined) {
    if (!DENSITIES.includes(b.density)) throw new DomainError("density: compact or comfortable.", 400);
    next.density = b.density;
  }
  if (b.unit !== undefined) {
    if (!UNIT_IDS.includes(b.unit)) throw new DomainError("unit: actual, thousands, lakhs, crores or millions.", 400);
    next.unit = b.unit;
  }
  if (b.pageSize !== undefined) {
    const n = Math.floor(Number(b.pageSize));
    if (!(n >= 1 && n <= 500)) throw new DomainError("Rows per page: 1 to 500.", 400);
    next.pageSize = n;
  }
  next.density ||= "compact";
  next.unit ||= "actual";
  next.pageSize ||= 8;
  next.changedBy = user.username;
  next.changedOn = new Date().toISOString();
  if (onSap) await saveStandard(sapService("lasPref"), next);
  else {
    data[STANDARD_KEY] = next;
    writeStore(data);
  }
  return sendJson(res, 200, { standard: next });
}

/* POST /api/table-layouts */
export async function saveTableLayouts({ req, res, user }) {
  const b = await readJsonBody(req);
  const id = String(b?.id ?? "").trim();
  if (!id || id.length > 300) throw new DomainError("Name the table whose layouts these are.", 400);
  const layouts = cleanLayouts(b.layouts);
  const selected = String(b.selected ?? "").slice(0, 40);
  if (sapStores()) {
    await saveUserTable(sapService("lasPref"), user.username, id, layouts, selected);
    return sendJson(res, 200, { ok: true });
  }
  const data = readStore();
  data[user.username] = { ...(data[user.username] || {}), [id]: { layouts, selected, changedOn: new Date().toISOString() } };
  writeStore(data);
  return sendJson(res, 200, { ok: true });
}
