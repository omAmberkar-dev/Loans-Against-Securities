/*
 * A DEV-ONLY stand-in for SAP's loan closure service (ZFS_SD_LASCLOSURE), so the closure process can be
 * seen end to end before SAP's service is published (human, 2026-11-17: "skip the interfacing checks for
 * now, I want to see the process flow"). LAS otherwise always works against SAP (no simulation mode,
 * human, 2026-10-13): this exists only while CLOSURE_SIMULATION is set (the browser build: VITE_CLOSURE_SIMULATION):
 * "on" while config/sap-services.json defines no real "lasClosure" (a real one wins), "force" even when it does
 * (a real service SAP does not answer yet).
 *
 * It answers the service's contract exactly as LasClosure / LasClosureLine are read and written by
 * integrations/sap/loan-closure.mjs: a list (with its _Lines), a row by key, a deep insert (numbered
 * highest + 1 per company code, as the RAP behaviour class does), and a PATCH of a row or a line with
 * If-Match. Rows live in data/closure-simulation.json (git-ignored) so a restart keeps them.
 *
 * Besides the service, it holds a stand-in for TPI's unpledge: the request is noted with its time and the
 * record reads Unpledged CLOSURE_SIM_UNPLEDGE_SECONDS later (default 20), as TPI's users would complete it.
 *
 * Nothing here touches SAP, TPI, the mailbox or DMS.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FILE = process.env.CLOSURE_SIM_FILE || fileURLToPath(new URL("../../../data/closure-simulation.json", import.meta.url));
const text = (v) => String(v ?? "").trim();

let state = null;
function load() {
  if (state) return state;
  try {
    state = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : null;
  } catch {
    state = null;
  }
  state ||= { closures: [], unpledge: {}, version: 1 };
  state.unpledge ||= {};
  return state;
}
function save() {
  mkdirSync(path.dirname(FILE), { recursive: true });
  writeFileSync(FILE, JSON.stringify(state, null, 1));
}
/* Forgets everything (the tests, and a fresh demo). */
export function resetClosureSimulation({ keepFile = false } = {}) {
  state = { closures: [], unpledge: {}, version: 1 };
  if (!keepFile) save();
}

const etagOf = (row) => `W/"${row.__v}"`;
const out = (row, expand) => {
  const { __v, _Lines, ...fields } = row;
  return { ...fields, "@odata.etag": etagOf(row), ...(expand ? { _Lines: _Lines.map(({ __v: v, ...l }) => l) } : {}) };
};
const reply = (status, body) => ({ status, body });
const missing = (what) => reply(404, { error: { code: "404", message: `${what} was not found.` } });

/* `Name(Key1='a',Key2='b')` → { name, keys }. */
function parseKey(segment) {
  const m = /^([A-Za-z_]+)\((.*)\)$/.exec(segment);
  if (!m) return { name: segment, keys: null };
  const keys = {};
  for (const part of m[2].matchAll(/(\w+)='((?:[^']|'')*)'/g)) keys[part[1]] = part[2].replace(/''/g, "'");
  return { name: m[1], keys };
}

/* The SAP client's call for a simulated service: (service, method, path, query, body, headers) → { status, body }. */
export function simulatedRequest(_service, method, entity, query = "", body = undefined, headers = {}) {
  const s = load();
  const { name, keys } = parseKey(String(entity).split("?")[0]);
  const expand = /\$expand=/.test(query || "");
  const lower = Object.fromEntries(Object.entries(headers || {}).map(([k, v]) => [k.toLowerCase(), v]));

  if (name === "LasClosure") {
    if (method === "GET" && !keys) return reply(200, { value: s.closures.map((r) => out(r, expand)) });
    if (method === "POST" && !keys) {
      const bukrs = text(body?.Zbukrs);
      if (!bukrs) return reply(400, { error: { code: "400", message: "Zbukrs is required." } });
      const highest = Math.max(0, ...s.closures.filter((r) => r.Zbukrs === bukrs).map((r) => Number(r.ZclosureNo) || 0));
      const { _Lines = [], ...header } = body;
      const row = { ...header, ZclosureNo: String(highest + 1).padStart(10, "0"), __v: 1, _Lines: [] };
      row._Lines = _Lines.map((l) => ({ ...l, Zbukrs: bukrs, ZclosureNo: row.ZclosureNo, __v: 1 }));
      s.closures.push(row);
      save();
      return reply(201, out(row, true));
    }
    const row = keys && s.closures.find((r) => r.Zbukrs === keys.Zbukrs && r.ZclosureNo === keys.ZclosureNo);
    if (!row) return missing("The closure");
    if (method === "GET") return reply(200, out(row, expand));
    if (method === "PATCH") {
      const want = lower["if-match"];
      if (want && want !== "*" && want !== etagOf(row)) return reply(412, { error: { code: "412", message: "The closure was changed meanwhile." } });
      Object.assign(row, body, { __v: row.__v + 1 });
      save();
      return { status: 204, body: undefined };
    }
  }

  if (name === "LasClosureLine" && method === "PATCH") {
    const row = keys && s.closures.find((r) => r.Zbukrs === keys.Zbukrs && r.ZclosureNo === keys.ZclosureNo);
    const line = row?._Lines.find((l) => l.ZlineNo === keys.ZlineNo);
    if (!line) return missing("The closure line");
    Object.assign(line, body, { __v: line.__v + 1 });
    save();
    return { status: 204, body: undefined };
  }
  return reply(400, { error: { code: "400", message: `The simulated closure service does not take ${method} ${entity}.` } });
}

/* ---- TPI's unpledge, simulated ---- */
const unpledgeSeconds = () => Math.max(0, Number(process.env.CLOSURE_SIM_UNPLEDGE_SECONDS ?? 20));

/* The unpledge is asked for `srNo` (once; asking again does not restart it). */
export function simulatedRequestUnpledge(srNo) {
  const s = load();
  s.unpledge[text(srNo)] ??= Date.now();
  save();
}

/* TPI's pledging list as the closure step reads it: `lines` lines of the record, Pledged until the unpledge
   was asked for and its seconds have passed, Unpledged after. */
export function simulatedPledgingList(srNo, lines, now = Date.now()) {
  const asked = load().unpledge[text(srNo)];
  const done = asked != null && now - asked >= unpledgeSeconds() * 1000;
  const status = done ? { status: "03", statusDesc: "Unpledged" } : { status: "02", statusDesc: "Pledged" };
  return { records: [{ sanctionNo: text(srNo), lines: Array.from({ length: Math.max(1, lines) }, () => ({ ...status })) }] };
}

/* CLOSURE_SIMULATION=steps (dev only): the closure rows are SAP's own (T021/T022, the real service), but the outside
   steps named in CLOSURE_SIM_STEPS (default all four: TPI, the sale, the email, DMS) are simulated, so nothing but
   those two tables is touched. Anything else leaves the real steps. */
export const closureStepsOnly = (v) => String(v || "").trim().toLowerCase() === "steps";
