/*
 * The receipt, collection and allocation reports under Reports & audit (human, 2026-11-04), on
 * the receipts LAS already reads from SAP with the workspace (data.receipts: ZFS_LAS_WEB_T007,
 * each with its allocation history, ZFS_LAS_WEB_T013). Nothing is read again; the DPD report's
 * layout (ListReport.jsx: criteria, KPI cards, a totalled, exportable table). Read-only: a row
 * opens the receipt's detail without its checker decisions (modal.readOnly).
 *
 *   Receipt List     every receipt as recorded, in any status (Pending, Approved, Allocated,
 *                    Rejected, Reversed): what the makers entered and where each stands
 *   Collection List  the money collected: the approved receipts (Approved, Allocated), each
 *                    with what it has paid against dues and what is left unallocated
 *   Allocation List  one row per allocation line: which receipt paid which due (disbursement,
 *                    flow type, pay date), the amount, the due's balance now, by whom and when
 */
import React from "react";
import { Badge } from "../../components/Badge.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { compact, countText, date, num } from "../../utils/format.js";
import { allocatedOf } from "../collections/ReceiptAmountLink.jsx";
import { RECEIPT_STATUS, purposeLabel, statusLabel, utrTypeLabel } from "../collections/receiptCodes.js";
import { ListReport } from "./ListReport.jsx";
import { sanctionTree } from "../../tables/tree.jsx";

const unpad = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");
const dash = (v) => (v === undefined || v === null || v === "" ? "—" : v);
// A KPI's count, blank for none (utils/format.js countText).
const count = countText;
const sumOf = (rows, of) => Math.round(rows.reduce((t, r) => t + (Number(of(r)) || 0), 0) * 100) / 100;
// A KPI's money in lakhs and crores, as the other reports; blank for none.
const rupees = (v) => (v ? compact(v) : "");
const partner = (r) => ({ code: unpad(r.customerCode), name: r.customerName || "" });
const COLLECTED = [RECEIPT_STATUS.approved, RECEIPT_STATUS.allocated];

/* The receipts as the workspace holds them, read when it was. */
function useReceipts() {
  const { data, setModal } = useWorkspace();
  const receipts = data?.receipts || [];
  const readAt = React.useMemo(() => new Date(), [data?.receipts]);
  const open = (r) => setModal({ type: "receipt", id: r.receiptId || r.id, readOnly: true });
  return { receipts, readAt, open };
}

/* The columns every receipt report shares. */
const receiptCols = {
  srNo: { key: "srNo", label: "Receipt No.", render: (r) => <b>{unpad(r.srNo) || r.id}</b>, export: (r) => unpad(r.srNo) || r.id },
  companyCode: { key: "companyCode", label: "Company Code", render: (r) => dash(r.companyCode) },
  customer: { key: "customerName", label: "Customer", render: (r) => dash(r.customerName), export: (r) => r.customerName || "" },
  customerCode: { key: "customerCode", label: "Customer Code", render: (r) => dash(unpad(r.customerCode)), export: (r) => unpad(r.customerCode) },
  sanctionNo: { key: "sanctionNo", label: "Sanction No", render: (r) => dash(unpad(r.sanctionNo)), export: (r) => unpad(r.sanctionNo) },
  disbursementNo: { key: "disbursementNo", label: "Disbursement No", render: (r) => dash(unpad(r.disbursementNo)), export: (r) => unpad(r.disbursementNo) },
  purpose: { key: "purpose", label: "Purpose", render: (r) => (r.purpose ? purposeLabel(r.purpose) : "—"), export: (r) => (r.purpose ? purposeLabel(r.purpose) : "") },
  utr: {
    key: "utrNo",
    label: "UTR",
    render: (r) => (r.utrNo ? `${r.utrType ? utrTypeLabel(r.utrType) + " " : ""}${r.utrNo}` : "—"),
    export: (r) => r.utrNo || "",
  },
  date: { key: "date", label: "Receipt Date", render: (r) => date(r.date), export: (r) => date(r.date) },
  amount: { key: "amount", label: "Amount (₹)", numeric: true, render: (r) => num(r.amount), export: (r) => r.amount },
  status: { key: "status", label: "Status", render: (r) => <Badge>{statusLabel(r.status)}</Badge>, export: (r) => statusLabel(r.status) },
};
const receiptPicks = [
  { key: "status", label: "Status", of: (r) => r.status || "" },
  { key: "purpose", label: "Purpose", of: (r) => (r.purpose ? purposeLabel(r.purpose) : "") },
];

/* ── Receipt List ──────────────────────────────────────────────────────────────────────── */

export function ReceiptListReport() {
  const { receipts, readAt, open } = useReceipts();
  const rows = receipts.map((r) => ({ ...r, receiptId: r.id }));
  const c = receiptCols;
  return (
    <ListReport
      title="Receipt List"
      description="Every receipt the makers recorded, in any status: UTR, amount, balance and who decided it."
      name="Receipt List"
      rows={rows}
      readAt={readAt}
      cols={[
        c.srNo,
        c.companyCode,
        c.customer,
        c.customerCode,
        c.sanctionNo,
        c.disbursementNo,
        c.purpose,
        c.utr,
        c.date,
        c.amount,
        { key: "balance", label: "Balance (₹)", numeric: true, render: (r) => num(r.balance), export: (r) => r.balance },
        c.status,
        { key: "createdBy", label: "Maker", render: (r) => dash(r.createdBy) },
        { key: "approvedBy", label: "Approved By", render: (r) => dash(r.approvedBy || r.rejectedBy || r.returnedBy) },
      ]}
      onRow={open}
      dateLabel="Receipt date"
      dateOf={(r) => r.date}
      companyOf={(r) => r.companyCode || ""}
      customerOf={partner}
      picks={receiptPicks}
      kpis={(rs) => [
        ["Receipts", count(rs.length)],
        ["Total Received", rupees(sumOf(rs, (r) => r.amount))],
        ["Pending", count(rs.filter((r) => r.status === RECEIPT_STATUS.awaiting).length)],
        ["Approved", count(rs.filter((r) => COLLECTED.includes(r.status)).length)],
        ["Rejected / Reversed", count(rs.filter((r) => [RECEIPT_STATUS.rejected, RECEIPT_STATUS.returned].includes(r.status)).length)],
        ["Unallocated Balance", rupees(sumOf(rs, (r) => r.balance))],
      ]}
      tableProps={{ initialSort: [{ col: "date", desc: true }] }}
    />
  );
}

/* ── Collection List ───────────────────────────────────────────────────────────────────── */

export function CollectionListReport() {
  const { receipts, readAt, open } = useReceipts();
  const rows = receipts
    .filter((r) => COLLECTED.includes(r.status) && !r.cancelled && !r.writtenOff)
    .map((r) => {
      const allocated = allocatedOf(r);
      return { ...r, receiptId: r.id, allocated, unallocated: Math.round((r.amount - allocated) * 100) / 100 };
    });
  const c = receiptCols;
  return (
    <ListReport
      title="Collection List"
      description="The money collected: approved receipts, what each has paid against dues and what is left."
      name="Collection List"
      rows={rows}
      readAt={readAt}
      cols={[
        c.srNo,
        c.companyCode,
        c.customer,
        c.customerCode,
        c.sanctionNo,
        c.disbursementNo,
        c.purpose,
        c.utr,
        c.date,
        { ...c.amount, label: "Collected (₹)" },
        { key: "allocated", label: "Allocated (₹)", numeric: true, keep: true, render: (r) => num(r.allocated), export: (r) => r.allocated },
        { key: "unallocated", label: "Unallocated (₹)", numeric: true, keep: true, render: (r) => num(r.unallocated), export: (r) => r.unallocated },
        c.status,
        { key: "approvedBy", label: "Approved By", render: (r) => dash(r.approvedBy) },
        { key: "allocatedOn", label: "Allocated On", render: (r) => (r.allocatedOn ? date(r.allocatedOn) : "—"), export: (r) => (r.allocatedOn ? date(r.allocatedOn) : "") },
      ]}
      onRow={open}
      dateLabel="Receipt date"
      dateOf={(r) => r.date}
      companyOf={(r) => r.companyCode || ""}
      customerOf={partner}
      picks={receiptPicks}
      kpis={(rs) => [
        ["Collections", count(rs.length)],
        ["Total Collected", rupees(sumOf(rs, (r) => r.amount))],
        ["Allocated to Dues", rupees(sumOf(rs, (r) => r.allocated))],
        ["Unallocated", rupees(sumOf(rs, (r) => r.unallocated))],
        ["Customers", count(new Set(rs.map((r) => unpad(r.customerCode)).filter(Boolean)).size)],
      ]}
      tableProps={{ initialSort: [{ col: "date", desc: true }] }}
    />
  );
}

/* ── Allocation List ───────────────────────────────────────────────────────────────────── */

const ALLOCATION_TREE = sanctionTree({ repeat: ["customerName", "customerCode", "sanctionNo", "companyCode"] });

export function AllocationListReport() {
  const { receipts, readAt, open } = useReceipts();
  // One row per allocation line of every receipt (T013), with its receipt's customer and keys.
  const rows = receipts.flatMap((r) =>
    (r.allocationHistory || []).map((h, i) => ({
      ...h,
      id: `${r.id}#${h.allocationNo}#${i}`,
      receiptId: r.id,
      srNo: r.srNo,
      companyCode: r.companyCode,
      customerName: r.customerName,
      customerCode: r.customerCode,
      sanctionNo: h.sanctionNo || r.sanctionNo,
      flowText: h.flowName ? `${h.flowType} - ${h.flowName}` : h.flowType,
    })),
  );
  const unread = receipts.some((r) => r.allocationHistory === null);
  const c = receiptCols;
  return (
    <ListReport
      title="Allocation List"
      description="Every allocation line: which receipt paid which due, how much, and the due's balance now."
      name="Allocation List"
      rows={rows}
      error={unread && !rows.length ? "SAP's allocation history (ZFS_LAS_WEB_T013) could not be read just now. Refresh the workspace to try again." : ""}
      readAt={readAt}
      cols={[
        { key: "allocationNo", label: "Allocation No.", render: (r) => <b>{dash(r.allocationNo)}</b> },
        { key: "date", label: "Allocation Date", render: (r) => date(r.date), export: (r) => date(r.date) },
        c.srNo,
        c.companyCode,
        c.customer,
        c.customerCode,
        c.sanctionNo,
        c.disbursementNo,
        { key: "flowText", label: "Flow Type" },
        { key: "payDate", label: "Pay Date", render: (r) => date(r.payDate), export: (r) => date(r.payDate) },
        { key: "dueAmount", label: "Due Amount (₹)", numeric: true, total: false, render: (r) => (r.dueAmount == null ? "—" : num(r.dueAmount)), export: (r) => r.dueAmount ?? "" },
        { key: "amount", label: "Allocated (₹)", numeric: true, render: (r) => <b>{num(r.amount)}</b>, export: (r) => r.amount },
        { key: "dueBalance", label: "Due Balance Now (₹)", numeric: true, total: false, render: (r) => (r.dueBalance == null ? "—" : num(r.dueBalance)), export: (r) => r.dueBalance ?? "" },
        { key: "by", label: "Allocated By", render: (r) => dash(r.by) },
      ]}
      onRow={open}
      dateLabel="Allocation date"
      dateOf={(r) => r.date}
      companyOf={(r) => r.companyCode || ""}
      customerOf={partner}
      picks={[{ key: "flowText", label: "Flow type", of: (r) => r.flowText || "" }]}
      kpis={(rs) => [
        ["Allocation Lines", count(rs.length)],
        ["Total Allocated", rupees(sumOf(rs, (r) => r.amount))],
        ["Receipts", count(new Set(rs.map((r) => r.receiptId)).size)],
        ["Disbursements", count(new Set(rs.map((r) => unpad(r.disbursementNo)).filter(Boolean)).size)],
      ]}
      // Each Sanction once, its allocation lines under it (human, 2026-11-12; tables/tree.jsx).
      tableProps={{ initialSort: [{ col: "date", desc: true }], tree: ALLOCATION_TREE }}
    />
  );
}
