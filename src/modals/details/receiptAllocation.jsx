/* What one receipt was allocated to, from SAP's allocation history (ZFS_LAS_WEB_T013): each
   due it paid, by Allocation No., with what this receipt paid and what the due has left now
   (T008). Opened from a receipt's amount (ReceiptAmountLink) and from the receipt's detail. */
import React from "react";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Table } from "../../components/Table.jsx";
import { date, money, num } from "../../utils/format.js";
import { allocatedOf } from "../../pages/collections/ReceiptAmountLink.jsx";
import { purposeLabel, statusLabel } from "../../pages/collections/receiptCodes.js";
import { details, section, strip } from "./detailsGrid.jsx";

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

/* Rupees to paise and back, so the parts add up exactly to the whole. */
const paise = (n) => Math.round((Number(n) || 0) * 100);
const rupees = (p) => p / 100;
const share = (part, whole) => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : "—");

/*
 * How the receipt's amount was used (human, 2026-11-02): one bar for the whole receipt, split
 * by what each part paid (SAP's flow types: interest, principal, charges…) with what is left
 * unallocated, then the same amount by disbursement. Built from the history lines below it,
 * so it shows only what SAP's history accounts for.
 */
export function AllocationBreakdown({ receipt: r }) {
  const lines = r.allocationHistory || [];
  if (!lines.length) return null;
  const total = paise(r.amount);
  const group = (keyOf, labelOf) => {
    const parts = new Map();
    for (const h of lines) {
      const key = keyOf(h);
      const part = parts.get(key) || { key, label: labelOf(h), amount: 0 };
      part.amount += paise(h.amount);
      parts.set(key, part);
    }
    return [...parts.values()].sort((a, b) => b.amount - a.amount);
  };
  const byFlow = group(
    (h) => h.flowType,
    (h) => (h.flowName ? `${h.flowName} (${h.flowType})` : h.flowType || "Other"),
  );
  const byDisbursement = group(
    (h) => h.disbursementNo || "",
    (h) => (h.disbursementNo ? `Disb ${h.disbursementNo}` : "No disbursement"),
  );
  const used = byFlow.reduce((a, p) => a + p.amount, 0);
  const left = Math.max(0, total - used);
  const segments = [...byFlow.map((p, i) => ({ ...p, tone: `c${i % 6}` })), ...(left ? [{ key: "left", label: "Unallocated", amount: left, tone: "left" }] : [])];
  return (
    <div className="ab">
      <div className="ab-bar" role="img" aria-label={segments.map((s) => `${s.label} ${num(rupees(s.amount))}`).join(", ")}>
        {segments.map((s) => (
          <span
            key={s.key}
            className={`ab-seg ${s.tone}`}
            style={{ width: `${total ? Math.round((s.amount / total) * 10000) / 100 : 0}%` }}
            title={`${s.label}: ${num(rupees(s.amount))} (${share(s.amount, total)})`}
          />
        ))}
      </div>
      <div className="ab-tables">
        <table className="ab-table">
          <caption>By what it paid</caption>
          <tbody>
            {segments.map((s) => (
              <tr key={s.key} className={s.tone === "left" ? "ab-left" : undefined}>
                <td>
                  <i className={`ab-dot ${s.tone}`} aria-hidden="true" />
                  {s.label}
                </td>
                <td className="num">{num(rupees(s.amount))}</td>
                <td className="num ab-pct">{share(s.amount, total)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td>Receipt amount</td>
              <td className="num">{num(rupees(total))}</td>
              <td className="num ab-pct">100%</td>
            </tr>
          </tfoot>
        </table>
        {byDisbursement.length > 1 || byDisbursement[0]?.key ? (
          <table className="ab-table">
            <caption>By disbursement</caption>
            <tbody>
              {byDisbursement.map((p) => (
                <tr key={p.key || "none"}>
                  <td>{p.label}</td>
                  <td className="num">{num(rupees(p.amount))}</td>
                  <td className="num ab-pct">{share(p.amount, total)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>
    </div>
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
        {strip([
          ["Receipt Amount", money(r.amount), "lead"],
          ["Allocated", money(allocated)],
          ["Remaining", money(Math.round((r.amount - allocated) * 100) / 100)],
          ["Status", <Badge>{statusLabel(r.status)}</Badge>],
        ])}
        {details(
          [
            ["Receipt Date", date(r.date)],
            ["Purpose", r.purpose ? purposeLabel(r.purpose) : ""],
            ["Upload Basis", r.sanctionNo ? `Sanction wise (${r.sanctionNo})` : "Customer wise (all sanctions)"],
            ["Allocation No.", numbers.join(", ")],
          ],
          "Receipt",
        )}
        {lines.length > 0 && section("How the amount was allocated", <AllocationBreakdown receipt={r} />)}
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
