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
import { rootDir } from "../config.mjs";
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { DomainError } from "../services/errors.mjs";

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
  return sendJson(res, 200, { tables: readStore()[user.username] || {} });
}

/* POST /api/table-layouts */
export async function saveTableLayouts({ req, res, user }) {
  const b = await readJsonBody(req);
  const id = String(b?.id ?? "").trim();
  if (!id || id.length > 300) throw new DomainError("Name the table whose layouts these are.", 400);
  const layouts = cleanLayouts(b.layouts);
  const selected = String(b.selected ?? "").slice(0, 40);
  const data = readStore();
  data[user.username] = { ...(data[user.username] || {}), [id]: { layouts, selected, changedOn: new Date().toISOString() } };
  writeStore(data);
  return sendJson(res, 200, { ok: true });
}
