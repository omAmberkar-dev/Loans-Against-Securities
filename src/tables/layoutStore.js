/*
 * The signed-in user's saved table layouts, kept on the LAS server (GET/POST /api/table-layouts,
 * human 2026-11-05: layouts were lost, being only in the browser's storage). Read once per page
 * load and kept here; every save, choice and delete is written back. The browser's storage stays
 * as a copy, so a table still opens with its layouts while the server is being read.
 *
 * The standard table layout (2026-11-23, GET/POST /api/table-layouts/standard) is read with them:
 * density, unit and rows per page that every table opens with where the user has no layout of
 * their own. An admin sets it; everyone reads it.
 */
import { request } from "../api/client.js";

let tables = null; // { [tableId]: { layouts, selected } } once read
let standard = null; // { density, unit, pageSize } once read, or null when none is set
let reading = null;
const listeners = new Set();

/* Reads the user's layouts and the standard from the server (once; `fresh` again). Never throws. */
export function loadServerLayouts({ fresh = false } = {}) {
  if (reading && !fresh) return reading;
  reading = Promise.all([
    request("/table-layouts", undefined, { fresh: true }),
    request("/table-layouts/standard", undefined, { fresh: true }).catch(() => null),
  ])
    .then(([r, s]) => {
      tables = r?.tables && typeof r.tables === "object" ? r.tables : {};
      standard = s?.standard || null;
    })
    .catch(() => {
      // Not signed in yet, or the server unreachable: the browser's copy is used meanwhile.
      reading = null;
    })
    .finally(() => listeners.forEach((f) => f()));
  return reading;
}
export const serverReady = () => tables !== null;
export const serverTable = (id) => (tables ? tables[id] || null : null);
/* The standard layout's look ({ density, unit, pageSize }), or null when none is set. */
export const serverStandard = () => standard;
export const onServerLayouts = (f) => {
  listeners.add(f);
  return () => listeners.delete(f);
};

/* Saves a table's layouts and the one chosen. Rejects with the server's reason. */
export function saveServerTable(id, layouts, selected) {
  tables = { ...(tables || {}), [id]: { layouts, selected } };
  return request("/table-layouts", { id, layouts, selected: selected || "" });
}

/* Saves the standard layout (admin only): only the fields given change. Rejects with the server's reason. */
export function saveServerStandard(fields) {
  return request("/table-layouts/standard", fields).then((r) => {
    standard = r?.standard || standard;
    listeners.forEach((f) => f());
    return r;
  });
}
