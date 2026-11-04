/*
 * The navbar's bell (human, 2026-10-27): what needs this user, across every stage, read from
 * the workspace as SAP holds it (each refresh reads it again), so nothing is stored.
 *
 *   checker  "Waiting for your decision": applications, drawdowns, customer requests and
 *            receipts pending approval, never their own (four eyes)
 *   maker    "Sent back to you": the same records reversed (pushed back) for correction
 *   both     "Recent decisions": approvals and rejections of the last 7 days
 *
 * The badge counts what needs action. Each item opens its record (an application) or its
 * screen.
 */
import React, { useEffect, useRef, useState } from "react";
import { Bell, CheckCircle2, Clock, Undo2, XCircle } from "lucide-react";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { unpadded } from "../forms/workflowForms.js";
import { date, num } from "../utils/format.js";
import { isPledged } from "../utils/pledging.js";
import { applicationId } from "../utils/display.js";

const RECENT_DAYS = 7;
const day = (v) => String(v || "").slice(0, 10);
const recent = (v) => {
  const t = Date.parse(day(v) + "T00:00:00");
  return !Number.isNaN(t) && Date.now() - t <= RECENT_DAYS * 86400000;
};
const amount = (v) => (v == null ? "" : `₹${num(v)}`);

/* Every notification for this user: { id, kind ("action" | "update"), tone, title, detail, on, open }. */
export function notificationsOf({ data, user, checker, maker }) {
  const me = String(user?.username || "").toLowerCase();
  const mine = (by) => String(by || "").toLowerCase() === me;
  const items = [];
  const add = (item) => items.push(item);
  const proposals = data?.proposals || [];
  const drawdowns = (data?.requests || []).filter((r) => r.type === "Drawdown");
  const receipts = data?.receipts || [];
  const customers = data?.customerRequests || [];
  const applicationName = (p) => `Application ${applicationId(p.sapSrNo || p.id)}`;
  const facilityOf = (r) => proposals.find((p) => p.id === r.proposalId);

  for (const p of proposals) {
    const who = p.partnerDesc || "";
    const open = { page: "proposals", modal: { type: "proposal", id: p.id } };
    // Only once TPI has pledged its collateral (human, 2026-11-03: src/utils/pledging.js).
    if (checker && [10, 20, 30].includes(p.stage) && !p.returned && !mine(p.createdBy) && isPledged(p, data?.pledging))
      add({ id: "app-pending-" + p.id, kind: "action", tone: "pending", title: `${applicationName(p)} is waiting for your approval`, detail: [who, amount(p.requested)], on: p.createdAt, open });
    if (maker && p.returned)
      add({ id: "app-back-" + p.id, kind: "action", tone: "back", title: `${applicationName(p)} was pushed back to you`, detail: [who, p.returnReason], on: p.returnedOn, open });
    if (p.stage === 99 && recent(p.rejectedOn))
      add({ id: "app-rej-" + p.id, kind: "update", tone: "rejected", title: `${applicationName(p)} was rejected`, detail: [who, p.rejectionReason], on: p.rejectedOn, open });
    if (p.approvedOn && p.stage !== 99 && recent(p.approvedOn))
      add({ id: "app-ok-" + p.id, kind: "update", tone: "approved", title: `${applicationName(p)} was approved`, detail: [who, p.sanctionNo && `Sanction No ${p.sanctionNo}`], on: p.approvedOn, open });
  }

  for (const r of drawdowns) {
    const name = `Drawdown request ${r.sapSrNo || r.id}`;
    const who = [facilityOf(r)?.partnerDesc, amount(r.amount)];
    const open = { page: "loans", tab: checker && !maker ? "requests" : undefined };
    if (checker && r.status === "Pending" && !mine(r.createdBy))
      add({ id: "dd-pending-" + r.id, kind: "action", tone: "pending", title: `${name} is waiting for your approval`, detail: who, on: r.createdAt, open });
    if (maker && ["Reversed", "Returned"].includes(r.status))
      add({ id: "dd-back-" + r.id, kind: "action", tone: "back", title: `${name} was pushed back to you`, detail: [...who, r.reason], on: r.decidedOn, open });
    if (r.status === "Rejected" && recent(r.decidedOn))
      add({ id: "dd-rej-" + r.id, kind: "update", tone: "rejected", title: `${name} was rejected`, detail: [...who, r.reason], on: r.decidedOn, open });
    if (r.status === "Approved" && recent(r.decidedOn))
      add({ id: "dd-ok-" + r.id, kind: "update", tone: "approved", title: `${name} was approved`, detail: [...who, r.sapInstrument?.number && `Drawdown No ${r.sapInstrument.number}`], on: r.decidedOn, open });
  }

  for (const c of customers) {
    const name = `Customer ${c.name || c.id}`;
    const open = { page: "customers" };
    if (checker && c.status === "Pending" && !mine(c.createdBy))
      add({ id: "cus-pending-" + c.id, kind: "action", tone: "pending", title: `${name} is waiting for your approval`, detail: [c.type], on: c.createdAt, open });
    if (maker && ["Reversed", "Returned"].includes(c.status))
      add({ id: "cus-back-" + c.id, kind: "action", tone: "back", title: `${name} was sent back to you`, detail: [c.returnRemarks], on: c.returnedAt || c.reversedAt, open });
    if (c.status === "Rejected" && recent(c.rejectedAt))
      add({ id: "cus-rej-" + c.id, kind: "update", tone: "rejected", title: `${name} was rejected`, detail: [c.rejectionReason], on: c.rejectedAt, open });
    if (c.status === "Approved" && recent(c.approvedAt))
      add({ id: "cus-ok-" + c.id, kind: "update", tone: "approved", title: `${name} was approved`, detail: [c.sapCustomer && `BP ${unpadded(c.sapCustomer)}`], on: c.approvedAt, open });
  }

  for (const r of receipts) {
    const name = `Receipt ${r.srNo || r.id}`;
    const who = [r.customerName, amount(r.amount)];
    const open = { page: "collections" };
    if (checker && r.status === "Pending" && !mine(r.createdBy))
      add({ id: "rc-pending-" + r.id, kind: "action", tone: "pending", title: `${name} is waiting for your approval`, detail: who, on: r.createdOn, open });
    if (maker && r.status === "Reversed")
      add({ id: "rc-back-" + r.id, kind: "action", tone: "back", title: `${name} was sent back to you`, detail: [...who, r.reason], on: r.returnedOn, open });
    if (r.status === "Rejected" && recent(r.rejectedOn))
      add({ id: "rc-rej-" + r.id, kind: "update", tone: "rejected", title: `${name} was rejected`, detail: [...who, r.reason], on: r.rejectedOn, open });
    if (["Approved", "Allocated"].includes(r.status) && recent(r.approvedOn))
      add({ id: "rc-ok-" + r.id, kind: "update", tone: "approved", title: `${name} was approved`, detail: who, on: r.approvedOn, open });
  }

  // Newest first.
  return items.sort((a, b) => day(b.on).localeCompare(day(a.on)));
}

const ICONS = { pending: Clock, back: Undo2, rejected: XCircle, approved: CheckCircle2 };

export function NotificationBell() {
  const workspace = useWorkspace();
  const { go, setModal, setTab } = workspace;
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const items = notificationsOf(workspace);
  const actions = items.filter((i) => i.kind === "action"),
    updates = items.filter((i) => i.kind === "update");

  // Closed by a click elsewhere or Escape.
  useEffect(() => {
    if (!open) return;
    const away = (e) => !box.current?.contains(e.target) && setOpen(false);
    const esc = (e) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const follow = (item) => {
    setOpen(false);
    go(item.open.page);
    if (item.open.tab) setTab(item.open.tab);
    if (item.open.modal) setModal(item.open.modal);
  };
  const list = (title, rows, empty) => (
    <section>
      <h4>
        {title} <span>{rows.length}</span>
      </h4>
      {rows.length ? (
        <ul>
          {rows.map((i) => {
            const Icon = ICONS[i.tone];
            return (
              <li key={i.id}>
                <button type="button" onClick={() => follow(i)}>
                  <i className={"nb-icon " + i.tone}>
                    <Icon size={15} aria-hidden="true" />
                  </i>
                  <span>
                    <b>{i.title}</b>
                    {i.detail.filter(Boolean).length > 0 && <small>{i.detail.filter(Boolean).join(" · ")}</small>}
                  </span>
                  {i.on && <time>{date(i.on)}</time>}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="nb-empty">{empty}</p>
      )}
    </section>
  );

  return (
    <div className="nb" ref={box}>
      <button
        aria-label={actions.length ? `Notifications: ${actions.length} need your attention` : "Notifications"}
        aria-expanded={open}
        data-tip="Notifications"
        className="icon-button notify"
        onClick={() => setOpen(!open)}
      >
        <Bell size={17} />
        {actions.length > 0 && <b className="nb-count">{actions.length > 99 ? "99+" : actions.length}</b>}
      </button>
      {open && (
        <div className="nb-panel" role="dialog" aria-label="Notifications">
          <header>
            <h3>Notifications</h3>
          </header>
          <div className="nb-body">
            {list(workspace.checker && !workspace.maker ? "Waiting for your decision" : workspace.maker && !workspace.checker ? "Sent back to you" : "Needs your attention", actions, "Nothing needs you right now.")}
            {list(`Recent decisions · last ${RECENT_DAYS} days`, updates, "No approvals or rejections in the last week.")}
          </div>
        </div>
      )}
    </div>
  );
}
