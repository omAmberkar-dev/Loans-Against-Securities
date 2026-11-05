/*
 * The signed-in user's saved table layouts, kept on the LAS server (GET/POST /api/table-layouts,
 * human 2026-11-05: layouts were lost, being only in the browser's storage). Read once per page
 * load and kept here; every save, choice and delete is written back. The browser's storage stays
 * as a copy, so a table still opens with its layouts while the server is being read.
 */
import { request } from "../api/client.js";

let tables = null; // { [tableId]: { layouts, selected } } once read
let reading = null;
const listeners = new Set();

/* Reads the user's layouts from the server (once; `fresh` again). Never throws. */
export function loadServerLayouts({ fresh = false } = {}) {
  if (reading && !fresh) return reading;
  reading = request("/table-layouts", undefined, { fresh: true })
    .then((r) => {
      tables = r?.tables && typeof r.tables === "object" ? r.tables : {};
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
export const onServerLayouts = (f) => {
  listeners.add(f);
  return () => listeners.delete(f);
};

/* Saves a table's layouts and the one chosen. Rejects with the server's reason. */
export function saveServerTable(id, layouts, selected) {
  tables = { ...(tables || {}), [id]: { layouts, selected } };
  return request("/table-layouts", { id, layouts, selected: selected || "" });
}
