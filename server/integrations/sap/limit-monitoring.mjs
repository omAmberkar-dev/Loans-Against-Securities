/*
 * Limit monitoring's store in SAP (ZFS_SD_LASMON, service "lasMon") instead of data/limit-monitoring.json (AGENTS.md). The run
 * (integrations/limit-monitor.mjs) keeps working on one object { days, alerts, runs }; this module loads it from SAP and writes back
 * only what changed since it was loaded or last saved. Sets (properties as read from the live $metadata on 2026-12-04):
 *
 *   LasEodDay                   key date_key: status, run_id, captured_at, reason, errors (JSON)
 *   LasEodFacility              key date_key + facility_key: the day's snapshot of one facility (figures, complete, reason)
 *   LasEodLine                  key date_key + facility_key + seq: the snapshot's collateral lines (written, not read back: nothing reads them)
 *   LasLimitAlert               key alert_id: the alert; status is a code (OWED, ACCEPTED, EXHAUSTED): LAS's labels do not fit 20 characters
 *   LasLimitAlertDay            key alert_id + seq: the alert's frozen window
 *   LasLimitAlertAttempt        key alert_id + attempt_id: each e-mail attempt (portal_result: the portal's answer, JSON)
 *   LasLimitRun                 key run_id: the run; LasLimitRunItem key run_id + item_kind (result | sent) + seq: its lines
 *
 * One run at a time: the lock is a LasLimitRun row with the fixed id LOCK_ID, created at the start and deleted at the end. Creating a key that
 * exists fails in SAP, so two runs cannot both hold it; a lock older than staleMs is taken over. The lock row is never read as a run.
 *
 *   sapLimitStore(deps)     { load(), save(data), lock({ owner, staleMs, now }) }
 *   memoryLimitStore(data)  the same over an object (the tests)
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { sapService } from "./customer.mjs";
import { readAll } from "./security-class.mjs";

export const LOCK_ID = "LOCK-LIMIT-MONITOR";
export const ALERT_CODE = { Owed: "OWED", "Accepted by mail server": "ACCEPTED", "Failed, retries used up": "EXHAUSTED" };
const ALERT_LABEL = Object.fromEntries(Object.entries(ALERT_CODE).map(([k, v]) => [v, k]));
const DAYS_KEPT = 60;
const RUNS_KEPT = 200;

const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v ?? "").replace(/'/g, "''");
const ok = (res) => res.status >= 200 && res.status < 300;
const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const date = (v) => (/^\d{4}-\d{2}-\d{2}/.test(text(v)) ? text(v).slice(0, 10) : null);
// A timestamp: ISO kept; "YYYY-MM-DD HH:MM:SS" (FSDB's valuedAt, IST) made ISO; empty is null.
const stamp = (v) => {
  const t = text(v);
  if (!t || /^0001-01-01|^0000/.test(t)) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(t)) return `${t.replace(" ", "T")}${t.length === 16 ? ":00" : ""}+05:30`;
  return t;
};
const read = (v) => (stamp(v) ? text(v) : "");
const cut = (v, n) => text(v).slice(0, n);
const json = (v) => JSON.stringify(v ?? []);
const parse = (v, d = []) => {
  try {
    return text(v) ? JSON.parse(v) : d;
  } catch {
    return d;
  }
};
const pad = (n, w) => String(n).padStart(w, "0");
const refused = (what, res) =>
  new DomainError(`SAP ${res.status === 502 ? "could not be reached, so" : "refused"} ${what}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);

/* ---- LAS objects -> SAP rows ---- */
export const dayRow = (d) => ({ date_key: d.date, status: cut(d.status, 12), run_id: cut(d.runId, 30), captured_at: stamp(d.capturedAt), reason: cut(d.reason, 500), errors: json(d.errors) });
export const facilityRow = (dateKey, s) => ({
  date_key: dateKey,
  facility_key: cut(s.facilityKey, 30),
  facility_id: cut(s.facilityId, 20),
  sanction_no: cut(s.sanctionNo, 13),
  company_code: cut(s.companyCode, 4),
  sr_no: cut(s.srNo, 10),
  customer_no: cut(s.customerNo, 10),
  customer_name: cut(s.customerName, 200),
  application_id: cut(s.applicationId, 20),
  sanction_amount: num(s.sanctionAmount),
  outstanding: num(s.outstanding),
  updated_max_loan: num(s.updatedMaxLoan),
  current_ltv: num(s.currentLtv),
  complete: !!s.complete,
  reason: cut(s.reason, 500),
});
export const lineRow = (dateKey, facilityKey, l, i) => ({
  date_key: dateKey,
  facility_key: cut(facilityKey, 30),
  seq: pad(i + 1, 4),
  class_id: cut(l.classId, 40),
  isin: cut(l.isin, 12),
  quantity: num(l.quantity),
  price: num(l.price),
  ltv: num(l.ltv),
  max_loan: num(l.maxLoan),
  price_date: date(l.priceDate),
  valued_at: stamp(l.valuedAt),
});
export const alertRow = (a) => ({
  alert_id: cut(a.id, 20),
  kind: cut(a.kind, 10),
  breach_key: cut(a.key, 60),
  facility_key: cut(a.facilityKey, 30),
  facility_id: cut(a.facilityId, 20),
  sanction_no: cut(a.sanctionNo, 13),
  company_code: cut(a.companyCode, 4),
  sr_no: cut(a.srNo, 10),
  customer_no: cut(a.customerNo, 10),
  customer_name: cut(a.customerName, 200),
  sanction_amount: num(a.sanctionAmount),
  outstanding: num(a.outstanding),
  current_ltv: num(a.currentLtv),
  consecutive_days: Number.isInteger(a.consecutiveDays) ? a.consecutiveDays : 0,
  window_start: date(a.windowStart),
  window_end: date(a.windowEnd),
  raised_on: date(a.raisedOn),
  raised_at: stamp(a.raisedAt),
  run_id: cut(a.runId, 30),
  raised_by_user: cut(a.by, 100),
  status: ALERT_CODE[a.status] || cut(a.status, 20),
});
const alertHead = (r) => {
  const { local_last_changed_at, ...rest } = r;
  return rest;
};
export const alertDayRow = (alertId, w, i) => ({
  alert_id: cut(alertId, 20),
  seq: pad(i + 1, 3),
  window_date: date(w.date),
  sanction_amount: num(w.sanctionAmount),
  outstanding: num(w.outstanding),
  updated_max_loan: num(w.updatedMaxLoan),
  current_ltv: num(w.currentLtv),
});
export const attemptRow = (alertId, x) => ({
  alert_id: cut(alertId, 20),
  attempt_id: cut(x.id, 8),
  attempt_at: stamp(x.at),
  attempt_date: date(x.date),
  run_id: cut(x.runId, 30),
  recipient: cut(x.recipient, 241),
  status: cut(x.status, 30),
  message_id: cut(x.messageId, 255),
  reason: cut(x.reason, 500),
  error_text: cut(x.error, 500),
  portal_result: x.portal ? cut(JSON.stringify(x.portal), 255) : "",
});
export const runRow = (r) => ({
  run_id: cut(r.runId, 30),
  run_date: date(r.date),
  run_trigger: cut(r.trigger, 12),
  run_by_user: cut(r.by, 100),
  started_at: stamp(r.startedAt),
  finished_at: stamp(r.finishedAt),
  captured: cut(r.captured, 12),
  status: r.finishedAt ? "finished" : "",
  errors: json(r.errors),
});
export const runItemRows = (r) => [
  ...(r.results || []).map((x, i) => ({
    run_id: cut(r.runId, 30),
    item_kind: "result",
    seq: pad(i + 1, 5),
    facility_key: cut(x.facilityKey, 30),
    facility_id: cut(x.facilityId, 20),
    sanction_amount: num(x.sanctionAmount),
    outstanding: num(x.outstanding),
    updated_max_loan: num(x.updatedMaxLoan),
    due: !!x.due,
    reason: cut(x.reason, 500),
    alert_id: cut(x.alertId, 20),
    raised: !!x.raised,
    status: "",
    recipient: "",
    error_text: cut(x.error, 500),
  })),
  ...(r.sent || []).map((x, i) => ({
    run_id: cut(r.runId, 30),
    item_kind: "sent",
    seq: pad(i + 1, 5),
    facility_key: "",
    facility_id: cut(x.facilityId, 20),
    sanction_amount: null,
    outstanding: null,
    updated_max_loan: null,
    due: false,
    reason: cut(x.reason, 500),
    alert_id: cut(x.alertId, 20),
    raised: false,
    status: cut(x.status, 30),
    recipient: cut(x.recipient, 241),
    error_text: "",
  })),
];

/* ---- SAP rows -> LAS objects ---- */
const snapshotOf = (f) => ({
  facilityKey: text(f.facility_key),
  facilityId: text(f.facility_id),
  sanctionNo: text(f.sanction_no),
  companyCode: text(f.company_code),
  srNo: text(f.sr_no),
  customerNo: text(f.customer_no),
  customerName: text(f.customer_name),
  applicationId: text(f.application_id),
  sanctionAmount: num(f.sanction_amount),
  outstanding: num(f.outstanding),
  updatedMaxLoan: num(f.updated_max_loan),
  currentLtv: num(f.current_ltv),
  lines: [],
  complete: !!f.complete,
  reason: text(f.reason),
});
const attemptOf = (x) => ({
  id: text(x.attempt_id),
  at: read(x.attempt_at),
  date: text(x.attempt_date),
  runId: text(x.run_id),
  recipient: text(x.recipient),
  status: text(x.status),
  messageId: text(x.message_id),
  reason: text(x.reason),
  error: text(x.error_text),
  ...(text(x.portal_result) && { portal: parse(x.portal_result, null) }),
});
function alertOf(a, days, attempts) {
  const kind = text(a.kind);
  return {
    id: text(a.alert_id),
    ...(kind && { kind }),
    ...(kind === "sameDay" && { sameDay: true }),
    ...(text(a.breach_key) && { key: text(a.breach_key) }),
    facilityKey: text(a.facility_key),
    facilityId: text(a.facility_id),
    sanctionNo: text(a.sanction_no),
    companyCode: text(a.company_code),
    srNo: text(a.sr_no),
    customerNo: text(a.customer_no),
    customerName: text(a.customer_name),
    sanctionAmount: num(a.sanction_amount),
    outstanding: num(a.outstanding),
    currentLtv: num(a.current_ltv),
    ...(kind !== "sameDay" && { consecutiveDays: Number(a.consecutive_days) || 0 }),
    windowStart: text(a.window_start),
    windowEnd: text(a.window_end),
    window: days
      .sort((x, y) => text(x.seq).localeCompare(text(y.seq)))
      .map((w) => ({ date: text(w.window_date), sanctionAmount: num(w.sanction_amount), outstanding: num(w.outstanding), updatedMaxLoan: num(w.updated_max_loan), currentLtv: num(w.current_ltv) })),
    raisedOn: text(a.raised_on),
    raisedAt: read(a.raised_at),
    runId: text(a.run_id),
    ...(text(a.raised_by_user) && { by: text(a.raised_by_user) }),
    status: ALERT_LABEL[text(a.status)] || text(a.status),
    attempts: attempts.map(attemptOf).sort((x, y) => y.at.localeCompare(x.at)),
  };
}
const group = (rows, key) => {
  const by = new Map();
  for (const r of rows) by.set(key(r), [...(by.get(key(r)) || []), r]);
  return by;
};

/* Runs fn over items, BATCH at a time; the first failure is thrown once the batch settles. */
const BATCH = 8;
async function inBatches(items, fn) {
  for (let i = 0; i < items.length; i += BATCH) {
    const done = await Promise.allSettled(items.slice(i, i + BATCH).map(fn));
    const failed = done.find((x) => x.status === "rejected");
    if (failed) throw failed.reason;
  }
}

/* What has already been written: per entity a fingerprint of its head, and the child keys written. */
const fingerprint = (o) => JSON.stringify(o);

export function sapLimitStore(deps = {}) {
  const service = () => (deps.service || (() => sapService("lasMon")))();
  const request = deps.request || sapRequest;
  const all = deps.readAll || readAll;
  const known = { days: new Map(), facilities: new Set(), alerts: new Map(), attempts: new Set(), runs: new Set() };

  const send = async (method, path, body, what) => {
    const res = await request(service(), method, path, "", body, method === "POST" ? undefined : { "If-Match": "*" });
    if (!ok(res)) throw refused(what, res);
    return res;
  };
  // SAP refuses null for a decimal (or date) on create: an unknown value is left out, and SAP keeps its initial value (0, no date).
  const post = (set, body, what) => send("POST", set, Object.fromEntries(Object.entries(body).filter(([, v]) => v !== null)), what);
  const patch = (path, body, what) => send("PATCH", path, Object.fromEntries(Object.entries(body).filter(([, v]) => v !== null)), what);

  async function load() {
    const svc = service();
    const since = new Date(Date.now() - DAYS_KEPT * 86400000).toISOString().slice(0, 10);
    const sinceFilter = `$filter=${encodeURIComponent(`date_key ge ${since}`)}`;
    const [dayRows, facRows, alertRows, dayWin, attemptRows, runRows, sentRows] = await Promise.all([
      all(svc, "LasEodDay", sinceFilter, "limit monitoring days"),
      all(svc, "LasEodFacility", sinceFilter, "limit monitoring snapshots"),
      all(svc, "LasLimitAlert", "", "limit alerts"),
      all(svc, "LasLimitAlertDay", "", "limit alert windows"),
      all(svc, "LasLimitAlertAttempt", "", "limit alert attempts"),
      all(svc, "LasLimitRun", `$filter=${encodeURIComponent(`run_id ne '${LOCK_ID}'`)}`, "limit monitoring runs"),
      all(svc, "LasLimitRunItem", `$filter=${encodeURIComponent("item_kind eq 'sent'")}`, "limit monitoring run items"),
    ]);
    const facs = group(facRows, (f) => text(f.date_key));
    const days = dayRows
      .map((d) => ({
        date: text(d.date_key),
        status: text(d.status),
        runId: text(d.run_id),
        capturedAt: read(d.captured_at),
        snapshots: Object.fromEntries((facs.get(text(d.date_key)) || []).map((f) => [text(f.facility_key), snapshotOf(f)])),
        errors: parse(d.errors),
        reason: text(d.reason),
      }))
      .sort((a, b) => b.date.localeCompare(a.date));
    const wins = group(dayWin, (w) => text(w.alert_id));
    const tries = group(attemptRows, (x) => text(x.alert_id));
    const alerts = alertRows
      .map((a) => alertOf(a, wins.get(text(a.alert_id)) || [], tries.get(text(a.alert_id)) || []))
      .sort((a, b) => b.raisedAt.localeCompare(a.raisedAt));
    const sent = group(sentRows, (x) => text(x.run_id));
    const runs = runRows
      .map((r) => ({
        runId: text(r.run_id),
        date: text(r.run_date),
        trigger: text(r.run_trigger),
        by: text(r.run_by_user),
        startedAt: read(r.started_at),
        finishedAt: read(r.finished_at),
        captured: text(r.captured),
        results: [],
        sent: (sent.get(text(r.run_id)) || [])
          .sort((x, y) => text(x.seq).localeCompare(text(y.seq)))
          .map((x) => ({ alertId: text(x.alert_id), facilityId: text(x.facility_id), status: text(x.status), recipient: text(x.recipient), reason: text(x.reason) })),
        errors: parse(r.errors),
      }))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, RUNS_KEPT);
    for (const d of days) {
      known.days.set(d.date, fingerprint(dayRow(d)));
      for (const k of Object.keys(d.snapshots)) known.facilities.add(`${d.date}|${k}`);
    }
    for (const a of alerts) {
      known.alerts.set(a.id, fingerprint(alertHead(alertRow(a))));
      for (const x of a.attempts) known.attempts.add(`${a.id}|${x.id}`);
    }
    for (const r of runs) known.runs.add(r.runId);
    return { days, alerts, runs };
  }

  /* Writes what changed since load (or the last save). A day, an alert and a run are written whole the first time; afterwards only a changed
     head is PATCHed, and only new snapshots and attempts are created (they never change). */
  async function save(data) {
    for (const d of data.days || []) {
      const row = dayRow(d);
      const fp = fingerprint(row);
      if (!known.days.has(d.date)) await post("LasEodDay", row, `the limit monitoring day ${d.date}`);
      else if (known.days.get(d.date) !== fp) {
        const { date_key, ...rest } = row;
        await patch(`LasEodDay(date_key=${d.date})`, rest, `the limit monitoring day ${d.date}`);
      }
      known.days.set(d.date, fp);
      // A day's new snapshots, a few at a time (a day holds one per facility); each snapshot's lines together.
      const fresh = Object.entries(d.snapshots || {}).filter(([k]) => !known.facilities.has(`${d.date}|${k}`));
      await inBatches(fresh, async ([k, s]) => {
        await post("LasEodFacility", facilityRow(d.date, { ...s, facilityKey: k }), `the snapshot of facility ${k} on ${d.date}`);
        await Promise.all((s.lines || []).map((l, i) => post("LasEodLine", lineRow(d.date, k, l, i), `a collateral line of facility ${k} on ${d.date}`)));
        known.facilities.add(`${d.date}|${k}`);
      });
    }
    for (const a of data.alerts || []) {
      const head = alertHead(alertRow(a));
      const fp = fingerprint(head);
      if (!known.alerts.has(a.id)) {
        await post("LasLimitAlert", head, `limit alert ${a.id}`);
        await Promise.all((a.window || []).map((w, i) => post("LasLimitAlertDay", alertDayRow(a.id, w, i), `the window of limit alert ${a.id}`)));
      } else if (known.alerts.get(a.id) !== fp) {
        const { alert_id, ...rest } = head;
        await patch(`LasLimitAlert(alert_id='${quote(a.id)}')`, rest, `limit alert ${a.id}`);
      }
      known.alerts.set(a.id, fp);
      for (const x of a.attempts || []) {
        if (known.attempts.has(`${a.id}|${x.id}`)) continue;
        await post("LasLimitAlertAttempt", attemptRow(a.id, x), `an attempt of limit alert ${a.id}`);
        known.attempts.add(`${a.id}|${x.id}`);
      }
    }
    for (const r of data.runs || []) {
      if (known.runs.has(r.runId)) continue;
      await post("LasLimitRun", runRow(r), `limit monitoring run ${r.runId}`);
      await inBatches(runItemRows(r), (item) => post("LasLimitRunItem", item, `a line of limit monitoring run ${r.runId}`));
      known.runs.add(r.runId);
    }
  }

  /* The run lock: { release } once held; a 409 naming the holder otherwise. */
  async function lock({ owner = "", staleMs = 3600000, now = Date.now } = {}) {
    const path = `LasLimitRun(run_id='${LOCK_ID}')`;
    const row = () => ({ run_id: LOCK_ID, run_trigger: "lock", run_by_user: cut(owner, 100), started_at: new Date(now()).toISOString(), status: "running", errors: "[]" });
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await request(service(), "POST", "LasLimitRun", "", row());
      if (ok(res)) return { release: () => request(service(), "DELETE", path, "", undefined, { "If-Match": "*" }).catch(() => {}) };
      const held = await request(service(), "GET", path);
      if (held.status === 404 && attempt === 0) continue; // released meanwhile
      if (!ok(held)) throw refused("the limit monitoring lock", res);
      const since = Date.parse(held.body?.started_at) || 0;
      if (attempt === 0 && now() - since > staleMs) {
        await request(service(), "DELETE", path, "", undefined, { "If-Match": "*" });
        continue;
      }
      throw new DomainError(`A limit monitoring run is already under way (${text(held.body?.run_by_user) || "another run"}), started ${read(held.body?.started_at) || "moments ago"}. Wait for it to finish.`, 409);
    }
    throw new DomainError("A limit monitoring run is already under way. Wait for it to finish.", 409);
  }

  return { load, save, lock };
}

/* The same store over an object in memory (the tests; never written anywhere). */
export function memoryLimitStore(initial = {}) {
  let data = structuredClone({ days: [], alerts: [], runs: [], ...initial });
  let held = null;
  return {
    load: async () => structuredClone(data),
    save: async (next) => {
      data = structuredClone(next);
    },
    lock: async ({ owner = "" } = {}) => {
      if (held) throw new DomainError(`A limit monitoring run is already under way (${held}). Wait for it to finish.`, 409);
      held = owner;
      return { release: async () => (held = null) };
    },
    data: () => structuredClone(data),
  };
}
