/*
 * Collateral (shortfall) monitoring's store in SAP (ZFS_SD_LASMON, service "lasMon") instead of data/collateral-monitoring.json (AGENTS.md).
 * The run (integrations/collateral-monitor.mjs) keeps working on one object { events, runs, audit }; this module loads it from SAP and writes
 * back only what changed since it was loaded or last saved. Sets (properties as read from the live $metadata on 2026-12-04):
 *
 *   LasShortfallEvent     key company_code + event_id: the event head (figures, notice state, recipient, resolution)
 *   LasShortfallDrawdown  key event_id + seq          the event's drawdowns   (rewritten when they change)
 *   LasShortfallLine      key event_id + line_no      its latest valued lines (rewritten when they change)
 *   LasShortfallHistory   key event_id + seq          one row per run that looked at it (seq 1 = the oldest; never changed)
 *   LasShortfallNotice    key event_id + notice_id    each notice attempt (never changed)
 *   LasCollRun            key run_id: the run, its counts as cnt_* columns
 *   LasCollRunItem        key run_id + seq: the run's results (item_kind "result") and errors (item_kind "error")
 *   LasMonAudit           T075, create only: the audit entries (process_kind COLLATERAL); not read back (nothing reads them)
 *
 * One run at a time: a LasCollRun row with the fixed id LOCK_ID, created at the start and deleted at the end (a key that exists cannot be
 * created twice); a lock older than staleMs is taken over. SAP refuses null for a decimal or a date: unknown amounts are written as 0, and a
 * history row keeps has_money (false: its amounts were unknown, read back as null).
 *
 *   sapCollateralStore(deps)     { load(), save(data), lock({ owner, staleMs, now }) }
 *   memoryCollateralStore(data)  the same over an object (the tests)
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { sapService } from "./customer.mjs";
import { readAll } from "./security-class.mjs";

export const LOCK_ID = "LOCK-COLL-MONITOR";
const RUNS_KEPT = 200;
const BATCH = 8;

const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v ?? "").replace(/'/g, "''");
const ok = (res) => res.status >= 200 && res.status < 300;
const known = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
const num = (v) => (known(v) ? Number(v) : null);
const num0 = (v) => (known(v) ? Number(v) : 0);
const int = (v) => (Number.isInteger(Number(v)) ? Number(v) : 0);
const date = (v) => (/^\d{4}-\d{2}-\d{2}/.test(text(v)) ? text(v).slice(0, 10) : null);
const stamp = (v) => {
  const t = text(v);
  return !t || /^0001-01-01|^0000/.test(t) ? null : t;
};
const read = (v) => (stamp(v) ? text(v) : "");
const cut = (v, n) => text(v).slice(0, n);
const pad = (n, w) => String(n).padStart(w, "0");
const fingerprint = (o) => JSON.stringify(o);
const refused = (what, res) =>
  new DomainError(`SAP ${res.status === 502 ? "could not be reached, so" : "refused"} ${what}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);

async function inBatches(items, fn) {
  for (let i = 0; i < items.length; i += BATCH) {
    const done = await Promise.allSettled(items.slice(i, i + BATCH).map(fn));
    const failed = done.find((x) => x.status === "rejected");
    if (failed) throw failed.reason;
  }
}

/* ---- LAS objects -> SAP rows ---- */
export const eventRow = (e) => ({
  company_code: cut(e.companyCode, 4),
  event_id: cut(e.id, 30),
  loan_key: cut(e.loanKey, 20),
  sr_no: cut(e.srNo, 10),
  sanction_no: cut(e.sanctionNo, 13),
  customer_no: cut(e.customerNo, 10),
  customer_name: cut(e.customerName, 200),
  opened_on: date(e.openedOn),
  opened_at: stamp(e.openedAt),
  opened_run_id: cut(e.openedRunId, 30),
  status: cut(e.status, 20),
  initial_notified_at: stamp(e.initialNotifiedAt),
  last_notified_at: stamp(e.lastNotifiedAt),
  last_notified_on: date(e.lastNotifiedOn),
  notified_shortfall: num0(e.notifiedShortfall),
  shortfall: num0(e.shortfall),
  outstanding: num0(e.outstanding),
  outstanding_principal: num0(e.outstandingPrincipal),
  current_value: num0(e.currentValue),
  eligible_value: num0(e.eligibleValue),
  valuation_date: date(e.valuationDate),
  monitoring_date: date(e.monitoringDate),
  last_run_id: cut(e.lastRunId, 30),
  pledging_status: cut(e.pledgingStatus, 40),
  resolved_at: stamp(e.resolvedAt),
  resolved_on: date(e.resolvedOn),
  resolution: cut(e.resolution, 60),
  recipient_email: cut(e.recipient?.email, 241),
  recipient_source: cut(e.recipient?.source, 60),
  recipient_checked_at: stamp(e.recipient?.checkedAt),
  email_issue: cut(e.emailIssue, 255),
  failure: text(e.failure),
});
export const drawdownRow = (eventId, d, i) => ({ event_id: cut(eventId, 30), seq: pad(i + 1, 4), sr_no: cut(d.srNo, 10), deal: cut(d.deal, 20), status: cut(d.status, 30) });
export const lineRow = (eventId, l, i) => ({
  event_id: cut(eventId, 30),
  line_no: pad(i + 1, 4),
  tpi_line_no: cut(l.lineNo, 10),
  security: cut(l.security, 40),
  name: cut(l.name, 200),
  isin: cut(l.isin, 12),
  quantity: num0(l.quantity),
  price: num0(l.price),
  price_time: cut(l.priceTime, 30),
  price_time_ist: cut(l.priceTimeIst, 30),
  price_date: date(l.priceDate),
  ltv_percent: num0(l.ltvPercent),
  ltv_source: cut(l.ltvSource, 20),
  line_value: num0(l.value),
  eligible: num0(l.eligible),
});
export const historyRow = (eventId, h, seq) => ({
  event_id: cut(eventId, 30),
  seq: pad(seq, 5),
  run_id: cut(h.runId, 30),
  run_date: date(h.date),
  run_at: stamp(h.at),
  complete: !!h.complete,
  has_money: known(h.outstanding) || known(h.eligibleValue) || known(h.shortfall),
  outstanding: num0(h.outstanding),
  outstanding_principal: num0(h.outstandingPrincipal),
  current_value: num0(h.currentValue),
  eligible_value: num0(h.eligibleValue),
  shortfall: num0(h.shortfall),
  shortfall_change: num0(h.change),
  valuation_date: date(h.valuationDate),
  note: cut(h.note, 255),
  failure: text(h.failure),
});
export const noticeRow = (eventId, n) => ({
  event_id: cut(eventId, 30),
  notice_id: cut(n.id, 8),
  notice_type: cut(n.type, 12),
  recipient: cut(n.recipient, 241),
  attempt_at: stamp(n.attemptAt),
  monitoring_date: date(n.monitoringDate),
  run_id: cut(n.runId, 30),
  shortfall: num0(n.shortfall),
  status: cut(n.status, 30),
  message_id: cut(n.messageId, 255),
  reason: cut(n.reason, 500),
  error_text: cut(n.error, 500),
  portal_result: n.portal ? cut(JSON.stringify(n.portal), 255) : "",
});
const COUNTS = { loans: "cnt_loans", sufficient: "cnt_sufficient", shortfall: "cnt_shortfall", resolved: "cnt_resolved", failed: "cnt_failed", errors: "cnt_errors", accepted: "cnt_accepted", notSent: "cnt_not_sent", sendFailed: "cnt_send_failed" };
export const runRow = (r) => ({
  run_id: cut(r.runId, 30),
  date_key: date(r.dateKey),
  run_trigger: cut(r.trigger, 12),
  run_by_user: cut(r.by, 100),
  started_at: stamp(r.startedAt),
  finished_at: stamp(r.finishedAt),
  status: cut(r.status, 30),
  emails_enabled: !!r.emailsEnabled,
  ...Object.fromEntries(Object.entries(COUNTS).map(([k, col]) => [col, int(r.counts?.[k])])),
});
// A run's results, then its errors, each its own row (seq across both).
export const runItemRows = (r) => [
  ...(r.results || []).map((x) => ({
    item_kind: "result",
    loan_key: cut(x.loanKey, 20),
    sr_no: cut(x.srNo, 10),
    sanction_no: cut(x.sanctionNo, 13),
    customer_no: cut(x.customerNo, 10),
    customer_name: cut(x.customerName, 200),
    outcome: cut(x.outcome, 20),
    event_id: cut(x.eventId, 30),
    outstanding: num0(x.outstanding),
    eligible_value: num0(x.eligibleValue),
    shortfall: num0(x.shortfall),
    notice_type: cut(x.notice?.type, 12),
    notice_status: cut(x.notice?.status, 30),
    error_text: text(x.error),
    // Not a column: whether the amounts were known (read back as null otherwise).
    _money: known(x.eligibleValue),
  })),
  ...(r.errors || []).map((m) => ({ item_kind: "error", error_text: text(m) })),
].map(({ _money, ...row }, i) => ({ run_id: cut(r.runId, 30), seq: pad(i + 1, 6), ...row }));
export const auditRow = (a) => ({
  audit_id: cut(a.id, 40),
  event_at: stamp(a.at),
  actor: cut(a.actor, 100),
  process_kind: "COLLATERAL",
  action: cut(a.action, 40),
  entity_type: /^CSR-/.test(text(a.entity)) ? "RUN" : /^CSF-/.test(text(a.entity)) ? "EVENT" : "",
  entity_key: cut(a.entity, 60),
  outcome: "",
  run_id: /^CSR-/.test(text(a.entity)) ? cut(a.entity, 30) : "",
  detail: text(a.detail),
});

/* ---- SAP rows -> LAS objects ---- */
const bySeq = (rows, key = "seq") => rows.sort((a, b) => text(a[key]).localeCompare(text(b[key])));
const group = (rows, key) => {
  const by = new Map();
  for (const r of rows) by.set(key(r), [...(by.get(key(r)) || []), r]);
  return by;
};
const lineOf = (l) => ({
  lineNo: text(l.tpi_line_no),
  security: text(l.security),
  name: text(l.name),
  isin: text(l.isin),
  quantity: num(l.quantity),
  price: num(l.price),
  priceTime: text(l.price_time),
  priceTimeIst: text(l.price_time_ist),
  priceDate: text(l.price_date),
  ltvPercent: num(l.ltv_percent),
  ltvSource: text(l.ltv_source),
  value: num(l.line_value),
  eligible: num(l.eligible),
});
const historyOf = (h) => {
  const money = !!h.has_money;
  const m = (v) => (money ? num(v) : null);
  return {
    runId: text(h.run_id),
    date: text(h.run_date),
    at: read(h.run_at),
    complete: !!h.complete,
    outstanding: m(h.outstanding),
    outstandingPrincipal: m(h.outstanding_principal),
    currentValue: m(h.current_value),
    eligibleValue: m(h.eligible_value),
    shortfall: m(h.shortfall),
    change: m(h.shortfall_change),
    valuationDate: text(h.valuation_date),
    ...(text(h.note) && { note: text(h.note) }),
    failure: text(h.failure),
  };
};
const noticeOf = (n) => ({
  id: text(n.notice_id),
  type: text(n.notice_type),
  recipient: text(n.recipient),
  attemptAt: read(n.attempt_at),
  monitoringDate: text(n.monitoring_date),
  runId: text(n.run_id),
  shortfall: num(n.shortfall),
  status: text(n.status),
  messageId: text(n.message_id),
  reason: text(n.reason),
  error: text(n.error_text),
  ...(text(n.portal_result) && { portal: (() => { try { return JSON.parse(n.portal_result); } catch { return null; } })() }),
});
function eventOf(e, kids) {
  const failed = text(e.status) === "Monitoring Failed" && !text(e.valuation_date);
  const m = (v) => (failed ? null : num(v));
  return {
    id: text(e.event_id),
    loanKey: text(e.loan_key),
    companyCode: text(e.company_code),
    srNo: text(e.sr_no),
    openedOn: text(e.opened_on),
    openedAt: read(e.opened_at),
    openedRunId: text(e.opened_run_id),
    status: text(e.status),
    initialNotifiedAt: read(e.initial_notified_at),
    lastNotifiedAt: read(e.last_notified_at),
    lastNotifiedOn: text(e.last_notified_on),
    notifiedShortfall: read(e.last_notified_at) ? num(e.notified_shortfall) : null,
    resolvedAt: read(e.resolved_at),
    resolvedOn: text(e.resolved_on),
    resolution: text(e.resolution),
    recipient: text(e.recipient_email) || text(e.recipient_source) ? { email: text(e.recipient_email), source: text(e.recipient_source), checkedAt: read(e.recipient_checked_at) } : null,
    notifications: kids.notices.map(noticeOf).sort((a, b) => b.attemptAt.localeCompare(a.attemptAt)),
    history: bySeq(kids.history).reverse().map(historyOf),
    customerNo: text(e.customer_no),
    customerName: text(e.customer_name),
    sanctionNo: text(e.sanction_no),
    drawdowns: bySeq(kids.drawdowns).map((d) => ({ srNo: text(d.sr_no), deal: text(d.deal), status: text(d.status) })),
    outstanding: m(e.outstanding),
    outstandingPrincipal: m(e.outstanding_principal),
    currentValue: m(e.current_value),
    eligibleValue: m(e.eligible_value),
    shortfall: m(e.shortfall),
    valuationDate: text(e.valuation_date),
    monitoringDate: text(e.monitoring_date),
    lastRunId: text(e.last_run_id),
    pledgingStatus: text(e.pledging_status),
    failure: text(e.failure),
    lines: bySeq(kids.lines, "line_no").map(lineOf),
    emailIssue: text(e.email_issue),
  };
}
const resultOf = (x) => {
  const money = text(x.outcome) !== "Error" && !(text(x.outcome) === "Monitoring Failed" && !Number(x.eligible_value));
  return {
    loanKey: text(x.loan_key),
    srNo: text(x.sr_no),
    sanctionNo: text(x.sanction_no),
    customerNo: text(x.customer_no),
    customerName: text(x.customer_name),
    outstanding: money ? num(x.outstanding) : null,
    eligibleValue: money ? num(x.eligible_value) : null,
    shortfall: money ? num(x.shortfall) : null,
    outcome: text(x.outcome),
    ...(text(x.event_id) && { eventId: text(x.event_id) }),
    ...(text(x.notice_type) && { notice: { type: text(x.notice_type), status: text(x.notice_status) } }),
    ...(text(x.error_text) && { error: text(x.error_text) }),
  };
};

export function sapCollateralStore(deps = {}) {
  const service = () => (deps.service || (() => sapService("lasMon")))();
  const request = deps.request || sapRequest;
  const all = deps.readAll || readAll;
  // What SAP holds, as written or loaded: heads by fingerprint, children by key.
  const held = { events: new Map(), drawdowns: new Map(), lines: new Map(), history: new Map(), notices: new Set(), runs: new Map(), items: new Map(), audit: new Set() };

  // SAP refuses null for a decimal or a date: an unknown value is left out of the row.
  const clean = (body) => Object.fromEntries(Object.entries(body).filter(([, v]) => v !== null));
  const send = async (method, path, body, what) => {
    const res = await request(service(), method, path, "", body === undefined ? undefined : clean(body), method === "POST" ? undefined : { "If-Match": "*" });
    if (!ok(res)) throw refused(what, res);
  };
  const eventPath = (e) => `LasShortfallEvent(company_code='${quote(e.companyCode)}',event_id='${quote(e.id)}')`;
  const keyless = (row, keys) => Object.fromEntries(Object.entries(row).filter(([k]) => !keys.includes(k)));

  /* A child list rewritten in place: changed rows PATCHed, new ones created, rows past the new end deleted. */
  async function syncList(map, id, rows, set, keyCol, pathOf, what) {
    const before = map.get(id) || [];
    const after = rows.map(fingerprint);
    await Promise.all(
      rows.map((row, i) => {
        if (i >= before.length) return send("POST", set, row, what);
        if (before[i] !== after[i]) return send("PATCH", pathOf(row[keyCol]), keyless(row, ["event_id", keyCol]), what);
        return null;
      }),
    );
    for (let i = rows.length; i < before.length; i++) await send("DELETE", pathOf(pad(i + 1, 4)), undefined, what);
    map.set(id, after);
  }

  async function load() {
    const svc = service();
    const notLock = `$filter=${encodeURIComponent(`run_id ne '${LOCK_ID}'`)}`;
    const [heads, dds, lines, hist, notices, runs, items] = await Promise.all([
      all(svc, "LasShortfallEvent", "", "shortfall events"),
      all(svc, "LasShortfallDrawdown", "", "shortfall event drawdowns"),
      all(svc, "LasShortfallLine", "", "shortfall event lines"),
      all(svc, "LasShortfallHistory", "", "shortfall event history"),
      all(svc, "LasShortfallNotice", "", "shortfall notices"),
      all(svc, "LasCollRun", notLock, "collateral monitoring runs"),
      all(svc, "LasCollRunItem", "", "collateral monitoring run lines"),
    ]);
    const kid = (rows) => group(rows, (r) => text(r.event_id));
    const [gd, gl, gh, gn] = [kid(dds), kid(lines), kid(hist), kid(notices)];
    const events = heads
      .map((h) => eventOf(h, { drawdowns: gd.get(text(h.event_id)) || [], lines: gl.get(text(h.event_id)) || [], history: gh.get(text(h.event_id)) || [], notices: gn.get(text(h.event_id)) || [] }))
      .sort((a, b) => b.openedAt.localeCompare(a.openedAt));
    const gi = group(items, (r) => text(r.run_id));
    const runList = runs
      .map((r) => {
        const its = bySeq(gi.get(text(r.run_id)) || []);
        return {
          runId: text(r.run_id),
          dateKey: text(r.date_key),
          trigger: text(r.run_trigger),
          by: text(r.run_by_user),
          startedAt: read(r.started_at),
          finishedAt: read(r.finished_at),
          status: text(r.status),
          emailsEnabled: !!r.emails_enabled,
          counts: Number(r.cnt_loans) || its.length ? Object.fromEntries(Object.entries(COUNTS).map(([k, col]) => [k, Number(r[col]) || 0])) : {},
          results: its.filter((x) => text(x.item_kind) === "result").map(resultOf),
          errors: its.filter((x) => text(x.item_kind) === "error").map((x) => text(x.error_text)),
        };
      })
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, RUNS_KEPT);
    for (const e of events) remember(e);
    for (const r of runList) {
      held.runs.set(r.runId, fingerprint(runRow(r)));
      held.items.set(r.runId, runItemRows(r).length);
    }
    // The audit is written only: entries made from here on are new.
    return { events, runs: runList, audit: [] };
  }
  function remember(e) {
    held.events.set(e.id, fingerprint(eventRow(e)));
    held.drawdowns.set(e.id, (e.drawdowns || []).map((d, i) => fingerprint(drawdownRow(e.id, d, i))));
    held.lines.set(e.id, (e.lines || []).map((l, i) => fingerprint(lineRow(e.id, l, i))));
    held.history.set(e.id, (e.history || []).length);
    for (const n of e.notifications || []) held.notices.add(`${e.id}|${n.id}`);
  }

  async function saveEvent(e) {
    const head = eventRow(e);
    const fp = fingerprint(head);
    const isNew = !held.events.has(e.id);
    if (isNew) await send("POST", "LasShortfallEvent", head, `shortfall event ${e.id}`);
    else if (held.events.get(e.id) !== fp) await send("PATCH", eventPath(e), keyless(head, ["company_code", "event_id"]), `shortfall event ${e.id}`);
    held.events.set(e.id, fp);
    await syncList(held.drawdowns, e.id, (e.drawdowns || []).map((d, i) => drawdownRow(e.id, d, i)), "LasShortfallDrawdown", "seq",
      (seq) => `LasShortfallDrawdown(event_id='${quote(e.id)}',seq='${seq}')`, `the drawdowns of shortfall event ${e.id}`);
    await syncList(held.lines, e.id, (e.lines || []).map((l, i) => lineRow(e.id, l, i)), "LasShortfallLine", "line_no",
      (no) => `LasShortfallLine(event_id='${quote(e.id)}',line_no='${no}')`, `the lines of shortfall event ${e.id}`);
    // History is newest first in LAS; seq 1 is the oldest, so new entries are the first ones.
    const hist = e.history || [];
    const had = held.history.get(e.id) || 0;
    await Promise.all(hist.slice(0, Math.max(0, hist.length - had)).map((h, i) => send("POST", "LasShortfallHistory", historyRow(e.id, h, hist.length - i), `the history of shortfall event ${e.id}`)));
    held.history.set(e.id, hist.length);
    for (const n of e.notifications || []) {
      if (held.notices.has(`${e.id}|${n.id}`)) continue;
      await send("POST", "LasShortfallNotice", noticeRow(e.id, n), `a notice of shortfall event ${e.id}`);
      held.notices.add(`${e.id}|${n.id}`);
    }
  }

  async function save(data) {
    await inBatches(data.events || [], saveEvent);
    for (const r of data.runs || []) {
      const row = runRow(r);
      const fp = fingerprint(row);
      if (!held.runs.has(r.runId)) await send("POST", "LasCollRun", row, `collateral monitoring run ${r.runId}`);
      else if (held.runs.get(r.runId) !== fp) await send("PATCH", `LasCollRun(run_id='${quote(r.runId)}')`, keyless(row, ["run_id"]), `collateral monitoring run ${r.runId}`);
      held.runs.set(r.runId, fp);
      // Results and errors are only ever added: the rows past those written.
      const rows = runItemRows(r);
      const had = held.items.get(r.runId) || 0;
      if (rows.length > had) await inBatches(rows.slice(had), (x) => send("POST", "LasCollRunItem", x, `a line of collateral monitoring run ${r.runId}`));
      held.items.set(r.runId, Math.max(had, rows.length));
    }
    for (const a of data.audit || []) {
      if (held.audit.has(a.id)) continue;
      await send("POST", "LasMonAudit", auditRow(a), `audit entry ${a.id}`);
      held.audit.add(a.id);
    }
  }

  /* The run lock: { release } once held; a 409 naming the holder otherwise. */
  async function lock({ owner = "", staleMs = 3600000, now = Date.now } = {}) {
    const path = `LasCollRun(run_id='${LOCK_ID}')`;
    const row = () => ({ run_id: LOCK_ID, run_trigger: "lock", run_by_user: cut(owner, 100), started_at: new Date(now()).toISOString(), status: "Lock" });
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await request(service(), "POST", "LasCollRun", "", row());
      if (ok(res)) return { release: () => request(service(), "DELETE", path, "", undefined, { "If-Match": "*" }).catch(() => {}) };
      const got = await request(service(), "GET", path);
      if (got.status === 404 && attempt === 0) continue;
      if (!ok(got)) throw refused("the collateral monitoring lock", res);
      if (attempt === 0 && now() - (Date.parse(got.body?.started_at) || 0) > staleMs) {
        await request(service(), "DELETE", path, "", undefined, { "If-Match": "*" });
        continue;
      }
      throw new DomainError(`A collateral monitoring run is already under way (${text(got.body?.run_by_user) || "another run"}), started ${read(got.body?.started_at) || "moments ago"}. Wait for it to finish.`, 409);
    }
    throw new DomainError("A collateral monitoring run is already under way. Wait for it to finish.", 409);
  }

  return { load, save, lock, remember };
}

/* The same store over an object in memory (the tests; never written anywhere). */
export function memoryCollateralStore(initial = {}) {
  let data = structuredClone({ events: [], runs: [], audit: [], ...initial });
  let holder = null;
  return {
    load: async () => structuredClone(data),
    save: async (next) => {
      data = structuredClone(next);
    },
    lock: async ({ owner = "" } = {}) => {
      if (holder) throw new DomainError(`A collateral monitoring run is already under way (${holder}). Wait for it to finish.`, 409);
      holder = owner;
      return { release: async () => (holder = null) };
    },
    data: () => structuredClone(data),
  };
}
