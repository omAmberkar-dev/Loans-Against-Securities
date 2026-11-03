/*
 * Collateral shortfall monitoring (human, 2026-11-03): what the daily run found
 * (server/integrations/collateral-monitor.mjs), one row per event: a loan's shortfall episode, or
 * a valuation that could not be completed. It replaced the "Margin & risk monitor" page, whose
 * figures came from in-app pledges and prices SAP mode never fills, so it showed every facility
 * in shortfall: one margin screen, from SAP, TPI and FSDB.
 *
 * Read from GET /api/collateral-monitoring when the page opens and after Run now; no timer. Run
 * now is the checker's (the server says canRun). A customer's email address is shown in full only
 * to the roles the server allows; the others see it masked. Nothing here changes a sanction or a
 * drawdown, sells a security or resolves an event: a later run resolves it.
 */
import React, { useEffect, useState } from "react";
import { Play } from "lucide-react";
import { getCollateralMonitoring, runCollateralMonitoring } from "../api/endpoints.js";
import { StatusBadge } from "../components/Badge.jsx";
import { Button } from "../components/Button.jsx";
import { Loader } from "../components/Loader.jsx";
import { Modal } from "../components/Modal.jsx";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { details, section } from "../modals/details/detailsGrid.jsx";
import { date, dateTime, num } from "../utils/format.js";

export const STATUSES = ["Pending", "Notified", "Resolved", "Monitoring Failed"];
const TONE = { Pending: "amber", Notified: "blue", Resolved: "green", "Monitoring Failed": "red" };
const DELIVERY_TONE = { "Accepted by mail server": "green", Failed: "red", "Not sent": "amber" };
const amount = (v) => (v == null ? "—" : num(v));
const qty = (v) => (v == null ? "—" : Number(v).toLocaleString("en-IN", { maximumFractionDigits: 3 }));
const when = (v) => (v ? dateTime(v) : "—");
const notified = (e) => (e.initialNotifiedAt ? `${when(e.initialNotifiedAt)} / ${when(e.lastNotifiedAt)}` : "Not notified");

const COLS = [
  { key: "customerNo", label: "Customer No" },
  { key: "customerName", label: "Customer Name", render: (e) => <b>{e.customerName || "—"}</b>, export: (e) => e.customerName },
  { key: "sanctionNo", label: "Sanction No", render: (e) => e.sanctionNo || "—" },
  { key: "outstanding", label: "Outstanding Loan Amount (₹)", render: (e) => amount(e.outstanding), export: (e) => e.outstanding ?? "" },
  { key: "eligibleValue", label: "Eligible Collateral Value (₹)", render: (e) => amount(e.eligibleValue), export: (e) => e.eligibleValue ?? "" },
  { key: "shortfall", label: "Collateral Shortfall (₹)", render: (e) => amount(e.shortfall), export: (e) => e.shortfall ?? "" },
  { key: "valuationDate", label: "Valuation Date", render: (e) => (e.valuationDate ? date(e.valuationDate) : "—"), export: (e) => (e.valuationDate ? date(e.valuationDate) : "") },
  { key: "notified", label: "Initial / Last Notification Date", render: notified, export: notified },
  { key: "status", label: "Status", render: (e) => <StatusBadge tone={TONE[e.status]}>{e.status}</StatusBadge>, export: (e) => e.status },
];

/* The last run, in a line: when, what came of it, and its counts. */
function runLine(r) {
  const c = r.counts || {};
  const counts = r.status === "Failed" || r.status === "Running" ? "" : ` · ${c.loans ?? 0} loans: ${c.shortfall ?? 0} in shortfall, ${c.sufficient ?? 0} covered, ${c.resolved ?? 0} resolved, ${c.failed ?? 0} not valued${c.errors ? `, ${c.errors} errors` : ""}`;
  return `Last run ${r.runId} for ${date(r.dateKey)} (${r.trigger}${r.by && r.by !== "system" ? ` by ${r.by}` : ""}), ${when(r.finishedAt || r.startedAt)}: ${r.status}${counts}.`;
}

export function CollateralShortfallPage() {
  const [view, setView] = useState(null),
    [failure, setFailure] = useState(""),
    [running, setRunning] = useState(false),
    [outcome, setOutcome] = useState(""),
    [open, setOpen] = useState(null);
  const load = () =>
    getCollateralMonitoring().then(
      (v) => (setView(v), setFailure("")),
      (e) => setFailure(e.message),
    );
  useEffect(() => {
    load();
  }, []);
  async function runNow() {
    setRunning(true);
    setOutcome("");
    setFailure("");
    try {
      const r = await runCollateralMonitoring();
      setOutcome(runLine(r.run));
    } catch (e) {
      setFailure(e.message);
    }
    await load();
    setRunning(false);
  }
  const cfg = view?.config;
  const last = view?.runs?.[0];
  const event = open && view?.events.find((e) => e.id === open);
  return (
    <>
      <Panel
        title="Collateral shortfall monitoring"
        subtitle={
          cfg
            ? `Each active loan's pledged securities at FSDB's price against its outstanding, daily at ${cfg.runTimeIst} IST (provisional). Reminders every ${cfg.reminderDays} days (provisional).`
            : "Each active loan's pledged securities at FSDB's price against its outstanding."
        }
        action={
          view?.canRun && (
            <Button onClick={runNow} loading={running} aria-busy={running || undefined} tip="Value every active loan now, and send the notices still owed">
              <Play size={14} />
              {running ? "Running…" : "Run now"}
            </Button>
          )
        }
      >
        {failure && (
          <div className="error" role="alert">
            {failure}
          </div>
        )}
        {!view && !failure && (
          <p className="ld-busy">
            <Loader label="Reading the monitoring store" /> Reading the monitoring results…
          </p>
        )}
        {cfg && !cfg.emailsEnabled && (
          <p className="notice amber" role="note">
            Customer emails are disabled (COLLATERAL_MONITOR_EMAILS is not "on"). Each run still values every loan and records its events, and every
            notice is recorded as Not sent; the Initial notice is sent on the first run after emails are switched on.
          </p>
        )}
        {cfg?.emailsEnabled && !cfg.transportReady && (
          <p className="notice amber" role="note">
            Customer emails are on, but SMTP is not configured (SMTP_HOST, SMTP_USER, SMTP_PASS): no notice can be sent.
          </p>
        )}
        {cfg?.gaps?.length > 0 && (
          <p className="notice amber" role="note">
            The notice's footer is incomplete: {cfg.gaps.join(" and ")} {cfg.gaps.length > 1 ? "are" : "is"} not set in config/collateral-monitoring.json, so no
            customer email is sent.
          </p>
        )}
        {view?.running && <p className="notice">A run is under way ({view.running.runId}), started {when(view.running.startedAt)}.</p>}
        {outcome && <p className="notice">{outcome}</p>}
        {last ? (
          <p className={last.status === "Failed" ? "error" : "notice"} role="status">
            {runLine(last)}
            {last.errors?.length > 0 && ` ${last.errors.join(" ")}`}
          </p>
        ) : (
          view && <p className="notice">No monitoring run yet.</p>
        )}
        {view && (
          <Table
            cols={COLS}
            rows={view.events}
            name="Collateral shortfall events"
            filterKey="status"
            filters={STATUSES}
            exportLabel
            onRow={(e) => setOpen(e.id)}
          />
        )}
        {view?.exposureNote && <p className="muted">{view.exposureNote}</p>}
      </Panel>
      {event && <EventPreview e={event} onClose={() => setOpen(null)} />}
    </>
  );
}

const lineCols = [
  { key: "security", label: "Security", render: (l) => <b>{l.name && l.name !== l.security ? `${l.name} (${l.security})` : l.security}</b>, export: (l) => `${l.name} (${l.security})` },
  { key: "isin", label: "ISIN" },
  { key: "quantity", label: "Quantity", render: (l) => qty(l.quantity) },
  { key: "price", label: "Latest price (₹)", render: (l) => amount(l.price) },
  { key: "priceTimeIst", label: "Price time (IST)", render: (l) => l.priceTimeIst || "—" },
  { key: "value", label: "Current value (₹)", render: (l) => amount(l.value) },
  { key: "ltvPercent", label: "LTV (%)", render: (l) => (l.ltvPercent == null ? "—" : `${l.ltvPercent}%${l.ltvSource ? ` · ${l.ltvSource}` : ""}`) },
  { key: "eligible", label: "Eligible value (₹)", render: (l) => amount(l.eligible) },
];
const noticeCols = [
  { key: "type", label: "Type" },
  { key: "recipient", label: "Recipient", render: (n) => n.recipient || "—" },
  { key: "attemptAt", label: "Attempted", render: (n) => when(n.attemptAt), export: (n) => when(n.attemptAt) },
  { key: "status", label: "Status", render: (n) => <StatusBadge tone={DELIVERY_TONE[n.status]}>{n.status}</StatusBadge>, export: (n) => n.status },
  { key: "messageId", label: "Message id", render: (n) => n.messageId || "—" },
  { key: "reason", label: "Failure / reason", render: (n) => n.error || n.reason || "—", export: (n) => n.error || n.reason || "" },
];
const historyCols = [
  { key: "date", label: "Monitoring date", render: (h) => date(h.date), export: (h) => date(h.date) },
  { key: "outstanding", label: "Outstanding (₹)", render: (h) => amount(h.outstanding) },
  { key: "eligibleValue", label: "Eligible (₹)", render: (h) => amount(h.eligibleValue) },
  { key: "shortfall", label: "Shortfall (₹)", render: (h) => amount(h.shortfall) },
  { key: "change", label: "Change (₹)", render: (h) => (h.change == null ? "—" : `${h.change > 0 ? "+" : ""}${num(h.change)}`) },
  { key: "valuationDate", label: "Valuation date", render: (h) => (h.valuationDate ? date(h.valuationDate) : "—") },
  { key: "result", label: "Result", render: (h) => (h.complete ? "Valued" : h.failure), export: (h) => (h.complete ? "Valued" : h.failure) },
];

/* One event: customer, loan, collateral, shortfall, notices and the daily history. */
function EventPreview({ e, onClose }) {
  const rows = (list, id) => (list || []).map((x, i) => ({ ...x, id: `${id(x)}-${i}` }));
  return (
    <Modal wide="preview" art="collateral" title={`Collateral shortfall · Sanction ${e.sanctionNo || e.srNo}`} subtitle={[e.customerName, e.id].filter(Boolean).join(" · ")} onClose={onClose}>
      <div className="modal-body">
        <div className="detail-heading">
          <StatusBadge tone={TONE[e.status]}>{e.status}</StatusBadge>
          <span>{e.failure || (e.resolvedAt ? `${e.resolution} on ${date(e.resolvedOn)}.` : "")}</span>
        </div>
        {details(
          [
            ["Customer No", e.customerNo],
            ["Customer name", e.customerName],
            ["Registered email (SAP)", e.recipient?.email],
            ["Email issue", e.emailIssue],
          ],
          "Customer",
        )}
        {details(
          [
            ["Company code", e.companyCode],
            ["Sanction No", e.sanctionNo],
            ["Request Id (SrNo)", e.srNo],
            ["Drawdowns", (e.drawdowns || []).map((d) => `${d.deal} (${d.srNo}, ${d.status})`).join(", ")],
            ["Outstanding loan amount (₹)", e.outstanding != null && num(e.outstanding), "is-total"],
            ["Outstanding principal (₹)", e.outstandingPrincipal != null && num(e.outstandingPrincipal)],
            ["Pledging status (TPI)", e.pledgingStatus],
          ],
          "Loan",
        )}
        {section(
          "Collateral lines (Pledged in TPI)",
          e.lines?.length ? <Table cols={lineCols} rows={rows(e.lines, (l) => l.security)} name="Collateral lines" plain /> : <p className="muted">No pledged line could be valued.</p>,
        )}
        {details(
          [
            ["Current value (₹)", e.currentValue != null && num(e.currentValue)],
            ["Total eligible value (₹)", e.eligibleValue != null && num(e.eligibleValue), "is-total"],
            ["Collateral shortfall (₹)", e.shortfall != null && num(e.shortfall), "is-total"],
            ["Valuation date", e.valuationDate],
            ["Monitoring date", e.monitoringDate],
            ["Opened", e.openedOn],
            ["Initial notice", e.initialNotifiedAt && when(e.initialNotifiedAt)],
            ["Last notice", e.lastNotifiedAt && when(e.lastNotifiedAt)],
            ["Resolved", e.resolvedOn],
            ["Status", e.status],
          ],
          "Shortfall",
        )}
        {section(
          "Notification history",
          e.notifications?.length ? <Table cols={noticeCols} rows={rows(e.notifications, (n) => n.id)} name="Notification history" plain /> : <p className="muted">No notice owed yet.</p>,
        )}
        {section("Daily history", <Table cols={historyCols} rows={rows(e.history, (h) => h.runId)} name="Daily history" plain />)}
      </div>
      <footer className="modal-foot">
        <Button secondary onClick={onClose}>
          Close
        </Button>
      </footer>
    </Modal>
  );
}
