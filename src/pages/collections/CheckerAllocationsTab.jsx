/*
 * The checker's Allocations page (AllocationsPage.jsx; human, 2026-10-12), two tabs.
 * Checker only: the maker's Collections tab (ReceiptWorkflow.jsx, "Allocated") is
 * unchanged.
 *
 *   Receipts to be Allocated  approved receipts with something left to allocate.
 *                Allocate opens the receipt's allocation against the dues' flows
 *                (FlowAllocation.jsx; flowAllocate, checker-only on the server), with no
 *                further approval.
 *   Receipts Allocated  the allocation history: every receipt allocated in part or in
 *                full and the flows it was allocated to, read-only.
 *
 * Every value is SAP's, as the workspace reads it (GET /api/state):
 *   receipt      LasWebReceipt (T007): amount, remaining (ZbAmt once allocation began),
 *                status "Allocated" once nothing remains (ZaFull)
 *   allocations  r.allocations: the T008 flows whose latest allocation names the receipt
 *                (ZrecNo): { type, flowType, reference (disbursement / flow), dueDate,
 *                amount (ZaAmt), remaining (ZbAmt), date (ZallocDate), by }. T008 keeps
 *                only a flow's latest allocation, so one replaced by a later receipt's
 *                is not listed.
 */
import React, { useEffect, useState } from "react";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Loader } from "../../components/Loader.jsx";
import { Panel } from "../../components/Panel.jsx";
import { Table } from "../../components/Table.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { FlowAllocation } from "./FlowAllocation.jsx";
import { date, num } from "../../utils/format.js";
import { RECEIPT_STATUS, purposeLabel, statusLabel, utrTypeLabel } from "./receiptCodes.js";
import "./collections.css";

const dash = (v) => v || "—";

/* Each tab reads the workspace afresh when opened, so receipts approved or allocated
   since the page loaded show. `gate` is the loading or error panel, or null once read.
   Also used by the checker's Invoice Report (InvoiceReportTab.jsx). */
export function useFresh(title, what = "allocations") {
  const { reload } = useWorkspace();
  const [load, setLoad] = useState({ loading: true });
  function refresh() {
    setLoad({ loading: true });
    reload().then((fresh) => setLoad(fresh ? {} : { error: `The ${what} could not be loaded.` }));
  }
  useEffect(refresh, []);
  const gate = load.loading ? (
    <Panel className="rc-card" title={title}>
      <small className="rc-busy">
        <Loader label={"Loading " + what} /> Loading {what}…
      </small>
    </Panel>
  ) : load.error ? (
    <Panel className="rc-card" title={title}>
      <p className="rc-err rc-load-error" role="alert">
        {load.error}{" "}
        <button type="button" className="text-button" onClick={refresh}>
          Retry
        </button>
      </p>
    </Panel>
  ) : null;
  const refreshButton = (
    <Button type="button" secondary onClick={refresh}>
      Refresh
    </Button>
  );
  return { gate, refreshButton };
}

const customerCo = {
  key: "customer",
  label: "Customer · Company Code",
  render: (r) => (
    <>
      <span className="rc-clip" title={r.customer}>
        {r.customer}
      </span>
      <span className="rc-sub">
        {r.customerCode || r.proposalId}
        {r.companyCode ? ` · Company Code ${r.companyCode}` : ""}
      </span>
    </>
  ),
  export: (r) => `${r.customerCode || ""} ${r.customer || ""} ${r.companyCode || ""}`.trim(),
};
const sanctionDisb = {
  key: "sanctionNo",
  label: "Sanction · Disbursement",
  render: (r) => (
    <>
      {dash(r.sanctionNo)}
      <span className="rc-sub">{r.disbursementNo ? `Disbursement ${r.disbursementNo}` : "—"}</span>
    </>
  ),
  export: (r) => `${r.sanctionNo || ""} ${r.disbursementNo || ""}`.trim(),
};

/* The landing tab, Allocate Dues: the filters, the dues SAP's T008 holds for them, and
   their flows to allocate approved receipts against (FlowAllocation.jsx). The workspace
   is read afresh first, for the receipts' latest remainders. */
export function AllocateDuesTab() {
  const { gate } = useFresh("Allocate dues", "receipts");
  if (gate) return gate;
  return <FlowAllocation />;
}

/* Receipts to be Allocated: approved receipts with something left; Allocate opens the
   receipt's allocation against the dues. */
export function UnallocatedTab() {
  const { busy, customerName, data, setModal } = useWorkspace();
  const { gate, refreshButton } = useFresh("Receipts to be allocated");
  const [allocating, setAllocating] = useState("");
  if (gate) return gate;
  if (allocating) return <FlowAllocation receiptId={allocating} onBack={() => setAllocating("")} />;
  const rows = data.receipts
    .filter((r) => r.status === RECEIPT_STATUS.approved)
    .map((r) => ({
      ...r,
      customer: r.customerName || customerName(r.proposalId),
      purposeText: r.purpose ? purposeLabel(r.purpose) : "",
    }));
  return (
    <Panel
      className="rc-card"
      title="Receipts to be allocated"
      subtitle="Approved receipts with an amount left to allocate. Allocate allocates it against the dues' flows in SAP; no further approval"
      action={refreshButton}
    >
      <Table
        cols={[
          { key: "id", label: "Receipt" },
          customerCo,
          sanctionDisb,
          { key: "purposeText", label: "Purpose", render: (r) => (r.purposeText ? <span className="rc-clip rc-clip-s" title={r.purposeText}>{r.purposeText}</span> : "—") },
          {
            key: "utrNo",
            label: "UTR No. · UTR Type",
            render: (r) => (
              <>
                {dash(r.utrNo || r.reference)}
                {r.utrType && <span className="rc-sub">{utrTypeLabel(r.utrType)}</span>}
              </>
            ),
            export: (r) => `${r.utrNo || r.reference || ""} ${r.utrType ? utrTypeLabel(r.utrType) : ""}`.trim(),
          },
          { key: "date", label: "Receipt Date", render: (r) => date(r.date), export: (r) => date(r.date) },
          { key: "amount", label: "Receipt Amount (₹)", numeric: true, render: (r) => num(r.amount) },
          { key: "remaining", label: "Remaining (₹)", numeric: true, render: (r) => num(r.remaining ?? r.amount) },
          { key: "approvedBy", label: "Receipt Approved by", render: (r) => dash(r.approvedBy) },
          {
            key: "action",
            label: "",
            render: (r) => (
              <button
                className="rc-row-action"
                disabled={busy}
                onClick={(e) => {
                  e.stopPropagation();
                  setAllocating(r.id);
                }}
              >
                Allocate
              </button>
            ),
            export: () => "",
          },
        ]}
        rows={rows}
        name="Receipts to be allocated"
        filterColumns={["purposeText"]}
        onRow={(r) => setModal({ type: "receipt", id: r.id })}
      />
      {rows.length === 0 && <p className="panel-note rc-empty-note">No receipts awaiting allocation.</p>}
    </Panel>
  );
}

/* Tab 2, Receipts Allocated: the history, every receipt allocated in part or in full with
   the flows it was allocated to. Read-only. */
export function AllocationHistoryTab() {
  const { customerName, data, setModal } = useWorkspace();
  const { gate, refreshButton } = useFresh("Allocated receipts");

  const receipts = data.receipts
    .filter((r) => r.status === RECEIPT_STATUS.allocated || (r.allocations || []).length)
    .map((r) => {
      const lines = r.allocations || [];
      return {
        ...r,
        customer: r.customerName || customerName(r.proposalId),
        allocated: lines.reduce((a, x) => a + x.amount, 0),
        unallocated: r.remaining ?? r.unallocated,
        lineCount: lines.length,
        statusText: r.status === RECEIPT_STATUS.allocated ? statusLabel(r.status) : "Partially allocated",
      };
    });
  // One row per flow the receipt was allocated to, keyed to its receipt.
  const lines = receipts.flatMap((r) =>
    (r.allocations || []).map((a, i) => ({
      id: `${r.id} #${i + 1}`,
      receiptId: r.id,
      sanctionNo: r.sanctionNo || "",
      type: a.type,
      reference: a.reference,
      dueDate: a.dueDate,
      amount: a.amount,
      flowRemaining: a.remaining,
      allocatedOn: a.date || r.allocatedOn || "",
    })),
  );
  const open = (r) => setModal({ type: "receipt", id: r.receiptId || r.id });

  if (gate) return gate;

  return (
    <>
      <Panel
        className="rc-card"
        title="Allocated receipts"
        subtitle="Every allocated receipt, with its appropriation; read-only"
        action={refreshButton}
      >
        <Table
          cols={[
            { key: "id", label: "Receipt" },
            customerCo,
            sanctionDisb,
            { key: "amount", label: "Receipt Amount (₹)", numeric: true, render: (r) => num(r.amount) },
            { key: "allocated", label: "Allocated (₹)", numeric: true, render: (r) => num(r.allocated) },
            { key: "unallocated", label: "Remaining (₹)", numeric: true, render: (r) => num(r.unallocated) },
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
            { key: "statusText", label: "Status", render: (r) => <Badge>{r.statusText}</Badge> },
          ]}
          rows={receipts}
          name="Allocations"
          onRow={open}
        />
        {receipts.length === 0 && <p className="panel-note rc-empty-note">No allocated receipts yet.</p>}
      </Panel>

      <Panel className="rc-card" title="Allocation details" subtitle="The flows each receipt was allocated to, as SAP holds them (a flow keeps its latest allocation only)">
        <Table
          cols={[
            { key: "receiptId", label: "Receipt" },
            { key: "sanctionNo", label: "Sanction", render: (r) => dash(r.sanctionNo) },
            { key: "type", label: "Flow" },
            { key: "reference", label: "Disbursement / Flow No." },
            { key: "dueDate", label: "Due Date", render: (r) => (r.dueDate ? date(r.dueDate) : "—"), export: (r) => (r.dueDate ? date(r.dueDate) : "") },
            { key: "amount", label: "Allocated (₹)", numeric: true, render: (r) => num(r.amount) },
            { key: "flowRemaining", label: "Flow Remaining (₹)", numeric: true, render: (r) => num(r.flowRemaining) },
            { key: "allocatedOn", label: "Allocation Date", render: (r) => (r.allocatedOn ? date(r.allocatedOn) : "—"), export: (r) => (r.allocatedOn ? date(r.allocatedOn) : "") },
          ]}
          rows={lines}
          name="Allocation details"
          filterColumns={["type"]}
          onRow={open}
        />
        {lines.length === 0 && (
          <p className="panel-note rc-empty-note">
            No allocation lines yet.
          </p>
        )}
      </Panel>
    </>
  );
}
