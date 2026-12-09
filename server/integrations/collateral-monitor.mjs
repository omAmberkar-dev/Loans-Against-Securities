/*
 * Daily collateral shortfall monitoring, the run (human, 2026-11-03). For every active LAS loan
 * (an approved sanction with an approved drawdown that still owes something, or an open event):
 * the exposure, its TPI-pledged securities at FSDB's price, the eligible value and the shortfall
 * (services/collateral-monitoring.mjs has the rules and the formulas), the event kept in the
 * monitor's store in SAP (ZFS_SD_LASMON, sap/collateral-monitoring.mjs; the audit in T075), and the customer emailed.
 *
 *   SAP      the workspace (loadWorkspace: sanctions with their T003 lines, drawdowns, the
 *            collateral master) and every T008 due, turned into the schedule by financeOf
 *            (customer-finance.mjs): the same figures as the portal's "outstanding". Read only.
 *            Unreadable: the run fails as a whole and nothing changes
 *   TPI      the pledging list, read fresh once (tpi-pledging.mjs). Unreadable: every loan is
 *            Monitoring Failed, never a shortfall
 *   FSDB     one fsdbRates call for every ISIN (fsdb-rates.mjs: one symbol=all answer per IST
 *            day). Unreadable, or no price for an ISIN: that loan is Monitoring Failed
 *   email    the customer's registered address: SAP's business partner default email
 *            (bp-details.mjs), the one LAS's customer creation writes and the approval notices
 *            use. No fallback address: none valid, the event is flagged and nothing is sent
 *
 * Customer emails go out only while COLLATERAL_MONITOR_EMAILS is "on" (off by default); until
 * then each notice is recorded "Not sent" with that reason, and is still owed: the Initial notice
 * goes on the first run after it is switched on. A notice is "Accepted by mail server" (with its
 * message id) or "Failed" (tried again on the next run or Run now); never "delivered".
 *
 * One run at a time (the store's lock: a lock row in SAP, across the server and the CLI). The scheduled run and the
 * CLI skip a day that already has a completed run (the date key); Run now runs again, and sends
 * only what is still owed. Each loan is in its own try/catch, and the store is saved after each,
 * so an email accepted is never forgotten by a run that fails later.
 *
 * It never sells securities, starts a repayment, or changes a sanction, drawdown or facility.
 */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { audit } from "../services/ledger.mjs";
import { DomainError } from "../services/errors.mjs";
import {
  DELIVERY,
  EMAILS_OFF,
  EVENT_STATUS,
  configGaps,
  isinsOf,
  loansOf,
  monitoringConfig,
  noticeDue,
  observe,
  openEvent,
  recordNotice,
  validEmail,
  valueLoan,
} from "../services/collateral-monitoring.mjs";
import { shortfallEmail, shortfallEmailMissing } from "../services/shortfall-email.mjs";
import { sapCollateralStore } from "./sap/collateral-monitoring.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";
import { bookFromSap, bookOfParts, readBook, withDrawdowns } from "./collateral-book.mjs";
import { dueRow, exposureOf, financeOf } from "./customer-finance.mjs";
import { fsdbRates, istDay } from "./fsdb-rates.mjs";
import { mailMode, sendMail, smtpConfigured } from "./mailer.mjs";
import { emailCopy, pushPortalNotice } from "./approval-mail.mjs";
import { readPledging } from "./tpi-pledging.mjs";
import { readCustomerDetails } from "./sap/bp-details.mjs";
import { ALLOCATION_SET, gstTypesOf, readFlowTypes } from "./sap/allocation.mjs";
import { sapService } from "./sap/customer.mjs";
import { readAll } from "./sap/security-class.mjs";
import { SYSTEM_ACTOR } from "../services/actors.mjs";

const configFile = () => process.env.COLLATERAL_MONITOR_CONFIG || new URL("../../config/collateral-monitoring.json", import.meta.url);
const text = (v) => String(v ?? "").trim();
const unpadded = (v) => text(v).replace(/^0+(?=\d)/, "");
const IST_MS = 5.5 * 3600 * 1000;
const istTime = (ms) => new Date(ms + IST_MS).toISOString().slice(11, 16);
const SYSTEM = SYSTEM_ACTOR;
export { bookFromSap, bookOfParts, readBook };
export const RUN_STATUS = { running: "Running", completed: "Completed", partial: "Completed with failures", failed: "Failed", interrupted: "Interrupted" };
const DONE = new Set([RUN_STATUS.completed, RUN_STATUS.partial]);
/* The day's completed run, if any: one that went through every loan with TPI and FSDB read. A run
   that could not read them (every loan Monitoring Failed) is tried again, as a failed one is. */
export const completedRun = (data, day) => data.runs.find((r) => r.dateKey === day && DONE.has(r.status) && !r.errors?.length);

/* The config as the file is now (monitoringConfig's defaults when it cannot be read). */
export function readMonitoringConfig() {
  try {
    return monitoringConfig(JSON.parse(readFileSync(configFile(), "utf8")));
  } catch (e) {
    console.error(`COLLATERAL_MONITOR_CONFIG_UNREADABLE ${e.message}`);
    return monitoringConfig({});
  }
}
export const emailsEnabled = (env = process.env) => text(env.COLLATERAL_MONITOR_EMAILS).toLowerCase() === "on";
/* Whether a notice could leave LAS: SMTP set up, or the tests' JSON transport. */
const transportReady = () => mailMode() === "json" || smtpConfigured();

/* FSDB's prices of the ISINs: { rates, unavailable, error }. */
async function pricesOf(isins, { prices = fsdbRates, now, asOf = "" }) {
  const out = { rates: new Map(), unavailable: new Map(), error: "" };
  if (!isins.length) return out;
  try {
    const r = await prices(isins, { now, ...(asOf && { asOf }) });
    for (const x of r.rates) out.rates.set(x.isin, x);
    for (const x of r.unavailable) out.unavailable.set(x.isin, x.error);
  } catch (e) {
    out.error = e.message;
  }
  return out;
}

/* The customer's registered email in SAP: { email } ("" when SAP holds none), with its external id
   (PORTAL-<id> for a portal customer, whose notices reach the portal too). A failed read throws. */
async function registeredEmail(partner) {
  const c = await readCustomerDetails(sapService("bp"), partner);
  return { email: text(c.email), externalId: text(c.externalId) };
}

/* The shortfall in the customer's portal Notification Center (type collateral), as its sanction and drawdown notices are:
   owed whenever the shortfall is, not only when the email goes out (2026-11-21). Never fails the run. */
async function tellPortal(e, loan, v, type, date, externalId, deps, message = null) {
  if (!externalId) return;
  const sanction = String(loan.sanctionNo ?? "").trim();
  const money = (n) => Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const summary = `Collateral shortfall of ₹ ${money(v.shortfall)} on Sanction ${sanction} (valuation date ${v.valuationDate}). Top up the collateral to cover it.`;
  const key = `collateral-shortfall:${e.id}:${type}:${date}`;
  try {
    if (message) {
      // The very notice the email carries (2026-11-24): its subject, its HTML and the files attached to it, taken from the one
      // `message` that is sent, never written a second time. Told whether or not the email can go out (the notice is owed).
      await (deps.pushPortal || pushPortalNotice)(
        { externalId, partner: loan.customerNo, subject: message.subject },
        { type: "collateral", source_key: key, sanction_no: sanction, sent_by: "LAS" },
        emailCopy(message.html, summary, message.attachments || []),
      );
      return;
    }
    // The email cannot be written (a figure or the company details are missing): the shortfall is still told, in plain words.
    await (deps.pushPortal || pushPortalNotice)(
      { externalId, partner: loan.customerNo, subject: `Margin shortfall on Sanction ${sanction}` },
      {
        type: "collateral",
        source_key: key,
        subject: `Margin shortfall on Sanction ${sanction}`,
        summary,
        body: [
          `Your collateral on Sanction ${sanction} is short of the amount needed to cover your loan.`,
          "",
          `Outstanding: ₹ ${money(v.outstanding)}`,
          `Eligible collateral value: ₹ ${money(v.eligibleValue)}`,
          `Shortfall: ₹ ${money(v.shortfall)}`,
          `Valuation date: ${v.valuationDate}`,
          "",
          "Please add collateral or repay part of the loan to cover the shortfall.",
        ].join("\n"),
        sanction_no: sanction,
        sent_by: "LAS",
      },
    );
  } catch (err) {
    console.error(`PORTAL_SHORTFALL_NOTICE_FAILED ${e.id}: ${err.message}`);
  }
}

/* Sends (or records why not) the notice the event owes. */
async function notify(e, loan, v, type, ctx) {
  const { cfg, deps, date, runId, now, emailOf } = ctx;
  const reasons = [];
  const gaps = configGaps(cfg);
  if (gaps.length) reasons.push(`${gaps.join(" and ")} ${gaps.length > 1 ? "are" : "is"} not set in config/collateral-monitoring.json`);
  let email = "",
    externalId = "";
  try {
    const who = await emailOf(loan.customerNo);
    email = text(who.email);
    externalId = text(who.externalId);
    e.recipient = { email, source: "SAP business partner (default email)", checkedAt: now() };
    e.emailIssue = validEmail(email) ? "" : email ? `The registered email "${email}" is not a valid address.` : `SAP holds no email address for customer ${loan.customerNo}.`;
  } catch (err) {
    e.emailIssue = `The customer's email could not be read from SAP: ${err.message}`;
  }
  const fields = {
    customerName: loan.customerName,
    customerNo: loan.customerNo,
    sanctionNo: loan.sanctionNo,
    outstanding: v.outstanding,
    eligibleValue: v.eligibleValue,
    shortfall: v.shortfall,
    valuationDate: v.valuationDate,
    companyName: cfg.companyName,
    contactDetails: cfg.contactDetails,
  };
  const missing = shortfallEmailMissing(fields).filter((f) => !["Company Name", "Contact Details"].includes(f) || !gaps.length);
  // The notice is written once, here: the email sends it and the portal's Notification Center keeps this same one.
  let message = null,
    writeIssue = "";
  if (!missing.length)
    try {
      message = shortfallEmail(fields);
    } catch (err) {
      writeIssue = `the notice could not be written: ${err.message}`;
    }
  await tellPortal(e, loan, v, type, date, externalId, deps, message);
  if (e.emailIssue) reasons.push(e.emailIssue.replace(/\.$/, ""));
  if (!emailsEnabled(deps.env)) reasons.push(EMAILS_OFF);
  else if (!(deps.transportReady || transportReady)()) reasons.push("SMTP is not configured (SMTP_HOST, SMTP_USER, SMTP_PASS)");
  if (missing.length) reasons.push(`the notice would have no ${missing.join(", ")}`);
  if (writeIssue) reasons.push(writeIssue);
  const attempt = { id: randomUUID().slice(0, 8), type, recipient: email, attemptAt: now(), monitoringDate: date, runId, shortfall: v.shortfall, status: "", messageId: "", reason: "", error: "" };
  if (reasons.length) return recordNotice(e, { ...attempt, status: DELIVERY.notSent, reason: reasons.join("; ") }, v);
  try {
    const sent = await (deps.send || sendMail)({ to: email, ...message });
    recordNotice(e, { ...attempt, status: DELIVERY.accepted, messageId: text(sent?.messageId) }, v);
  } catch (err) {
    return recordNotice(e, { ...attempt, status: DELIVERY.failed, error: err.message }, v);
  }
  return e;
}

/* One loan: valued, its event opened, updated or resolved, the notice owed sent. */
async function processLoan(data, loan, ctx) {
  const v = valueLoan(loan, ctx);
  const open = data.events.find((e) => e.loanKey === loan.key && !e.resolvedAt);
  const result = { loanKey: loan.key, srNo: loan.srNo, sanctionNo: loan.sanctionNo, customerNo: loan.customerNo, customerName: loan.customerName, outstanding: v.outstanding, eligibleValue: v.eligibleValue, shortfall: v.shortfall };
  if (v.complete && !(v.shortfall > 0)) {
    if (!open) return { ...result, outcome: "Sufficient" };
    observe(open, loan, v, ctx);
    audit(data, ctx.actor, "collateralShortfallResolved", open.id, `${open.resolution} on ${ctx.date}: eligible ${v.eligibleValue ?? "-"} against outstanding ${v.outstanding}.`);
    return { ...result, outcome: "Resolved", eventId: open.id };
  }
  let e = open;
  if (!e) {
    e = openEvent(loan, ctx, new Set(data.events.map((x) => x.id)));
    data.events.unshift(e);
    audit(data, ctx.actor, "collateralShortfallOpened", e.id, v.complete ? `Shortfall ${v.shortfall} for Sanction ${loan.sanctionNo}.` : `Monitoring failed for Sanction ${loan.sanctionNo}: ${v.failure}`);
  }
  observe(e, loan, v, ctx);
  if (!v.complete) return { ...result, outcome: EVENT_STATUS.failed, eventId: e.id, error: v.failure };
  const type = noticeDue(e, v, ctx.cfg, ctx.date);
  if (type) {
    await notify(e, loan, v, type, ctx);
    const n = e.notifications[0];
    audit(data, ctx.actor, "collateralShortfallNotice", e.id, `${type}: ${n.status}${n.reason ? ` (${n.reason})` : n.error ? ` (${n.error})` : ""}.`);
  }
  return { ...result, outcome: "Shortfall", eventId: e.id, ...(type && { notice: { type, status: e.notifications[0].status } }) };
}

let current = null; // the run under way in this process: { runId, startedAt }

/*
 * One monitoring run for `date` (YYYY-MM-DD, IST; default today). `force`: run even when the day
 * already has a completed run (Run now / Retry). Resolves with { run } or { skipped, run }; a run
 * under way (here or in the CLI) is a DomainError (409). `deps` are for the tests: { store, config,
 * now, env, readBook, readPledging, prices, emailOf, send, transportReady }.
 */
export async function runCollateralMonitoring({ date, trigger = "manual", by = "system", force = false } = {}, deps = {}) {
  const now = deps.now || Date.now;
  const cfg = deps.config || readMonitoringConfig();
  const store = deps.store || sapCollateralStore();
  const today = istDay(now());
  const day = text(date) || today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day))) throw new DomainError("The monitoring date must be YYYY-MM-DD.", 400);
  if (day > today) throw new DomainError(`The monitoring date ${day} is in the future.`, 400);
  if (current) throw new DomainError(`A collateral monitoring run is already under way (${current.runId}), started ${current.startedAt}. Wait for it to finish.`, 409);
  current = { runId: "starting", startedAt: new Date(now()).toISOString() };
  let lock;
  try {
    lock = await store.lock({ owner: `${trigger} by ${by}`, staleMs: cfg.scheduler.lockStaleMs, now });
  } catch (e) {
    current = null;
    throw e;
  }
  const stamp = () => new Date(now()).toISOString();
  const run = { runId: `CSR-${day.replaceAll("-", "")}-${randomUUID().slice(0, 6).toUpperCase()}`, dateKey: day, trigger, by, startedAt: stamp(), finishedAt: "", status: RUN_STATUS.running, emailsEnabled: emailsEnabled(deps.env), counts: {}, results: [], errors: [] };
  current = run;
  try {
    const data = await store.load();
    const done = completedRun(data, day);
    if (done && !force) return { skipped: true, reason: `The run for ${day} already completed (${done.runId}).`, run: done };
    // A run left "Running" by a process that stopped: we hold the lock, so it is not under way.
    for (const r of data.runs) if (r.status === RUN_STATUS.running) Object.assign(r, { status: RUN_STATUS.interrupted, finishedAt: r.finishedAt || run.startedAt });
    data.runs.unshift(run);
    await store.save(data);
    const actor = { username: by };
    const save = () => store.save(data);
    let book;
    try {
      book = await (deps.readBook || readBook)({ date: day });
    } catch (e) {
      Object.assign(run, { status: RUN_STATUS.failed, finishedAt: stamp(), errors: [`SAP could not be read: ${e.message}`] });
      audit(data, actor, "collateralMonitorRun", run.runId, `Failed: ${run.errors[0]}`);
      await save();
      return { run };
    }
    const pledging = await (deps.readPledging || readPledging)({ fresh: true }).then(
      (list) => list,
      (e) => ({ error: e.message, records: [] }),
    );
    if (pledging.error) run.errors.push(`TPI: ${pledging.error}`);
    const held = new Set(data.events.filter((e) => !e.resolvedAt).map((e) => e.loanKey));
    const loans = book.loans.filter((l) => l.outstanding == null || l.outstanding > 0 || held.has(l.key));
    // A loan whose rows cannot be read here fails on its own, below.
    const isins = [...new Set(loans.flatMap((l) => { try { return isinsOf(l, pledging, book.masterOf); } catch { return []; } }))];
    const prices = await pricesOf(isins, { prices: deps.prices, now: day === today ? now : () => Date.parse(`${day}T23:59:59+05:30`) });
    if (prices.error) run.errors.push(`FSDB: ${prices.error}`);
    const cache = new Map();
    const emailOf = (partner) => {
      if (!cache.has(partner)) cache.set(partner, (deps.emailOf || registeredEmail)(partner));
      return cache.get(partner);
    };
    const ctx = { cfg, deps, date: day, runId: run.runId, at: run.startedAt, now: stamp, actor, pledging, masterOf: book.masterOf, prices, emailOf };
    for (const loan of loans) {
      try {
        run.results.push(await processLoan(data, loan, ctx));
      } catch (e) {
        run.results.push({ loanKey: loan.key, srNo: loan.srNo, sanctionNo: loan.sanctionNo, customerNo: loan.customerNo, outcome: "Error", error: e.message });
        console.error(`COLLATERAL_MONITOR_LOAN_FAILED loan=${loan.key}: ${e.message}`);
      }
      await save();
    }
    // An open event whose sanction SAP no longer lists as approved: said, not resolved.
    const seen = new Set(book.loans.map((l) => l.key));
    for (const e of data.events.filter((x) => !x.resolvedAt && !seen.has(x.loanKey))) {
      const failure = `Sanction ${e.sanctionNo || e.srNo} is no longer an approved sanction in SAP, so it could not be valued.`;
      e.history.unshift({ runId: run.runId, date: day, at: run.startedAt, complete: false, failure });
      Object.assign(e, { failure, monitoringDate: day, lastRunId: run.runId, status: EVENT_STATUS.failed });
      run.results.push({ loanKey: e.loanKey, srNo: e.srNo, sanctionNo: e.sanctionNo, customerNo: e.customerNo, outcome: EVENT_STATUS.failed, eventId: e.id, error: failure });
    }
    const count = (o) => run.results.filter((r) => r.outcome === o).length;
    run.counts = {
      loans: run.results.length,
      sufficient: count("Sufficient"),
      shortfall: count("Shortfall"),
      resolved: count("Resolved"),
      failed: count(EVENT_STATUS.failed),
      errors: count("Error"),
      accepted: run.results.filter((r) => r.notice?.status === DELIVERY.accepted).length,
      notSent: run.results.filter((r) => r.notice?.status === DELIVERY.notSent).length,
      sendFailed: run.results.filter((r) => r.notice?.status === DELIVERY.failed).length,
    };
    Object.assign(run, { status: run.counts.failed || run.counts.errors ? RUN_STATUS.partial : RUN_STATUS.completed, finishedAt: stamp() });
    audit(data, actor, "collateralMonitorRun", run.runId, `${run.status} for ${day} (${trigger}): ${run.counts.loans} loans, ${run.counts.shortfall} in shortfall, ${run.counts.failed} not valued, ${run.counts.accepted} notices accepted.`);
    await save();
    return { run };
  } finally {
    current = null;
    await lock.release();
  }
}

/* What the scheduler does at `ms`: "run", or why it waits. */
export function scheduleCheck(data, cfg, ms) {
  const day = istDay(ms);
  if (istTime(ms) < cfg.scheduler.runTimeIst) return "before the run time";
  if (completedRun(data, day)) return "already done today";
  const last = data.runs.find((r) => r.dateKey === day);
  if (last && ms - Date.parse(last.startedAt) < cfg.scheduler.retryFailedMs) return "waiting to retry a failed run";
  return "run";
}

/*
 * Starts the daily run in this process, as the drawdown settler starts (server/index.mjs): a
 * first check startupDelaySeconds after the server starts (the catch-up: today's run, if its time
 * has passed and it has not completed), then every checkEverySeconds. Off when the config says
 * so, when COLLATERAL_MONITOR is "off", under node --test (NODE_TEST_CONTEXT: a test's server
 * never runs it) and when SAP is not set up. Returns a stop function, or null when not started.
 */
export function startCollateralMonitor({ env = process.env, log = console, now = Date.now } = {}) {
  if (text(env.COLLATERAL_MONITOR).toLowerCase() === "off" || env.NODE_TEST_CONTEXT) return null;
  const cfg = readMonitoringConfig();
  if (!cfg.scheduler.enabled) {
    log.log("Collateral shortfall monitoring: scheduler off (config/collateral-monitoring.json)");
    return null;
  }
  try {
    sapService("lasSanction");
  } catch {
    return null;
  }
  let busy = false;
  const check = async () => {
    if (busy) return;
    busy = true;
    try {
      const c = readMonitoringConfig();
      if (!c.scheduler.enabled || scheduleCheck(await sapCollateralStore().load(), c, now()) !== "run") return;
      const { run } = await runCollateralMonitoring({ trigger: "scheduler", by: "system" }, { config: c, now, env });
      log.log(`COLLATERAL_MONITOR_RUN ${run.runId} ${run.status}${run.errors.length ? `: ${run.errors.join(" | ")}` : ""}`);
    } catch (e) {
      if (e.status !== 409) log.error(`COLLATERAL_MONITOR_FAILED ${e.message}`);
    } finally {
      busy = false;
    }
  };
  const first = setTimeout(check, cfg.scheduler.startupDelayMs);
  first.unref();
  const timer = setInterval(check, cfg.scheduler.checkEveryMs);
  timer.unref();
  log.log(`Collateral shortfall monitoring: daily at ${cfg.scheduler.runTimeIst} IST, customer emails ${emailsEnabled(env) ? "ON" : "off"}`);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

/* The screen's view: the config that matters, the last runs and every event. */
export async function monitoringView({ store = sapCollateralStore(), env = process.env } = {}) {
  const cfg = readMonitoringConfig();
  const data = await store.load();
  return {
    config: {
      emailsEnabled: emailsEnabled(env),
      schedulerEnabled: cfg.scheduler.enabled && text(env.COLLATERAL_MONITOR).toLowerCase() !== "off",
      runTimeIst: cfg.scheduler.runTimeIst,
      reminderDays: cfg.reminderDays,
      escalation: cfg.escalation,
      gaps: configGaps(cfg),
      transportReady: transportReady(),
    },
    running: current ? { runId: current.runId, startedAt: current.startedAt } : null,
    runs: data.runs.slice(0, 20),
    events: data.events,
  };
}

/*
 * Limit Monitoring's live valuation (human, 2026-11-04: "it must show as soon as we are on the
 * screen"): every monitored loan valued now, read only. The run's own reads and valuation
 * (readBook, TPI, pricesOf, valueLoan), but nothing else of the run: no email, nothing written to
 * the store, no lock, no event. The daily run and its schedule are unchanged.
 *
 * Each loan: { loanKey, companyCode, srNo, sanctionNo, customerNo, customerName, applicationId,
 * lines: [{ security, name, isin, quantity, ltvPercent }], previous, updated }.
 *   updated   { value, basis, valuedAt, failure }: the eligible value now (quantity × FSDB price ×
 *             LTV). basis "pledged": TPI's pledged lines, as the run values them (valueLoan);
 *             "sanction": the sanction's own lines (SAP's T003 quantities) when TPI cannot value
 *             the loan (unreadable, no record, nothing Pledged). value null with `failure` when
 *             FSDB has no price, or a line no ISIN or LTV.
 *   previous  { value, basis, date, runId }: basis "run", the latest stored run that valued the
 *             loan (its eligible value); else "sanction", the eligible value SAP holds on the
 *             sanction's lines (T003 Quantity × CollateralValue × LtvPct, the value at sanction).
 * `errors`: what could not be read for every loan (TPI, FSDB). SAP unreadable throws.
 */
const LIVE_MS = 60 * 1000;
const unpad = (v) => text(v).replace(/^0+(?=\d)/, "");
let live = null; // { at, value } — the last answer, for LIVE_MS
let liveReading = null;

const eligibleOfSanction = (p) => {
  const lines = p.collateralLines || [];
  if (!lines.length) return null;
  let total = 0;
  for (const l of lines) {
    const q = Number(l.quantity),
      unit = Number(l.unitValue),
      ltv = Number(l.ltvPercent);
    const own = Number.isFinite(q) && Number.isFinite(unit) && Number.isFinite(ltv) && l.unitValue != null && l.ltvPercent != null ? (q * unit * ltv) / 100 : Number(l.maxLoanAmount);
    if (!Number.isFinite(own)) return null;
    total += Math.round(own * 100);
  }
  return total / 100;
};

/* The sanction's own lines valued at today's prices: the fallback when TPI cannot value the loan. */
function valueSanctionLines(p, { masterOf, prices }) {
  const problems = [];
  let total = 0;
  const lines = (p.collateralLines || []).map((l) => {
    const cls = text(l.securityClass || l.securityId);
    const m = masterOf(cls);
    const isin = text(l.isin || m?.isin).toUpperCase();
    const rate = isin ? prices.rates.get(isin) : null;
    const ltv = Number(l.ltvPercent ?? m?.ltvPercent);
    const q = Number(l.quantity);
    if (!isin) problems.push(`${cls}: no ISIN in the collateral master`);
    else if (!rate) problems.push(prices.unavailable.get(isin) || `Valuation unavailable for ${isin}.`);
    if (!Number.isFinite(ltv) || ltv <= 0) problems.push(`${cls}: no LTV on the sanction line or in the collateral master`);
    if (rate && Number.isFinite(ltv) && Number.isFinite(q)) total += Math.round(((q * rate.price * ltv) / 100) * 100);
    return { lineNo: text(l.lineNo), security: cls, name: text(l.name) || text(m?.longName) || cls, isin, quantity: Number.isFinite(q) ? q : null, ltvPercent: Number.isFinite(ltv) ? ltv : null, price: rate?.price ?? null, priceTimeIst: rate?.timeIst || "", priceDate: rate?.valuationDate || "" };
  });
  if (!lines.length) problems.push("The sanction has no collateral lines.");
  if (prices.error) problems.unshift(`FSDB market prices could not be read: ${prices.error}`);
  return { lines, value: problems.length ? null : total / 100, failure: problems.join(" ") };
}

/* deps.date (human, 2026-11-14: the Limit Monitoring Report run "as per that date"): the loans as of
   that IST day, FSDB's prices of that day (walking back from it), and the last run on or before
   it as the previous value. Not after today; TPI's pledging is as it is now (TPI keeps no history). */
export async function liveValuation(deps = {}) {
  const now = deps.now || Date.now;
  const today = istDay(now());
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(deps.date || "")) && deps.date < today ? deps.date : today;
  const read = await (deps.readBook || readBook)({ date: day });
  // The sanctions with a drawdown only (collateral-book.mjs withDrawdowns); the daily run is unchanged.
  const book = { ...read, loans: withDrawdowns(read.loans) };
  const pledging = await (deps.readPledging || readPledging)({}).then(
    (list) => list,
    (e) => ({ error: e.message, records: [] }),
  );
  const isins = [
    ...new Set(
      book.loans.flatMap((l) => {
        try {
          return isinsOf(l, pledging, book.masterOf);
        } catch {
          return [];
        }
      }),
    ),
  ];
  const prices = await pricesOf(isins, { prices: deps.prices, now, asOf: day === today ? "" : day });
  const data = await (deps.store || sapCollateralStore()).load();
  const runs = data.runs.filter((r) => DONE.has(r.status) && Array.isArray(r.results) && !(String(r.dateKey || "") > day));
  const valuedAt = new Date(now()).toISOString();
  const loans = book.loans.map((loan) => {
    const p = loan.proposal;
    const v = valueLoan(loan, { pledging, masterOf: book.masterOf, prices });
    // Valued as the run values it when TPI gave pledged lines to value; else the sanction's own.
    const pledged = (v.lines || []).length > 0;
    const own = pledged ? null : valueSanctionLines(p, { masterOf: book.masterOf, prices });
    const lines = pledged ? v.lines : own.lines;
    const priced = lines.map((l) => l.priceTimeIst).filter(Boolean).sort();
    const run = runs.find((r) => r.results.some((x) => x.loanKey === loan.key && x.eligibleValue != null));
    const ran = run?.results.find((x) => x.loanKey === loan.key);
    return {
      loanKey: loan.key,
      companyCode: text(loan.companyCode),
      srNo: loan.srNo,
      sanctionNo: loan.sanctionNo,
      customerNo: loan.customerNo,
      customerName: loan.customerName,
      applicationId: p.id,
      // Os Amt (human, 2026-11-16): what the loan owes now, from SAP's dues (T008), all its drawdowns.
      outstanding: loan.outstanding ?? null,
      /* Each line with its price now (FSDB) and as the sanction was created (SAP's T003 line:
         quantity, value of one unit, LTV), for the Limit Monitoring Report's side-by-side (human,
         2026-11-04). */
      lines: lines.map((l) => {
        // The T003 line by its LineNo (a security pledged twice is two lines), else by security.
        const at =
          (text(l.lineNo) && (p.collateralLines || []).find((c) => text(c.lineNo) && unpad(c.lineNo) === unpad(l.lineNo))) ||
          (p.collateralLines || []).find((c) => unpad(c.securityClass || c.securityId) === unpad(l.security));
        return {
          lineNo: text(l.lineNo),
          security: l.security,
          name: l.name,
          isin: l.isin,
          quantity: l.quantity,
          ltvPercent: l.ltvPercent,
          price: l.price ?? null,
          priceTimeIst: l.priceTimeIst || "",
          // The IST day FSDB's price is of (its valuationDate): the EOD limit check's "priced that day".
          priceDate: l.priceDate || "",
          creationPrice: at?.unitValue ?? null,
          creationQuantity: at?.quantity ?? null,
          creationLtv: at?.ltvPercent ?? null,
          // As SAP stores them on the T003 line: its total (quantity × CollateralValue) and MaxLoanAmount.
          creationTotal: at?.value ?? null,
          creationMaxLoan: at?.maxLoanAmount ?? null,
        };
      }),
      updated: pledged
        ? { value: v.eligibleValue, basis: "pledged", valuedAt: priced.at(-1) || "", failure: v.eligibleValue == null ? v.failure || "" : "" }
        : { value: own.value, basis: "sanction", valuedAt: priced.at(-1) || "", failure: own.failure, note: v.failure || "" },
      previous: run
        ? { value: ran.eligibleValue, basis: "run", date: run.dateKey, runId: run.runId }
        : { value: eligibleOfSanction(p), basis: "sanction", date: text(p.approvedOn || p.createdAt).slice(0, 10), runId: "" },
    };
  });
  return {
    date: day,
    valuedAt,
    loans,
    errors: [pledging.error && `TPI: ${pledging.error}`, prices.error && `FSDB: ${prices.error}`].filter(Boolean),
  };
}

/* The live valuation, reused for LIVE_MS (the screen's polling and several viewers read it once);
   `fresh` reads again now. Readers arriving while it is read share that read. */
export async function liveValuationCached({ fresh = false } = {}, deps = {}) {
  const now = deps.now || Date.now;
  if (!fresh && live && now() - live.at < LIVE_MS) return live.value;
  if (liveReading) return liveReading;
  liveReading = liveValuation(deps)
    .then((value) => {
      live = { at: now(), value };
      return value;
    })
    .finally(() => (liveReading = null));
  return liveReading;
}
