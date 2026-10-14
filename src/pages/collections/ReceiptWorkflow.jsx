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
import { Tabs } from "../../components/Tabs.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { date, num } from "../../utils/format.js";
import { CreateReceiptTab } from "./CreateReceiptTab.jsx";
import { RECEIPT_STATUS, purposeLabel, statusLabel, utrTypeLabel } from "./receiptCodes.js";
import "./collections.css";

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
      render: (r) => (
        <>
          {r.customerName || customerName(r.proposalId)}
          <small>{r.customerCode || r.proposalId}</small>
        </>
      ),
      export: (r) => `${r.customerCode || ""} ${r.customerName || customerName(r.proposalId)}`.trim(),
    },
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
    amount: { key: "amount", label: "Receipt Amount (₹)", render: (r) => num(r.amount) },
    // Paired: a value with its detail beneath, so a row fits the card without scrolling.
    customerCo: {
      key: "customerName",
      label: "Customer · Company Code",
      render: (r) => {
        const name = r.customerName || customerName(r.proposalId);
        return (
          <>
            <span className="rc-clip" title={name}>
              {name}
            </span>
            <span className="rc-sub">
              {r.customerCode || r.proposalId}
              {r.companyCode ? ` · Company Code ${r.companyCode}` : ""}
            </span>
          </>
        );
      },
      export: (r) => `${r.customerCode || ""} ${r.customerName || customerName(r.proposalId)} ${r.companyCode || ""}`.trim(),
    },
    sanctionDisb: {
      key: "sanctionNo",
      label: "Sanction · Disbursement",
      render: (r) => (
        <>
          {dash(r.sanctionNo)}
          <span className="rc-sub">{r.disbursementNo ? `Disbursement ${r.disbursementNo}` : "—"}</span>
        </>
      ),
      export: (r) => `${r.sanctionNo || ""} ${r.disbursementNo || ""}`.trim(),
    },
    utrPair: {
      key: "utrNo",
      label: "UTR No. · UTR Type",
      render: (r) =>
        r.utrNo ? (
          <>
            {r.utrNo}
            <span className="rc-sub">{utrTypeLabel(r.utrType)}</span>
          </>
        ) : (
          dash(r.reference)
        ),
      export: (r) => (r.utrNo ? `${r.utrNo} ${utrTypeLabel(r.utrType)}` : r.reference || ""),
    },
    status: {
      key: "status",
      label: "Status",
      render: (r) => <Badge>{statusLabel(r.status)}</Badge>,
      export: (r) => statusLabel(r.status),
    },
  };
}

const withTotals = (receipts) =>
  receipts.map((r) => ({ ...r, allocated: (r.allocations || []).reduce((a, x) => a + x.amount, 0) }));

/* Checker, tab 1: the receipts the makers submitted that no one has decided. */
function ReceiptApprovalTab() {
  const { data, setModal } = useWorkspace();
  const c = useReceiptColumns();
  const rows = data.receipts.filter((r) => r.status === RECEIPT_STATUS.awaiting);
  return (
    <Panel className="rc-card" title="Receipts to be approved" subtitle="Open a receipt to review what the maker submitted, then approve or reject it">
      <Table
        cols={[c.id, c.customerCo, c.sanctionDisb, c.purpose, c.utrPair, c.receiptDate, c.amount, { key: "createdBy", label: "Maker" }, c.status]}
        rows={rows}
        name="Receipts awaiting approval"
        onRow={(r) => setModal({ type: "receipt", id: r.id })}
      />
      {rows.length === 0 && <p className="panel-note rc-empty-note">No receipts awaiting approval.</p>}
    </Panel>
  );
}

/* Both roles, tab 2: approved receipts not yet allocated, read-only here. The checker
   allocates them on the Allocations page. */
function ApprovedReceiptsTab() {
  const { checker, data, setModal } = useWorkspace();
  const c = useReceiptColumns();
  const rows = data.receipts.filter((r) => r.status === RECEIPT_STATUS.approved);
  return (
    <Panel
      className="rc-card"
      title="Approved receipts"
      subtitle={checker ? "Approved receipts not yet allocated; allocate them under Allocations → Receipts to be Allocated" : "Approved by the checker, who allocates them"}
    >
      <Table
        cols={[
          c.id, c.customerCo, c.sanctionDisb, c.purpose, c.utrPair, c.receiptDate, c.amount,
          { key: "approvedBy", label: "Approved by", render: (r) => r.approvedBy || "—" },
        ]}
        rows={rows}
        name="Approved receipts"
        onRow={(r) => setModal({ type: "receipt", id: r.id })}
      />
      {rows.length === 0 && <p className="panel-note rc-empty-note">No approved receipts available for allocation.</p>}
    </Panel>
  );
}

/* Maker, tab 3 ("Allocated"): the allocations already made, read-only. The checker's
   are on the Allocations page (Receipts Allocated). */
function CompletedAllocationsTab() {
  const { data, setModal } = useWorkspace();
  const c = useReceiptColumns();
  const rows = withTotals(data.receipts.filter((r) => r.status === RECEIPT_STATUS.allocated));
  return (
    <Panel className="rc-card" title="Allocations" subtitle="Allocated receipts, the same records for maker and checker; allocation needs no further approval">
      <Table
        cols={[
          c.id, c.customerCo, c.sanctionDisb, c.utrPair, c.amount,
          { key: "allocated", label: "Allocated (₹)", render: (r) => num(r.allocated) },
          { key: "unallocated", label: "Unallocated (₹)", render: (r) => num(r.unallocated) },
          {
            key: "allocatedOn",
            label: "Allocation Date",
            render: (r) => (
              <>
                {r.allocatedOn ? date(r.allocatedOn) : "—"}
                {r.allocatedBy && <span className="rc-sub">by {r.allocatedBy}</span>}
              </>
            ),
            export: (r) => `${r.allocatedOn ? date(r.allocatedOn) : ""} ${r.allocatedBy || ""}`.trim(),
          },
          c.status,
        ]}
        rows={rows}
        name="Allocations"
        onRow={(r) => setModal({ type: "receipt", id: r.id })}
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
