/*
 * What needs this user, across every stage, read from the workspace as SAP holds it (the navbar bell's
 * list, NotificationBell.jsx):
 *
 *   checker  "Waiting for your decision": applications, drawdowns, customer requests and
 *            receipts pending approval, never their own (four eyes)
 *   maker    "Sent back to you": the same records reversed (pushed back) for correction
 *   both     "Recent decisions": approvals and rejections of the last 7 days
 *
 * Each item: { id, kind ("action" | "update"), tone, title, detail, on, open: { page, tab?, modal? } }.
 */
import { unpadded } from "../forms/workflowForms.js";
import { num } from "../utils/format.js";
import { isPledged } from "../utils/pledging.js";
import { applicationId } from "../utils/display.js";

export const RECENT_DAYS = 7;
const day = (v) => String(v || "").slice(0, 10);
const recent = (v) => {
  const t = Date.parse(day(v) + "T00:00:00");
  return !Number.isNaN(t) && Date.now() - t <= RECENT_DAYS * 86400000;
};
const amount = (v) => (v == null ? "" : `${num(v)}`);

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
