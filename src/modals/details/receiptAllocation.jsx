/* What one receipt was allocated to, from SAP's allocation history (ZFS_LAS_WEB_T013): each
   due it paid, by Allocation No., with what this receipt paid and what the due has left now
   (T008). Opened from a receipt's amount (ReceiptAmountLink) and from the receipt's detail. */
import React from "react";
import { Button } from "../../components/Button.jsx";
import { Table } from "../../components/Table.jsx";
import { date, money, num } from "../../utils/format.js";
import { allocatedOf } from "../../pages/collections/ReceiptAmountLink.jsx";
import { purposeLabel, statusLabel } from "../../pages/collections/receiptCodes.js";
import { details, section } from "./detailsGrid.jsx";

const dash = (v) => (v === undefined || v === null || v === "" ? "—" : v);

/* Why a receipt with something allocated lists no line, or "". */
export function historyNote(r) {
  if (r.allocationHistory === null || r.allocationHistory === undefined)
    return "SAP's allocation history could not be read just now. Refresh the workspace to try again.";
  if (!r.allocationHistory.length && allocatedOf(r) > 0)
    return "SAP holds no allocation history for this receipt: it was allocated before SAP kept one (ZFS_LAS_WEB_T013).";
  return "";
}

/* The receipt's history lines as a table, with what it paid in total. */
export function AllocationHistoryTable({ receipt: r }) {
  return (
    <Table
      cols={[
        { key: "allocationNo", label: "Allocation No." },
        { key: "date", label: "Allocation Date", render: (h) => date(h.date), export: (h) => date(h.date) },
        // Sanction-wise, every line is the receipt's own sanction (shown above it).
        ...(r.sanctionNo ? [] : [{ key: "sanctionNo", label: "Sanction No", render: (h) => dash(h.sanctionNo) }]),
        { key: "disbursementNo", label: "Disb No", render: (h) => h.disbursementNo || "—" },
        { key: "flowType", label: "Flow Type", render: (h) => (h.flowName ? `${h.flowType} - ${h.flowName}` : h.flowType) },
        { key: "payDate", label: "Pay Date", render: (h) => date(h.payDate), export: (h) => date(h.payDate) },
        { key: "dueAmount", label: "Due Amount (₹)", total: false, render: (h) => (h.dueAmount === null ? "—" : num(h.dueAmount)) },
        { key: "amount", label: "Allocated (₹)", render: (h) => <b>{num(h.amount)}</b> },
        { key: "dueBalance", label: "Due Balance Now (₹)", total: false, render: (h) => (h.dueBalance === null ? "—" : num(h.dueBalance)) },
        { key: "by", label: "Entered By", render: (h) => dash(h.by) },
      ]}
      rows={(r.allocationHistory || []).map((h, i) => ({ ...h, id: `${h.allocationNo}#${i}` }))}
      name="Allocation lines"
      plain
    />
  );
}

export function receiptAllocationDetail(workspace) {
  const { data, modal, setModal } = workspace;
  const r = data.receipts.find((x) => x.id === modal.id);
  if (!r) return { title: "Receipt allocation", sub: "", body: <p>This receipt is no longer in SAP.</p>, actions: null };
  const allocated = allocatedOf(r);
  const lines = r.allocationHistory || [];
  const inHistory = Math.round(lines.reduce((a, h) => a + h.amount * 100, 0)) / 100;
  const note = historyNote(r);
  const numbers = [...new Set(lines.map((h) => h.allocationNo))];
  return {
    title: `Receipt ${r.srNo || r.id} · Allocation`,
    sub: r.customerName ? `${r.customerName} (${r.customerCode})` : "",
    body: (
      <>
        {details(
          [
            ["Receipt Amount", money(r.amount)],
            ["Allocated", money(allocated)],
            ["Remaining", money(Math.round((r.amount - allocated) * 100) / 100)],
            ["Status", statusLabel(r.status)],
            ["Receipt Date", date(r.date)],
            ["Purpose", r.purpose ? purposeLabel(r.purpose) : ""],
            ["Upload Basis", r.sanctionNo ? `Sanction wise (${r.sanctionNo})` : "Customer wise (all sanctions)"],
            ["Allocation No.", numbers.join(", ")],
          ],
          "Receipt",
        )}
        {section(
          "Allocated to",
          <>
            {lines.length > 0 && <AllocationHistoryTable receipt={r} />}
            {note && <p className="panel-note rc-history-note">{note}</p>}
            {!note && lines.length > 0 && inHistory !== allocated && (
              <p className="panel-note rc-history-note">
                SAP's history accounts for {money(inHistory)} of the {money(allocated)} allocated.
              </p>
            )}
            {!note && !lines.length && <p className="panel-note rc-history-note">Nothing of this receipt is allocated yet.</p>}
          </>,
        )}
      </>
    ),
    actions: (
      <Button type="button" secondary onClick={() => setModal({ type: "receipt", id: r.id })}>
        Receipt details
      </Button>
    ),
  };
}
