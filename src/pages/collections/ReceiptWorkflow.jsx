/*
 * The receipt workflow on the Collections page (named "Collections & invoicing" until
 * 2026-10-13): the maker creates and submits receipts; the checker approves or rejects
 * them and is the only role that allocates an approved one (no second approval); both
 * view the allocations. A maker sees Create Receipt, Approved Receipts and Allocated
 * (read-only); a checker sees Receipts to be Approved and Approved Receipts, allocates on
 * the separate Allocations page (AllocationsPage.jsx) and reports invoices on the
 * separate Invoicing page (InvoicingPage.jsx). (An admin holds both roles and sees both
 * sets of tabs.) Every list reads the workspace's receipts (data.receipts), so both roles see the same records. The server enforces who
 * may allocate (permissions.mjs receiptAllocate); the screens only follow it.
 */
import React, { useState } from "react";
import { Badge } from "../../components/Badge.jsx";
import { Panel } from "../../components/Panel.jsx";
import { Table } from "../../components/Table.jsx";
import { sanctionTree } from "../../tables/tree.jsx";
import { Tabs } from "../../components/Tabs.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { date, num } from "../../utils/format.js";
import { CreateReceiptTab } from "./CreateReceiptTab.jsx";
import { ReceiptAmountLink, allocatedOf } from "./ReceiptAmountLink.jsx";
import { RECEIPT_STATUS, purposeLabel, statusLabel, utrTypeLabel } from "./receiptCodes.js";
import "./collections.css";
import { applicationId } from "../../utils/display.js";

/* The receipt's columns, as far as the record holds them: a receipt from before this
   workflow (a bank presentation's) has no company code, sanction or UTR. */
function useReceiptColumns() {
  const { customerName } = useWorkspace();
  const dash = (v) => v || "—";
  return {
    // SAP's receipt number (SrNo); the record's id is company code / SrNo.
    id: { key: "srNo", label: "Receipt", render: (r) => r.srNo || r.id },
    companyCode: { key: "companyCode", label: "Company Code", render: (r) => dash(r.companyCode) },
    customer: {
      key: "customerName",
      label: "Customer",
      render: (r) => r.customerName || customerName(r.proposalId),
      export: (r) => r.customerName || customerName(r.proposalId),
    },
    customerCode: { key: "customerCode", label: "Customer code" },
    proposalId: { key: "proposalId", label: "Application ID", render: (r) => applicationId(r.proposalId), export: (r) => applicationId(r.proposalId) },
    sanctionNo: { key: "sanctionNo", label: "Sanction", render: (r) => dash(r.sanctionNo) },
    disbursementNo: { key: "disbursementNo", label: "Disbursement", render: (r) => dash(r.disbursementNo) },
    purpose: {
      key: "purpose",
      label: "Purpose of Collection",
      render: (r) => (r.purpose ? purposeLabel(r.purpose) : "—"),
      export: (r) => (r.purpose ? purposeLabel(r.purpose) : ""),
    },
    utr: {
      key: "utrNo",
      label: "UTR",
      render: (r) => (r.utrNo ? `${utrTypeLabel(r.utrType)} · ${r.utrNo}` : dash(r.reference)),
      export: (r) => (r.utrNo ? `${utrTypeLabel(r.utrType)} ${r.utrNo}` : r.reference || ""),
    },
    receiptDate: { key: "date", label: "Receipt Date", render: (r) => date(r.date), export: (r) => date(r.date) },
    // Once allocated, the amount links to what the receipt paid.
    amount: {
      key: "amount",
      label: "Receipt Amount (₹)",
      render: (r) => <ReceiptAmountLink receipt={r}>{num(r.amount)}</ReceiptAmountLink>,
      export: (r) => r.amount,
    },
    utrNo: {
      key: "utrNo",
      label: "UTR No.",
      render: (r) => r.utrNo || dash(r.reference),
      export: (r) => r.utrNo || r.reference || "",
    },
    utrType: { key: "utrType", label: "UTR Type", render: (r) => r.utrType ? utrTypeLabel(r.utrType) : "", export: (r) => r.utrType ? utrTypeLabel(r.utrType) : "" },
    status: {
      key: "status",
      label: "Status",
      render: (r) => <Badge>{statusLabel(r.status)}</Badge>,
      export: (r) => statusLabel(r.status),
    },
  };
}

const withTotals = (receipts) =>
  // What each receipt paid: its amount less what SAP says is left on it (ZbAmt / ZaFull). Its
  // T008 rows carry each due's running total, which counts other receipts' payments too.
  receipts.map((r) => ({ ...r, allocated: Math.round((r.amount - (r.unallocated || 0)) * 100) / 100 }));

/* Checker, tab 1: the receipts the makers submitted that no one has decided. */
function ReceiptApprovalTab() {
  const { data, setModal } = useWorkspace();
  const c = useReceiptColumns();
  const rows = data.receipts.filter((r) => r.status === RECEIPT_STATUS.awaiting);
  return (
    <Panel className="rc-card" title="Receipts to be approved" subtitle="Customer receipts pending verification before they are applied">
      <Table
        cols={[c.id, c.customer, c.customerCode, c.proposalId, c.companyCode, c.sanctionNo, c.disbursementNo, c.purpose, c.utrNo, c.utrType, c.receiptDate, c.amount, { key: "createdBy", label: "Maker" }, c.status]}
        rows={rows}
        name="Receipts awaiting approval"
        onRow={(r) => setModal({ type: "receipt", id: r.id })}
      />
      {rows.length === 0 && <p className="panel-note rc-empty-note">No receipts awaiting approval.</p>}
    </Panel>
  );
}

/* Both roles, tab 2: every approved receipt, read-only here: those still to allocate and
   those SAP holds fully allocated (ZaFull), with what each used. The checker allocates on the
   Allocations page. */
function ApprovedReceiptsTab() {
  const { checker, data, setModal } = useWorkspace();
  const c = useReceiptColumns();
  // A receipt the checker has allocated in part stays here: what it used and what is left.
  const rows = data.receipts
    .filter((r) => r.status === RECEIPT_STATUS.approved || r.status === RECEIPT_STATUS.allocated)
    .map((r) => ({ ...r, allocated: allocatedOf(r), balanceLeft: Math.round((r.amount - allocatedOf(r)) * 100) / 100 }));
  return (
    <Panel
      className="rc-card"
      title="Approved receipts"
      subtitle="Verified receipts: awaiting application against dues, or fully allocated"
    >
      <Table
        cols={[
          c.id, c.customer, c.customerCode, c.proposalId, c.companyCode, c.sanctionNo, c.disbursementNo, c.purpose, c.utrNo, c.utrType, c.receiptDate, c.amount,
          { key: "allocated", label: "Allocated (₹)", keep: true, numeric: true, render: (r) => num(r.allocated), export: (r) => r.allocated },
          {
            key: "balanceLeft",
            label: "Balance (₹)",
            keep: true,
            numeric: true,
            render: (r) => <span className={r.balanceLeft > 0 ? "rc-balance open" : "rc-balance"}>{num(r.balanceLeft)}</span>,
            export: (r) => r.balanceLeft,
          },
          { key: "approvedBy", label: "Approved by", render: (r) => r.approvedBy || "—" },
          c.status,
        ]}
        rows={rows}
        name="Approved receipts"
        onRow={(r) => setModal({ type: "receipt", id: r.id })}
      />
      {rows.length === 0 && <p className="panel-note rc-empty-note">No approved receipts yet.</p>}
    </Panel>
  );
}

/* Maker, tab 3 ("Allocated"): the allocations already made, read-only. The checker's
   are on the Allocations page (Receipts Allocated). */
const COMPLETED_TREE = sanctionTree({
  dateOf: (r) => r.allocatedOn,
  noun: ["allocated receipt", "allocated receipts"],
  repeat: ["customerName", "customerCode", "sanctionNo"],
});
function CompletedAllocationsTab() {
  const { data, setModal } = useWorkspace();
  const c = useReceiptColumns();
  const rows = withTotals(data.receipts.filter((r) => r.status === RECEIPT_STATUS.allocated));
  return (
    <Panel className="rc-card" title="Allocations" subtitle="Receipts applied against customer dues">
      <Table
        cols={[
          c.id, c.customer, c.customerCode, c.proposalId, c.companyCode, c.sanctionNo, c.disbursementNo, c.utrNo, c.utrType, c.amount,
          { key: "allocated", label: "Allocated (₹)", render: (r) => num(r.allocated) },
          { key: "unallocated", label: "Unallocated (₹)", render: (r) => num(r.unallocated) },
          {
            key: "allocatedOn",
            label: "Allocation Date",
            render: (r) => r.allocatedOn ? date(r.allocatedOn) : "—",
            export: (r) => r.allocatedOn ? date(r.allocatedOn) : "",
          },
          { key: "allocatedBy", label: "Allocated by" },
          c.status,
        ]}
        rows={rows}
        name="Allocations"
        onRow={(r) => setModal({ type: "receipt", id: r.id })}
        // Each Sanction once, its allocated receipts under it (human, 2026-11-12; tables/tree.jsx).
        tree={COMPLETED_TREE}
      />
      {rows.length === 0 && <p className="panel-note rc-empty-note">No Allocations found.</p>}
    </Panel>
  );
}

export function ReceiptWorkflow() {
  const { maker, checker } = useWorkspace();
  const items = [
    ...(maker ? [["create", "Create Receipt", CreateReceiptTab]] : []),
    ...(checker ? [["approval", "Receipts to be Approved", ReceiptApprovalTab]] : []),
    ["approved", "Approved Receipts", ApprovedReceiptsTab],
    ...(maker ? [["completed", "Allocated", CompletedAllocationsTab]] : []),
  ];
  const [active, setActive] = useState(items[0][0]);
  const Body = (items.find(([id]) => id === active) || items[0])[2];
  return (
    <div className="rc-workflow">
      <Tabs items={items.map(([id, title]) => [id, title])} active={active} onSelect={setActive} />
      <Body />
    </div>
  );
}
