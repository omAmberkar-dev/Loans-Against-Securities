/*
 * Daily collateral shortfall monitoring, the rules (human, 2026-11-03). Pure: the run that reads
 * SAP, TPI and FSDB, sends the emails and keeps the store is integrations/collateral-monitor.mjs.
 *
 *   loan         an approved sanction (SAP Status 02, stage 80) with its approved drawdowns: the
 *                facility its collateral secures. Collateral is held per sanction (T003, and in
 *                TPI under the application's SrNo), so a sanction is one loan here
 *   exposure     LAS's existing "outstanding" (customer-finance.mjs exposureOf): every open
 *                principal due, plus interest and fees (GST) due on or before the monitoring
 *                date, from the sanction's drawdowns' T008 dues. Outstanding principal beside it.
 *                PROVISIONAL: the basis needs business confirmation
 *   pledged      only the lines TPI reports 02 Pledged (src/utils/pledging.js). An application TPI
 *                holds none for, or whose securities/quantities changed after pledging
 *                (pledgingOf "changed", as the pledging screen says it), cannot be valued
 *   price        FSDB's latest valid price of the line's ISIN (fsdb-rates.mjs), with its time
 *   value        quantity × price, to the paisa (LAS's round, as the TPI body's TotalValue)
 *   LTV          the sanction line's own (T003 LtvPct), else the collateral master's. Applied
 *                once, here, to the market value: never to SAP's or TPI's MaxLoanAmount, which
 *                already carry it
 *   eligible     Σ value × LTV ÷ 100, each line to the paisa, summed in paise
 *   shortfall    max(0, exposure − eligible), in paise
 *
 * A valuation is complete only when every figure is real: a missing or invalid price, a TPI or
 * SAP that could not be read, an LTV not set, is "Monitoring Failed", never a zero and never an
 * email. One exception: a loan with no exposure has no shortfall whatever its collateral.
 *
 * An event is one loan's episode, opened by a shortfall or a failed valuation, closed (Resolved)
 * only by a later complete valuation with no shortfall. Its status:
 *
 *   Pending            a shortfall, the customer not yet notified (not sent, or the send failed)
 *   Notified           the Initial notice was accepted by the mail server (not "delivered")
 *   Monitoring Failed  the latest valuation of it could not be completed
 *   Resolved           covered again; a later shortfall opens a new event
 */
import { pledgingOf, PLEDGING_LINE } from "../../src/utils/pledging.js";
import { round } from "./validation.mjs";

export const EVENT_STATUS = { pending: "Pending", notified: "Notified", failed: "Monitoring Failed", resolved: "Resolved" };
export const NOTICE = { initial: "Initial", reminder: "Reminder", escalation: "Escalation" };
export const DELIVERY = { accepted: "Accepted by mail server", failed: "Failed", notSent: "Not sent" };
export const EMAILS_OFF = "customer emails are disabled (COLLATERAL_MONITOR_EMAILS)";
export const EXPOSURE_NOTE =
  "Exposure is LAS's existing \"outstanding\": open principal plus interest and fees due on or before the monitoring date (SAP T008 dues). This basis needs business confirmation.";

const text = (v) => String(v ?? "").trim();
const unpadded = (v) => text(v).replace(/^0+(?=\d)/, "");
export const paise = (v) => Math.round((Number(v) || 0) * 100);
const rupees = (p) => p / 100;
const positive = (v) => (v != null && v !== "" && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
const DAY_MS = 86400000;
export const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
export const validEmail = (v) => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(text(v));
/* "r***@acme.com": for a role that may not see a customer's address. */
export const maskEmail = (v) => (validEmail(v) ? text(v).replace(/^(.)[^@]*/, "$1***") : "");

/* config/collateral-monitoring.json, with its defaults. Blank company details stay blank. */
export function monitoringConfig(raw = {}) {
  const sch = raw.scheduler || {};
  const n = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 && v !== null && v !== "" ? Number(v) : d);
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(text(sch.runTimeIst)) ? text(sch.runTimeIst) : "18:30";
  return {
    scheduler: {
      enabled: sch.enabled !== false,
      runTimeIst: time,
      checkEveryMs: Math.max(30, n(sch.checkEverySeconds, 300)) * 1000,
      startupDelayMs: n(sch.startupDelaySeconds, 120) * 1000,
      retryFailedMs: n(sch.retryFailedRunMinutes, 30) * 60000,
      lockStaleMs: Math.max(1, n(sch.lockStaleMinutes, 60)) * 60000,
    },
    reminderDays: Math.max(1, Math.floor(n(raw.reminders?.intervalDays, 3)) || 3),
    escalation: { minIncreaseAmount: positive(raw.escalation?.minIncreaseAmount), minIncreasePercent: positive(raw.escalation?.minIncreasePercent) },
    companyName: text(raw.email?.companyName),
    contactDetails: text(raw.email?.contactDetails),
  };
}

/* What the notice's footer lacks in the config: [] when both are set. */
export const configGaps = (cfg) =>
  [!cfg.companyName && "the company name", !cfg.contactDetails && "the contact details"].filter(Boolean).map((g) => `${g} (email.${g.includes("company") ? "companyName" : "contactDetails"})`);

/*
 * The loans to monitor, from the workspace (sap-workspace.mjs) and the schedule financeOf builds
 * from T008 (customer-finance.mjs), as of `today`. Each: { key, companyCode, srNo, sanctionNo,
 * customerNo, customerName, proposal, drawdowns, outstanding, outstandingPrincipal } (rupees;
 * null when the schedule could not be read). `exposureOf(lines, today)` is customer-finance's.
 */
export function loansOf(s, schedule, today, exposureOf) {
  return s.proposals
    .filter((p) => p.stage === 80 && text(p.sapSrNo))
    .map((p) => {
      const draws = s.requests.filter((r) => r.proposalId === p.id && r.sapInstrument?.number);
      const deals = new Set(draws.map((r) => `${r.sapInstrument.companyCode}/${unpadded(r.sapInstrument.number)}`));
      const lines = schedule && schedule.filter((l) => deals.has(String(l.id).split("/").slice(0, 2).join("/")));
      const exposure = lines ? exposureOf(lines, today) : null;
      return {
        key: `${text(p.companyCode).toUpperCase()}/${unpadded(p.sapSrNo)}`,
        companyCode: p.companyCode,
        srNo: unpadded(p.sapSrNo),
        sanctionNo: unpadded(p.sanctionNo),
        customerNo: unpadded(p.partner),
        customerName: text(p.partnerDesc),
        proposal: p,
        drawdowns: draws.map((r) => ({ srNo: unpadded(r.sapSrNo), deal: unpadded(r.sapInstrument.number), status: r.status })),
        outstanding: exposure ? exposure.outstanding : null,
        outstandingPrincipal: exposure ? exposure.outstandingPrincipal : null,
      };
    });
}

/* The ISINs a loan's lines may need priced: the sanction's (master's) and TPI's. */
export const isinsOf = (loan, pledging, masterOf = () => null) => [
  ...(loan.proposal.collateralLines || []).map((l) => l.isin || masterOf(l.securityClass)?.isin),
  ...pledgingOf(loan.proposal, pledging).lines.map((l) => masterOf(l.security)?.isin || l.isin),
].map((v) => text(v).toUpperCase()).filter(Boolean);

/*
 * One loan's valuation: { complete, failure, pledgingStatus, lines, currentValue, eligibleValue,
 * shortfall, outstanding, outstandingPrincipal, valuationDate } (rupees). `pledging`: TPI's list
 * ({ records, truncated } or { error }); `masterOf(class)`: the collateral master's { isin,
 * ltvPercent, longName }; `prices`: { rates: Map isin → FSDB rate, unavailable: Map isin →
 * reason, error }.
 */
export function valueLoan(loan, { pledging, masterOf = () => null, prices }) {
  const p = loan.proposal;
  const base = { outstanding: loan.outstanding, outstandingPrincipal: loan.outstandingPrincipal, lines: [], currentValue: null, eligibleValue: null, shortfall: null, valuationDate: "" };
  const failed = (failure, extra = {}) => {
    // Nothing owed: no shortfall, whatever could or could not be valued.
    if (loan.outstanding != null && paise(loan.outstanding) === 0) return { ...base, ...extra, complete: true, shortfall: 0, note: failure };
    return { ...base, ...extra, complete: false, failure };
  };
  if (loan.outstanding == null) return failed("The outstanding could not be read from SAP's dues (T008).");
  if (pledging?.error) return failed(`TPI's collateral pledging could not be read: ${pledging.error}`, { pledgingStatus: "TPI not readable" });
  const view = pledgingOf(p, pledging);
  const pledgingStatus = view.label;
  if (view.code === "none")
    return failed(
      pledging?.truncated
        ? `TPI's pledging list is truncated and does not show Request Id ${loan.srNo}, so its pledged collateral cannot be valued.`
        : `TPI holds no pledging record for Request Id ${loan.srNo}, so there is no pledged collateral to value.`,
      { pledgingStatus },
    );
  if (view.code === "changed")
    return failed("Collateral changed after pledging: the sanction's securities or quantities are no longer the ones TPI pledged. Reconcile them before it can be valued.", { pledgingStatus });
  // Collateral added after approval counts once the checker approves it (human, 2026-11-04).
  /* By TPI's LineNo (T003's line number, human 2026-11-16): a security pledged again leaves its
     earlier, approved line counted while the new one awaits. A TPI line without one, by security. */
  const pendingLines = p.pendingCollateralLines || [];
  const awaitingNos = new Set(pendingLines.map((l) => unpadded(l.lineNo)).filter(Boolean));
  const awaitingSecs = new Set(pendingLines.map((l) => unpadded(l.securityClass)));
  const isAwaiting = (l) => (text(l.lineNo) ? awaitingNos.has(unpadded(l.lineNo)) : awaitingSecs.has(unpadded(text(l.security))));
  // Extra pledged: only the TPI lines of the sanction's own lines are valued, not the extra ones.
  const pledged = (view.code === "extra" ? view.matched : view.lines).filter((l) => text(l.status) === PLEDGING_LINE.pledged && !isAwaiting(l));
  if (!pledged.length) return failed(`No collateral line of Request Id ${loan.srNo} is Pledged in TPI (${pledgingStatus}).`, { pledgingStatus });

  const problems = [];
  const lines = pledged.map((l) => {
    const cls = text(l.security);
    const own =
      (text(l.lineNo) && (p.collateralLines || []).find((c) => text(c.lineNo) && unpadded(c.lineNo) === unpadded(l.lineNo))) ||
      (p.collateralLines || []).find((c) => unpadded(c.securityClass || c.securityId) === unpadded(cls));
    const m = masterOf(cls);
    const isin = text(own?.isin || m?.isin || l.isin).toUpperCase();
    const ltvPercent = positive(own?.ltvPercent) ?? positive(m?.ltvPercent);
    const quantity = positive(l.quantity);
    const rate = isin ? prices?.rates?.get(isin) : null;
    const row = {
      lineNo: text(l.lineNo || own?.lineNo),
      security: cls,
      name: text(own?.name) || text(m?.longName) || cls,
      isin,
      quantity,
      price: rate?.price ?? null,
      priceTime: rate?.time || "",
      priceTimeIst: rate?.timeIst || "",
      priceDate: rate?.valuationDate || "",
      ltvPercent,
      ltvSource: positive(own?.ltvPercent) != null ? "Sanction line" : ltvPercent != null ? "Collateral master" : "",
      value: null,
      eligible: null,
    };
    if (!isin) problems.push(`${cls}: no ISIN in the collateral master`);
    if (quantity == null) problems.push(`${cls}: no pledged quantity`);
    if (ltvPercent == null || ltvPercent > 100) problems.push(`${cls}: no LTV on the sanction line or in the collateral master`);
    if (isin && !rate) problems.push(prices?.error ? "" : prices?.unavailable?.get(isin) || `Valuation unavailable for ${isin}.`);
    if (rate && quantity != null && ltvPercent != null) {
      row.value = round(quantity * rate.price);
      row.eligible = round((row.value * ltvPercent) / 100);
    }
    return row;
  });
  const sumOf = (k) => (lines.every((l) => l[k] != null) ? rupees(lines.reduce((t, l) => t + paise(l[k]), 0)) : null);
  const at = { pledgingStatus, lines, currentValue: sumOf("value"), eligibleValue: sumOf("eligible") };
  if (prices?.error) return failed(`FSDB market prices could not be read: ${prices.error}`, at);
  if (problems.filter(Boolean).length) return failed(problems.filter(Boolean).join(" "), at);
  const valuationDate = lines.map((l) => l.priceDate).filter(Boolean).sort()[0] || "";
  const shortfall = rupees(Math.max(0, paise(loan.outstanding) - paise(at.eligibleValue)));
  return { ...base, ...at, complete: true, shortfall, valuationDate };
}

/* An event's status, from what it holds. */
export function statusOf(e) {
  if (e.resolvedAt) return EVENT_STATUS.resolved;
  if (e.history[0] && !e.history[0].complete) return EVENT_STATUS.failed;
  return e.initialNotifiedAt ? EVENT_STATUS.notified : EVENT_STATUS.pending;
}

/* A new event for a loan, opened by this run. */
export function openEvent(loan, { runId, date, at }, taken = new Set()) {
  let id = `CSF-${text(loan.companyCode)}-${loan.srNo}-${date.replaceAll("-", "")}`;
  for (let n = 2; taken.has(id); n++) id = `CSF-${text(loan.companyCode)}-${loan.srNo}-${date.replaceAll("-", "")}-${n}`;
  return {
    id,
    loanKey: loan.key,
    companyCode: loan.companyCode,
    srNo: loan.srNo,
    openedOn: date,
    openedAt: at,
    openedRunId: runId,
    status: EVENT_STATUS.pending,
    initialNotifiedAt: "",
    lastNotifiedAt: "",
    lastNotifiedOn: "",
    notifiedShortfall: null,
    resolvedAt: "",
    resolvedOn: "",
    resolution: "",
    recipient: null,
    notifications: [],
    history: [],
  };
}

/*
 * Records one run's valuation on the event (its current figures, and a history entry, newest
 * first; earlier entries are never changed) and resolves it when complete with no shortfall.
 */
export function observe(e, loan, v, { runId, date, at }) {
  const prev = e.history.find((h) => h.complete && h.shortfall != null);
  Object.assign(e, {
    customerNo: loan.customerNo,
    customerName: loan.customerName,
    sanctionNo: loan.sanctionNo,
    drawdowns: loan.drawdowns,
    outstanding: v.outstanding,
    outstandingPrincipal: v.outstandingPrincipal,
    currentValue: v.currentValue,
    eligibleValue: v.eligibleValue,
    shortfall: v.shortfall,
    valuationDate: v.valuationDate,
    monitoringDate: date,
    lastRunId: runId,
    pledgingStatus: v.pledgingStatus || "",
    failure: v.complete ? "" : v.failure,
    lines: v.lines,
  });
  e.history.unshift({
    runId,
    date,
    at,
    complete: v.complete,
    outstanding: v.outstanding,
    outstandingPrincipal: v.outstandingPrincipal,
    currentValue: v.currentValue,
    eligibleValue: v.eligibleValue,
    shortfall: v.shortfall,
    // The change since the last complete valuation: an increase is recorded, escalated or not.
    change: v.complete && prev ? rupees(paise(v.shortfall) - paise(prev.shortfall)) : null,
    valuationDate: v.valuationDate,
    failure: v.complete ? "" : v.failure,
    ...(v.note && { note: v.note }),
  });
  if (v.complete && paise(v.shortfall) === 0) {
    e.resolvedAt = at;
    e.resolvedOn = date;
    const hadShortfall = e.history.some((h) => h.complete && paise(h.shortfall) > 0);
    e.resolution = paise(v.outstanding) === 0 ? "Nothing outstanding" : hadShortfall ? "Collateral cover restored" : "Valued in full: no shortfall";
  }
  e.status = statusOf(e);
  return e;
}

/* The notice this run owes the customer, or null. Only a complete valuation with a shortfall. */
export function noticeDue(e, v, cfg, date) {
  if (!v.complete || !(paise(v.shortfall) > 0) || e.resolvedAt) return null;
  if (!e.initialNotifiedAt) return NOTICE.initial;
  const { minIncreaseAmount, minIncreasePercent } = cfg.escalation;
  const base = paise(e.notifiedShortfall);
  const grown = paise(v.shortfall) - base;
  if (grown > 0 && ((minIncreaseAmount != null && grown >= paise(minIncreaseAmount)) || (minIncreasePercent != null && base > 0 && (grown / base) * 100 >= minIncreasePercent)))
    return NOTICE.escalation;
  if (e.lastNotifiedOn && daysBetween(e.lastNotifiedOn, date) >= cfg.reminderDays) return NOTICE.reminder;
  return null;
}

/* Records a notice's attempt; an accepted one marks the event notified. */
export function recordNotice(e, attempt, v) {
  const last = e.notifications[0];
  // The same notice not sent for the same reason the same day (a Run now again): kept once.
  const repeat = attempt.status === DELIVERY.notSent && last && last.status === attempt.status && last.type === attempt.type && last.monitoringDate === attempt.monitoringDate && last.reason === attempt.reason;
  if (!repeat) e.notifications.unshift(attempt);
  if (attempt.status === DELIVERY.accepted) {
    if (!e.initialNotifiedAt) e.initialNotifiedAt = attempt.attemptAt;
    e.lastNotifiedAt = attempt.attemptAt;
    e.lastNotifiedOn = attempt.monitoringDate;
    e.notifiedShortfall = v.shortfall;
  }
  e.status = statusOf(e);
  return e;
}

/* An event as a role may see it: the customer's address masked unless `fullEmail`. */
export function eventView(e, { fullEmail }) {
  const mail = (v) => (fullEmail ? v || "" : maskEmail(v));
  return {
    ...e,
    recipient: e.recipient && { ...e.recipient, email: mail(e.recipient.email) },
    notifications: e.notifications.map((n) => ({ ...n, recipient: mail(n.recipient) })),
  };
}
