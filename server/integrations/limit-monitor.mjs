/*
 * Limit monitoring's end-of-day alert, the run (human, 2026-11-04; the rules are
 * services/limit-monitoring.mjs). Once a day after the market's close:
 *
 *   capture  the Limit Monitoring Report's own figures, read through the API it already uses
 *            (collateral-monitor.mjs liveValuation, GET /api/collateral-monitoring/live, read
 *            fresh, and the sanctions feed, GET /api/sanctions' sanctionRecords), worked out by
 *            the screen's own code (records.js, model.js facilitiesOf). Kept as that day's EOD
 *            snapshot, one per facility, in the monitor's store: the existing API has no history,
 *            and recalculating a past day later would not be that day's EOD value. A day captured
 *            is never captured again or overwritten. SAP unreadable, or FSDB unreadable: the day
 *            is "failed", nothing is kept, no e-mail; the scheduler tries again later the same day.
 *            No security priced today (a weekend or holiday): the day is "noMarket"
 *   check    each facility on its own (one failing does not stop the others): its alert is due
 *            when its last three EOD trading days were all Sanctioned > Updated Max Loan
 *   alert    raised once per breach (the facility and the breach's first day), with those three
 *            days' figures, frozen. Sent to the customer's registered e-mail in SAP (the business
 *            partner's default e-mail, as the shortfall notices: never a made-up address), while
 *            LIMIT_MONITOR_EMAILS is "on" (its own switch, apart from the shortfall notices'
 *            COLLATERAL_MONITOR_EMAILS) and the e-mail footer is configured. Each attempt is recorded: "Accepted by mail server" (with its
 *            message id), "Failed" (tried again after retryMinutes, at most maxEmailAttempts
 *            times), or "Not sent" (why: e-mails off, no address, ...; tried again on the next
 *            day's run). Never "delivered": only the mail server's acceptance is known
 *
 *   store    data/limit-monitoring.json (LIMIT_MONITOR_STORE names another): { days, alerts,
 *            runs, audit }, written whole and atomically under its own lock, as the shortfall
 *            monitor's store (workspace/collateral-monitoring-store.mjs)
 *   config   config/collateral-monitoring.json "limitMonitoring": { enabled, runTimeIst,
 *            consecutiveDays, maxEmailAttempts, retryMinutes }; its e-mail footer is the file's
 *            "email" (companyName, contactDetails)
 *
 * It reads and e-mails only: it never changes a sanction, drawdown, facility or collateral.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { appUrl, rootDir } from "../config.mjs";
import { actionLinks } from "../../src/pages/reports/limitMonitoring/actionLinks.js";
import { DomainError } from "../services/errors.mjs";
import { DELIVERY, configGaps, validEmail } from "../services/collateral-monitoring.mjs";
import { alertDue, eodSnapshot, facilityKeyOf } from "../services/limit-monitoring.mjs";
import { limitCheck } from "../../src/pages/reports/limitMonitoring/model.js";
import { limitAlertEmail, limitAlertMissing } from "../services/limit-alert-email.mjs";
import { valuation } from "../services/valuation.mjs";
import { acquireLock, readStore, writeStore } from "../workspace/collateral-monitoring-store.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";
import { limitRecords } from "../../src/pages/reports/limitMonitoring/records.js";
import { facilitiesOf } from "../../src/pages/reports/limitMonitoring/model.js";
import { liveValuation, readMonitoringConfig } from "./collateral-monitor.mjs";
import { istDay } from "./fsdb-rates.mjs";
import { mailMode, sendMail, smtpConfigured } from "./mailer.mjs";
import { emailCopy, pushPortalNotice } from "./approval-mail.mjs";
import { readCustomerDetails } from "./sap/bp-details.mjs";
import { sapService } from "./sap/customer.mjs";
import { sanctionRecords } from "./sap/loan-sanction.mjs";

const configFile = () => process.env.COLLATERAL_MONITOR_CONFIG || new URL("../../config/collateral-monitoring.json", import.meta.url);
export const limitStoreFile = () => process.env.LIMIT_MONITOR_STORE || path.join(rootDir, "data", "limit-monitoring.json");
const text = (v) => String(v ?? "").trim();
const IST_MS = 5.5 * 3600 * 1000;
const istTime = (ms) => new Date(ms + IST_MS).toISOString().slice(11, 16);
export const ALERT_STATUS = { owed: "Owed", accepted: DELIVERY.accepted, exhausted: "Failed, retries used up" };
/* Limit alerts have their own switch (LIMIT_MONITOR_EMAILS "on"), apart from the shortfall
   notices' COLLATERAL_MONITOR_EMAILS: switching one on never sends the other's e-mails. */
export const limitEmailsEnabled = (env = process.env) => text(env.LIMIT_MONITOR_EMAILS).toLowerCase() === "on";
export const LIMIT_EMAILS_OFF = "limit alert e-mails are disabled (LIMIT_MONITOR_EMAILS)";

/* config/collateral-monitoring.json "limitMonitoring", with its defaults. */
export function limitConfig(raw = {}) {
  const c = raw || {};
  const n = (v, d, min = 0) => (Number.isFinite(Number(v)) && v !== null && v !== "" && Number(v) >= min ? Number(v) : d);
  return {
    enabled: c.enabled !== false,
    runTimeIst: /^([01]\d|2[0-3]):[0-5]\d$/.test(text(c.runTimeIst)) ? text(c.runTimeIst) : "18:30",
    consecutiveDays: Math.floor(n(c.consecutiveDays, 3, 1)),
    maxEmailAttempts: Math.floor(n(c.maxEmailAttempts, 3, 1)),
    retryMs: n(c.retryMinutes, 30, 1) * 60000,
    checkEveryMs: Math.max(30, n(c.checkEverySeconds, 300)) * 1000,
    startupDelayMs: n(c.startupDelaySeconds, 150) * 1000,
    lockStaleMs: Math.max(1, n(c.lockStaleMinutes, 60)) * 60000,
  };
}
export function readLimitConfig() {
  try {
    return limitConfig(JSON.parse(readFileSync(configFile(), "utf8")).limitMonitoring);
  } catch (e) {
    console.error(`LIMIT_MONITOR_CONFIG_UNREADABLE ${e.message}`);
    return limitConfig({});
  }
}

/* The facilities as the Limit Monitoring Report shows them now: { facilities, errors }. */
export async function readFacilities({ now = Date.now } = {}) {
  const live = await liveValuation({ now });
  const s = await loadWorkspace();
  const feed = sanctionRecords(s.sapRows.applications, s, (p) => valuation(s, p.id).outstanding);
  return { facilities: facilitiesOf(limitRecords(live, feed)), errors: live.errors || [] };
}

/* The customer's registered e-mail in SAP ("" when SAP holds none), with its external id
   (PORTAL-<id> for a portal customer, whose alerts reach the portal too). A failed read throws. */
async function registeredEmail(partner) {
  const c = await readCustomerDetails(sapService("bp"), partner);
  return { email: text(c.email), externalId: text(c.externalId) };
}
const transportReady = () => mailMode() === "json" || smtpConfigured();

/* Sends the alert, or records why not. Returns the attempt. */
async function notify(alert, { deps, footer, date, runId, stamp }) {
  const reasons = [];
  const gaps = configGaps(footer);
  if (gaps.length) reasons.push(`${gaps.join(" and ")} ${gaps.length > 1 ? "are" : "is"} not set in config/collateral-monitoring.json`);
  let email = "",
    externalId = "";
  try {
    const who = await (deps.emailOf || registeredEmail)(alert.customerNo);
    email = text(who.email);
    externalId = text(who.externalId);
    if (!validEmail(email)) reasons.push(email ? `the registered email "${email}" is not a valid address` : `SAP holds no email address for customer ${alert.customerNo}`);
  } catch (e) {
    reasons.push(`the customer's email could not be read from SAP: ${e.message}`);
  }
  if (!limitEmailsEnabled(deps.env)) reasons.push(LIMIT_EMAILS_OFF);
  else if (!(deps.transportReady || transportReady)()) reasons.push("SMTP is not configured (SMTP_HOST, SMTP_USER, SMTP_PASS)");
  // The report's three options as links to the facility in LAS (human, 2026-11-11).
  const actions = actionLinks((deps.appUrl || appUrl)(), alert.companyCode, alert.facilityId);
  const fields = { ...alert, actions, companyName: footer.companyName, contactDetails: footer.contactDetails };
  const missing = limitAlertMissing(fields).filter((f) => !["Company Name", "Contact Details"].includes(f));
  if (missing.length) reasons.push(`the alert would have no ${missing.join(", ")}`);
  const attempt = { id: randomUUID().slice(0, 8), at: stamp(), date, runId, recipient: email, status: "", messageId: "", reason: "", error: "" };
  if (reasons.length) return { ...attempt, status: DELIVERY.notSent, reason: reasons.join("; ") };
  try {
    const message = limitAlertEmail(fields);
    const sent = await (deps.send || sendMail)({ to: email, ...message });
    // A portal customer finds the alert in the portal's Notification Center too (never fails the run).
    // Its answer is kept on the attempt (pushed / duplicate / queued / skipped / error), so "is it in the
    // portal?" can be answered from the store.
    const portal = await (deps.pushPortal || pushPortalNotice)(
      { to: email, subject: message.subject, externalId, partner: alert.customerNo },
      { type: "email", source_key: `limit-alert:${alert.id}`, sanction_no: alert.sanctionNo, sent_by: "LAS" },
      // The email's own content and the files attached to it (2026-11-24): the portal keeps the very notice that was sent.
      emailCopy(message.html, `Limit alert for facility ${alert.facilityId} (Sanction ${alert.sanctionNo}): the outstanding is above the updated maximum loan amount.`, message.attachments || []),
    );
    // An error, a queued retry, in either answer shape (one notice, or { notices: [...] }).
    const portalErrors = [portal, ...(portal?.notices || [])].map((x) => x?.error).filter(Boolean);
    if (portalErrors.length) console.error(`LIMIT_ALERT_PORTAL_FAILED ${alert.id} facility=${alert.facilityId}: ${portalErrors.join("; ")}`);
    return { ...attempt, status: DELIVERY.accepted, messageId: text(sent?.messageId), portal: portal || null };
  } catch (e) {
    return { ...attempt, status: DELIVERY.failed, error: e.message };
  }
}

/* Whether an owed alert is tried on this run (see the header), and why not. */
function attemptDue(alert, cfg, date, ms) {
  if (alert.status !== ALERT_STATUS.owed) return false;
  const last = alert.attempts[0];
  if (!last) return true;
  if (last.status === DELIVERY.failed) return ms - Date.parse(last.at) >= cfg.retryMs;
  // Not sent (e-mails off, no address, ...): tried again on the next day's run.
  return last.date !== date;
}

let current = null; // the run under way in this process

/*
 * One run for today (IST). Captures today's EOD snapshot unless it already has one, checks every
 * facility, raises the alerts due and sends those owed. Refused before runTimeIst (EOD not yet
 * complete) and while another run is under way (409). Resolves with { run }. `deps` are for the
 * tests: { file, config, footer, now, env, readFacilities, emailOf, send, transportReady }.
 */
export async function runLimitMonitoring({ trigger = "manual", by = "system" } = {}, deps = {}) {
  const now = deps.now || Date.now;
  const cfg = deps.config || readLimitConfig();
  const footer = deps.footer || readMonitoringConfig();
  const file = deps.file || limitStoreFile();
  const ms = now();
  const date = istDay(ms);
  if (istTime(ms) < cfg.runTimeIst)
    throw new DomainError(`End-of-day values are captured after ${cfg.runTimeIst} IST, once the day's market data is complete; it is ${istTime(ms)} IST now.`, 409);
  if (current) throw new DomainError(`A limit monitoring run is already under way (${current.runId}). Wait for it to finish.`, 409);
  const lock = acquireLock(file, { owner: `limit ${trigger} by ${by}`, staleMs: cfg.lockStaleMs, now });
  const stamp = () => new Date(now()).toISOString();
  const run = { runId: `LMR-${date.replaceAll("-", "")}-${randomUUID().slice(0, 6).toUpperCase()}`, date, trigger, by, startedAt: stamp(), finishedAt: "", captured: "", results: [], sent: [], errors: [] };
  current = run;
  try {
    const data = readStore(file);
    data.days ||= [];
    data.alerts ||= [];
    const save = () => writeStore(data, file);
    let day = data.days.find((d) => d.date === date);
    // 1. Today's EOD snapshot, once: a captured (or market-closed) day is never read again.
    if (!day || day.status === "failed") {
      const fresh = { date, status: "", runId: run.runId, capturedAt: stamp(), snapshots: {}, errors: [], reason: "" };
      try {
        const read = await (deps.readFacilities || readFacilities)({ now });
        const fsdb = (read.errors || []).find((e) => /^FSDB/.test(e));
        const lines = read.facilities.flatMap((f) => f.lines || []);
        const pricedToday = lines.some((l) => text(l.priceDate) === date),
          priced = lines.some((l) => text(l.priceDate));
        fresh.errors = read.errors || [];
        if (fsdb && !pricedToday) Object.assign(fresh, { status: "failed", reason: `FSDB market prices could not be read: ${fsdb}` });
        else if (!pricedToday && priced) Object.assign(fresh, { status: "noMarket", reason: `FSDB priced no security on ${date} (a weekend or a market holiday): not an EOD cycle.` });
        else {
          fresh.status = "captured";
          for (const f of read.facilities) fresh.snapshots[facilityKeyOf(f)] = eodSnapshot(f, date);
        }
      } catch (e) {
        Object.assign(fresh, { status: "failed", reason: `The Limit Monitoring data could not be read: ${e.message}` });
      }
      data.days = [fresh, ...data.days.filter((d) => d.date !== date)].sort((a, b) => b.date.localeCompare(a.date));
      day = fresh;
      run.captured = fresh.status;
      if (fresh.status === "failed") run.errors.push(fresh.reason);
      await save();
    }
    // 2. Each facility on its own: is its alert due today?
    if (day.status === "captured") {
      for (const key of Object.keys(day.snapshots)) {
        try {
          const a = alertDue(data.days, key, date, cfg.consecutiveDays);
          const snap = day.snapshots[key];
          const result = { facilityKey: key, facilityId: snap.facilityId, sanctionAmount: snap.sanctionAmount, outstanding: snap.outstanding ?? null, updatedMaxLoan: snap.updatedMaxLoan, due: a.due, reason: a.reason || "" };
          if (a.due) {
            // One alert per breach: an alert of this facility whose first day is in the breach.
            const held = data.alerts.find((x) => x.kind !== SAME_DAY && x.facilityKey === key && a.run.some((d) => d.date === x.windowStart));
            if (held) result.alertId = held.id;
            else {
              const last = a.window[a.window.length - 1];
              const alert = {
                id: `LMA-${randomUUID().slice(0, 8).toUpperCase()}`,
                key: a.key,
                facilityKey: key,
                facilityId: snap.facilityId,
                sanctionNo: snap.sanctionNo,
                companyCode: snap.companyCode,
                srNo: snap.srNo,
                customerNo: snap.customerNo,
                customerName: snap.customerName,
                sanctionAmount: last.sanctionAmount,
                outstanding: last.outstanding,
                currentLtv: last.currentLtv ?? null,
                // The days it stands on, as configured now (the e-mail says so).
                consecutiveDays: cfg.consecutiveDays,
                windowStart: a.window[0].date,
                windowEnd: last.date,
                window: a.window.map((d) => ({ date: d.date, sanctionAmount: d.sanctionAmount, outstanding: d.outstanding, updatedMaxLoan: d.updatedMaxLoan, currentLtv: d.currentLtv ?? null })),
                raisedOn: date,
                raisedAt: stamp(),
                runId: run.runId,
                status: ALERT_STATUS.owed,
                attempts: [],
              };
              data.alerts.unshift(alert);
              result.alertId = alert.id;
              result.raised = true;
            }
          }
          run.results.push(result);
        } catch (e) {
          run.results.push({ facilityKey: key, due: false, error: e.message });
          console.error(`LIMIT_MONITOR_FACILITY_FAILED ${key}: ${e.message}`);
        }
      }
      await save();
    }
    // 3. The alerts owed, each on its own, saved after each so an accepted one is never forgotten.
    for (const alert of data.alerts) {
      // A report run's same-day alert is that run's (and that day's) alone: never sent by EOD.
      if (alert.kind === SAME_DAY || !attemptDue(alert, cfg, date, now())) continue;
      try {
        const attempt = await notify(alert, { deps, footer, date, runId: run.runId, stamp });
        alert.attempts.unshift(attempt);
        if (attempt.status === DELIVERY.accepted) alert.status = ALERT_STATUS.accepted;
        else if (attempt.status === DELIVERY.failed && alert.attempts.filter((x) => x.status === DELIVERY.failed).length >= cfg.maxEmailAttempts) alert.status = ALERT_STATUS.exhausted;
        run.sent.push({ alertId: alert.id, facilityId: alert.facilityId, status: attempt.status, recipient: attempt.recipient, reason: attempt.reason || attempt.error });
      } catch (e) {
        run.errors.push(`Alert ${alert.id}: ${e.message}`);
      }
      await save();
    }
    run.finishedAt = stamp();
    data.runs = [run, ...(data.runs || [])].slice(0, 200);
    await save();
    return { run };
  } finally {
    current = null;
    lock.release();
  }
}

/*
 * The Limit Monitoring Report's same-day alert (human, 2026-11-11: "as soon as the user executes
 * the Limit Report, automatically trigger the email for that day ... prevent duplicate triggers").
 * When the report is run, every facility whose Updated Max Loan Amount is below its Outstanding
 * now (the report's own rule, model.js limitCheck, on the same figures: readFacilities) gets
 * one alert for today, sent at once to the customer's registered e-mail, by the same notify() as
 * the EOD alert and under the same switches (LIMIT_MONITOR_EMAILS, SMTP, the footer).
 *
 *   once     one alert per facility per IST day: running the report again the same day sends
 *            nothing new; only an attempt that failed is tried again, after retryMinutes, at most
 *            maxEmailAttempts times. A "Not sent" (e-mails off, no address) is not retried that day
 *   lock     the store's lock, as the EOD run; while the EOD run is under way the report's
 *            trigger waits for the next run of the report (409)
 *   apart    kind "sameDay": never counted as the EOD three-day breach's alert, never sent by EOD
 *
 * Resolves with { date, facilities, raised, sent: [{ alertId, facilityId, status, reason }] }.
 * `deps` as runLimitMonitoring's.
 */
export const SAME_DAY = "sameDay";
export async function notifyLimitReport({ by = "system", asOf = "" } = {}, deps = {}) {
  const now = deps.now || Date.now;
  const cfg = deps.config || readLimitConfig();
  const footer = deps.footer || readMonitoringConfig();
  const file = deps.file || limitStoreFile();
  // A past date's report (asOf) keys its alerts by that date: one per facility per date (2026-11-23).
  const date = asOf || istDay(now());
  if (!cfg.enabled) return { date, facilities: 0, raised: 0, sent: [], skipped: "limit monitoring is off (config/collateral-monitoring.json)" };
  if (current) throw new DomainError(`A limit monitoring run is already under way (${current.runId}). The report's alerts are sent on its next run.`, 409);
  const read = await (deps.readFacilities || readFacilities)({ now });
  const lock = acquireLock(file, { owner: `limit report by ${by}`, staleMs: cfg.lockStaleMs, now });
  const stamp = () => new Date(now()).toISOString();
  const runId = `LMS-${date.replaceAll("-", "")}-${randomUUID().slice(0, 6).toUpperCase()}`;
  const out = { date, runId, facilities: read.facilities.length, raised: 0, sent: [] };
  try {
    const data = readStore(file);
    data.alerts ||= [];
    for (const f of read.facilities) {
      // The report's own rule: the Outstanding against the Updated Max Loan Amount (model.js limitCheck).
      const rule = limitCheck(f.outstanding, f.maxLoanNow);
      if (rule.status !== "action") continue;
      const key = facilityKeyOf(f);
      let alert = data.alerts.find((x) => x.kind === SAME_DAY && x.facilityKey === key && x.raisedOn === date);
      if (!alert) {
        const snap = eodSnapshot(f, date);
        alert = {
          id: `LMA-${randomUUID().slice(0, 8).toUpperCase()}`,
          kind: SAME_DAY,
          sameDay: true,
          facilityKey: key,
          facilityId: snap.facilityId,
          sanctionNo: snap.sanctionNo,
          companyCode: snap.companyCode,
          srNo: snap.srNo,
          customerNo: snap.customerNo,
          customerName: snap.customerName,
          sanctionAmount: snap.sanctionAmount,
          outstanding: snap.outstanding,
          currentLtv: snap.currentLtv,
          windowStart: date,
          windowEnd: date,
          window: [{ date, sanctionAmount: snap.sanctionAmount, outstanding: snap.outstanding, updatedMaxLoan: snap.updatedMaxLoan, currentLtv: snap.currentLtv }],
          raisedOn: date,
          raisedAt: stamp(),
          runId,
          by,
          status: ALERT_STATUS.owed,
          attempts: [],
        };
        data.alerts.unshift(alert);
        out.raised++;
      }
      // Today's own: first try now; one "Not sent" (nothing left LAS: a setting was missing) on
      // every run of the report, so a fixed setting sends it at once; a failed one again after
      // retryMinutes. An accepted one is never sent twice.
      if (alert.status !== ALERT_STATUS.owed) continue;
      const lastTry = alert.attempts[0];
      if (lastTry && lastTry.status === DELIVERY.failed && now() - Date.parse(lastTry.at) < cfg.retryMs) continue;
      if (lastTry && lastTry.status !== DELIVERY.failed && lastTry.status !== DELIVERY.notSent) continue;
      const attempt = await notify(alert, { deps, footer, date, runId, stamp });
      alert.attempts.unshift(attempt);
      if (attempt.status === DELIVERY.accepted) alert.status = ALERT_STATUS.accepted;
      else if (attempt.status === DELIVERY.failed && alert.attempts.filter((x) => x.status === DELIVERY.failed).length >= cfg.maxEmailAttempts) alert.status = ALERT_STATUS.exhausted;
      out.sent.push({ alertId: alert.id, facilityId: alert.facilityId, status: attempt.status, reason: attempt.reason || attempt.error });
      await writeStore(data, file);
    }
    await writeStore(data, file);
    return out;
  } finally {
    lock.release();
  }
}

/* What the scheduler does at `ms`: "run", or why it waits. */
export function limitScheduleCheck(data, cfg, ms) {
  const date = istDay(ms);
  if (istTime(ms) < cfg.runTimeIst) return "before the run time";
  const day = (data.days || []).find((d) => d.date === date);
  if (!day) return "run";
  const lastRun = (data.runs || []).find((r) => r.date === date);
  const since = lastRun ? ms - Date.parse(lastRun.startedAt) : Infinity;
  if (day.status === "failed") return since >= cfg.retryMs ? "run" : "waiting to retry a failed capture";
  // Captured: only a failed e-mail whose retry time has come brings it back today.
  if ((data.alerts || []).some((a) => a.status === ALERT_STATUS.owed && a.attempts[0]?.status === DELIVERY.failed && ms - Date.parse(a.attempts[0].at) >= cfg.retryMs)) return "run";
  return "already done today";
}

/*
 * Starts the daily run in this process, beside the shortfall monitor (server/index.mjs). Off when
 * the config says so, when LIMIT_MONITOR is "off", under node --test and when SAP is not set up.
 */
export function startLimitMonitor({ env = process.env, log = console, now = Date.now } = {}) {
  if (text(env.LIMIT_MONITOR).toLowerCase() === "off" || env.NODE_TEST_CONTEXT) return null;
  const cfg = readLimitConfig();
  if (!cfg.enabled) {
    log.log("Limit monitoring EOD alerts: off (config/collateral-monitoring.json limitMonitoring)");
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
      const c = readLimitConfig();
      if (!c.enabled || limitScheduleCheck(readStore(limitStoreFile()), c, now()) !== "run") return;
      const { run } = await runLimitMonitoring({ trigger: "scheduler", by: "system" }, { config: c, now, env });
      log.log(`LIMIT_MONITOR_RUN ${run.runId} capture=${run.captured || "kept"} alerts=${run.sent.length}${run.errors.length ? `: ${run.errors.join(" | ")}` : ""}`);
    } catch (e) {
      if (e.status !== 409) log.error(`LIMIT_MONITOR_FAILED ${e.message}`);
    } finally {
      busy = false;
    }
  };
  const first = setTimeout(check, cfg.startupDelayMs);
  first.unref();
  const timer = setInterval(check, cfg.checkEveryMs);
  timer.unref();
  log.log(`Limit monitoring EOD alerts: daily at ${cfg.runTimeIst} IST, ${cfg.consecutiveDays} consecutive EOD days, emails ${limitEmailsEnabled(env) ? "ON" : "off"}`);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

/* The screen's view: the last EOD days (without their line detail), every alert, the config. */
export function limitMonitoringView({ file = limitStoreFile(), env = process.env } = {}) {
  const cfg = readLimitConfig();
  const data = readStore(file);
  return {
    config: { enabled: cfg.enabled && text(env.LIMIT_MONITOR).toLowerCase() !== "off", runTimeIst: cfg.runTimeIst, consecutiveDays: cfg.consecutiveDays, emailsEnabled: limitEmailsEnabled(env), gaps: configGaps(readMonitoringConfig()) },
    running: current ? { runId: current.runId, startedAt: current.startedAt } : null,
    days: (data.days || []).slice(0, 15).map((d) => ({
      date: d.date,
      status: d.status,
      capturedAt: d.capturedAt,
      reason: d.reason,
      facilities: Object.values(d.snapshots || {}).map((x) => ({ facilityKey: x.facilityKey, facilityId: x.facilityId, customerName: x.customerName, sanctionAmount: x.sanctionAmount, outstanding: x.outstanding ?? null, updatedMaxLoan: x.updatedMaxLoan, complete: x.complete, reason: x.reason })),
    })),
    alerts: data.alerts || [],
    runs: (data.runs || []).slice(0, 20).map(({ results, ...r }) => r),
  };
}
