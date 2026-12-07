/*
 * Receipt Allocation: the checker's Allocations page, after the SAP prototype the human
 * gave on 2026-10-14 ("Reciept Allocaiton HTML" and its ABAP ZFS_LMSDEMO_R007).
 *
 *   Selection Criteria  Company Code* and Allocation Date* (today by default; a later date
 *                allocates future dues, L-782/L-786); Customer, then
 *                Sanction No., then Disbursement No., each narrowing the next. Every change
 *                applies at once to both tabs and to the header totals.
 *   To Be Allocated  every approved receipt (human, 2026-11-05), not cancelled or written off;
 *                one dated after the allocation date or with nothing left (T007) says why. A receipt with no open due of its
 *                own scope on or before the allocation date cannot be picked (it says why);
 *                its balance stays on it (ZbAmt) for a later date. Allocate (one receipt)
 *                or Allocate selected (several) shows SAP's queue and asks to confirm.
 *   Allocated    the T008 flows receipts have paid: each flow's total so far and the latest
 *                receipt that paid it (SAP has no allocation register, so earlier receipts
 *                of a flow are not listed).
 *
 * SAP allocates (L-775): Confirm sends the receipts (allocationPost, checker-only) and SAP's
 * action `allocate` pays each receipt's open dues on or before the allocation date, FIFO with the
 * T012 priority as tie-break. Before, the dialog previews that allocation as the workbook "D3 _ LAS
 * Collection Allocation" lays it out (human, 2026-10-15): per receipt its summary, the FIFO queue
 * of dues with what each gets and what stays outstanding, and the disbursement-wise result
 * (previewAllocation, allocation-queue.mjs, over GET /api/sap/allocation-book); the checker
 * reviews it and confirms. After, SAP's own split.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { SearchSelect } from "../../components/Combo.jsx";
import { DEFAULT_COMPANY_CODE } from "../../utils/companyCode.js";
import {
  CalendarDays,
  Building2,
  ReceiptText,
  CheckCircle2,
  CircleDashed,
} from "lucide-react";
import { getAllocationBook, getCompanyCodes } from "../../api/endpoints.js";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Modal } from "../../components/Modal.jsx";
import { Panel } from "../../components/Panel.jsx";
import { Table } from "../../components/Table.jsx";
import { drawdownTree } from "../../tables/tree.jsx";
import { KpiButton } from "../../components/KpiButton.jsx";
import { DisplayValue } from "../../components/DisplayValue.jsx";
import { displayIdentifier } from "../../utils/display.js";
import { receiptKpiCols, kpiAmount, kpiDate } from "../../tables/kpi.js";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { countText, date, figure, num } from "../../utils/format.js";
import {
  blockReason,
  eligibleDues,
  paise,
  previewAllocation,
} from "../../../server/services/allocation-queue.mjs";
import { useFresh } from "./CheckerAllocationsTab.jsx";
import { PREPAYMENT_ONLY_PURPOSES, RECEIPT_STATUS, purposeLabel } from "./receiptCodes.js";
import { ReceiptAmountLink } from "./ReceiptAmountLink.jsx";
import { DealDialog } from "../loans/trm-deal/DealDialog.jsx";
import { FacilityLink } from "../loans/trm-deal/FacilityLink.jsx";
import "./collections.css";
import "./allocation.css";
import { Skeleton } from "../../components/Skeleton.jsx";

/* The disbursement's TRM deal number: opens SAP's display of the deal, as the Drawdown No
   does on the List of Drawdowns (trm-deal/DealDialog.jsx; human, 2026-11-02). Without a
   company code there is no deal to read, so it stays text. */
function DrawdownLink({ number, companyCode }) {
  const [open, setOpen] = useState(false);
  if (!number) return "—";
  if (!companyCode) return displayIdentifier(number);
  return (
    <>
      <button
        type="button"
        className="table-link"
        aria-label={`Display SAP transaction ${number}`}
        onClick={(e) => {
          // A row or card around it opens something else.
          e.stopPropagation();
          setOpen(true);
        }}
      >
        {displayIdentifier(number)}
      </button>
      {open && <DealDialog target={{ companyCode, deal: number }} onClose={() => setOpen(false)} />}
    </>
  );
}

/* A native table's totals row: the first column is the label cell (spanning `colSpan`), then
   each `total` column's sum over every row, in rupees; the rest stay blank. */
function TotalsRow({ cols, rows, label = "Total" }) {
  const sum = (key) => Math.round(rows.reduce((a, r) => a + Math.round((Number(r[key]) || 0) * 100), 0)) / 100;
  return (
    <tfoot>
      <tr>
        {cols.map((c, i) =>
          i === 0 ? (
            <th key={c.key} scope="row" colSpan={c.colSpan}>
              {label}
            </th>
          ) : (
            <td key={c.key} colSpan={c.colSpan} className={c.total ? "numeric" : undefined}>
              {c.total ? num(sum(c.key)) : ""}
            </td>
          ),
        )}
      </tr>
    </tfoot>
  );
}

const un = (n) =>
  String(n ?? "")
    .trim()
    .replace(/^0+(?=\d)/, "");
const dash = (v) => (v === undefined || v === null || v === "" ? "—" : v);
/* A due's balance as T008 ZB_AMT holds it: − still owed, + an advance held on the due. */
const signed = (v) =>
  v === undefined || v === null ? "—" : `${v > 0 ? "+" : ""}${num(v)}`;
const rupees = (p) => p / 100;
const EMPTY = { companyCode: "", customer: "", sanction: "", disbursement: "" };
/* What remains of a receipt (SAP's ZbAmt once allocation began). */
const leftOf = (r) => r.remaining ?? r.amount;
/* Today on the user's clock (the allocation date's default). */
const localToday = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
};
const allocatable = (r) =>
  r.status === RECEIPT_STATUS.approved &&
  !r.cancelled &&
  !r.writtenOff &&
  paise(leftOf(r)) > 0;

/* The Allocated tab's tree (human, 2026-11-13): each Drawdown its own expandable parent, its
   allocations under it, never mixed with another drawdown's (tables/tree.jsx drawdownTree). The
   parent shows the drawdown (SAP's deal display, as the Disb No column), its sanction and its
   customer, so its lines do not repeat them. */
const ALLOCATED_TREE = drawdownTree({
  customerOf: (r) => r.custName,
  customerNoOf: (r) => r.custNo,
  dateOf: (r) => r.allocDate,
  drawdownLink: (number, companyCode) => <DrawdownLink number={number} companyCode={companyCode} />,
  repeat: ["custNo", "custName", "sanctionNo", "disbursementNo"],
});

export function ReceiptAllocation() {
  const { act, busy, data, setModal, setNotice } = useWorkspace();
  const { gate, refreshButton } = useFresh("Receipt allocation", "receipts");
  const [f, setF] = useState({ ...EMPTY });
  const [asOf, setAsOf] = useState(localToday);
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState("pending");
  const [crores, setCrores] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  const [companies, setCompanies] = useState([]);
  const [book, setBook] = useState({ flows: [], loading: false });
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [detail, setDetail] = useState(null);
  const [posting, setPosting] = useState({ busy: false, error: "" });
  // A posting at SAP now: a second click before the dialog re-renders sends nothing.
  const sending = useRef(false);

  const money = (v) => (crores ? (Number(v || 0) / 1e7).toFixed(2) : num(v));
  const head = (label) => (crores ? `${label} (Cr)` : `${label} (₹)`);
  // The header totals, in the unit the Amt toggle picks.
  const total = (v) =>
    crores ? `${(Number(v || 0) / 1e7).toFixed(2)} Cr` : `${num(v)}`;

  /* Every approved receipt LAS can see, with its customer, as the screens show it. Asset Sold, Full and Partial
     prepayment receipts are used on the Prepayment screen only (2026-11-23), so they are not listed here. */
  const receipts = useMemo(
    () =>
      (data?.receipts || [])
        .filter(
          (r) =>
            [RECEIPT_STATUS.approved, RECEIPT_STATUS.allocated].includes(
              r.status,
            ) &&
            !r.cancelled &&
            !r.writtenOff &&
            !PREPAYMENT_ONLY_PURPOSES.includes(String(r.purpose ?? "").trim()),
        )
        .map((r) => {
          const remaining =
            r.status === RECEIPT_STATUS.allocated ? 0 : leftOf(r);
          return {
            ...r,
            receiptNo: r.srNo || r.id,
            custNo: un(r.customerCode),
            custName: r.customerName || "",
            sanctionNo: un(r.sanctionNo),
            disbursementNo: un(r.disbursementNo),
            purposeText: r.purpose ? purposeLabel(r.purpose) : "",
            remaining,
            allocated: Math.round((r.amount - remaining) * 100) / 100,
          };
        }),
    [data],
  );
  /* Asset Sold, Full and Partial prepayment receipts are used on the Prepayment screen only: counted here, so the
     screen says where they went (2026-11-23). */
  const prepaymentOnlyCount = (data?.receipts || []).filter(
    (r) =>
      [RECEIPT_STATUS.approved, RECEIPT_STATUS.allocated].includes(r.status) &&
      !r.cancelled &&
      !r.writtenOff &&
      PREPAYMENT_ONLY_PURPOSES.includes(String(r.purpose ?? "").trim()),
  ).length;

  /* The flows receipts have paid (T008 rows that name a receipt). */
  const register = useMemo(
    () =>
      receipts.flatMap((r) =>
        (r.allocations || []).map((a, i) => ({
          id: `${r.id}#${i}`,
          receiptId: r.id,
          receiptNo: r.receiptNo,
          companyCode: a.companyCode || r.companyCode,
          custNo: a.customer || r.custNo,
          custName: r.custName,
          sanctionNo: a.sanctionNo || r.sanctionNo,
          disbursementNo: a.disbursementNo,
          flowText: `${a.flowType}${a.flowName ? ` - ${a.flowName}` : ""}`,
          payDate: a.payDate || a.dueDate,
          allocDate: a.date,
          allocated: a.amount,
          flowAmount: a.flowAmount,
          flowRemaining: a.remaining,
          flowBalance: a.balance,
          enteredBy: a.by,
          enteredOn: a.on,
        })),
      ),
    [receipts],
  );
  const sanctionsOf = (companyCode, customer) => [
    ...new Set(
      (data?.proposals || [])
        .filter(
          (p) =>
            p.companyCode === companyCode &&
            p.sanctionNo &&
            un(p.partner) === un(customer),
        )
        .map((p) => un(p.sanctionNo)),
    ),
  ];

  // SAP's company codes for the dropdown; the receipts' own if SAP's list cannot be read.
  useEffect(() => {
    getCompanyCodes()
      .then((r) =>
        setCompanies(
          (r.records || []).map((c) => ({ code: c.code, name: c.name })),
        ),
      )
      .catch(() => setCompanies([]));
  }, []);
  // The company code of the receipts awaiting allocation, when the screen opens.
  useEffect(() => {
    if (!f.companyCode && receipts.length) {
      // 9990 when receipts there await allocation, else the first receipt's code.
      const first =
        receipts.find((r) => allocatable(r) && r.companyCode === DEFAULT_COMPANY_CODE) ||
        receipts.find(allocatable) ||
        receipts[0];
      setF((x) =>
        x.companyCode ? x : { ...x, companyCode: first.companyCode },
      );
    }
  }, [receipts.length]);
  // The company code's open dues, whenever it changes.
  async function loadBook(companyCode = f.companyCode) {
    if (!companyCode) return setBook({ flows: [], loading: false });
    setBook((b) => ({ ...b, loading: true, error: "" }));
    try {
      const r = await getAllocationBook(companyCode);
      setBook({ flows: r.flows || [], loading: false, for: companyCode });
    } catch (e) {
      setBook({ flows: [], loading: false, error: e.message });
    }
  }
  useEffect(() => {
    loadBook();
  }, [f.companyCode]);

  if (gate) return gate;

  const flows = book.flows;
  const bookReady = !book.loading && !book.error && book.for === f.companyCode;
  const inCriteria = (x) =>
    (!f.companyCode || x.companyCode === f.companyCode) &&
    (!f.customer || un(x.custNo) === f.customer) &&
    (!f.sanction || un(x.sanctionNo) === f.sanction) &&
    (!f.disbursement || un(x.disbursementNo) === f.disbursement);
  const why = (r) =>
    !(paise(r.remaining) > 0)
      ? "Nothing left to allocate"
      : bookReady
        ? blockReason(queueReceipt(r), flows, asOf)
        : "";
  // Every approved receipt (human, 2026-11-05); one dated after the allocation date says so.
  const pending = receipts
    .filter((r) => r.status === RECEIPT_STATUS.approved && inCriteria(r))
    .map((r) => {
      const blocked = why(r);
      return {
        ...r,
        blocked,
        statusText:
          blocked || (r.allocated > 0 ? "Partially Allocated" : "Pending"),
      };
    });
  const allocatedRows = register.filter(inCriteria);
  const scoped = receipts.filter(inCriteria);
  const kpi = {
    count: scoped.length,
    total: scoped.reduce((a, r) => a + r.amount, 0),
    unallocated: scoped.reduce((a, r) => a + r.remaining, 0),
  };

  // The dropdowns, each narrowed by the choices above it (the prototype's cascade).
  const inCompany = receipts.filter((r) => r.companyCode === f.companyCode);
  const openOrDone = [
    ...inCompany.filter((r) => paise(r.remaining) > 0),
    ...register.filter((a) => a.companyCode === f.companyCode),
  ];
  const customerOptions = [
    ...new Map(
      openOrDone.filter((x) => x.custNo).map((x) => [x.custNo, x.custName]),
    ).entries(),
  ];
  const sanctionOptions = [
    ...new Set(
      openOrDone
        .filter((x) => x.sanctionNo && (!f.customer || x.custNo === f.customer))
        .map((x) => x.sanctionNo),
    ),
  ].sort();
  const disbursementOptions = f.sanction
    ? [
        ...new Set(
          openOrDone
            .filter((x) => x.disbursementNo && x.sanctionNo === f.sanction)
            .map((x) => x.disbursementNo),
        ),
      ].sort()
    : [];
  const companyOptions = companies.length
    ? companies
    : [...new Set(receipts.map((r) => r.companyCode))].map((code) => ({
        code,
        name: "",
      }));
  const set = (k) => (e) => {
    const v = e.target.value;
    setSelected(new Set());
    setF((x) => {
      if (k === "companyCode")
        return {
          ...x,
          companyCode: v,
          customer: "",
          sanction: "",
          disbursement: "",
        };
      if (k === "customer")
        return { ...x, customer: v, sanction: "", disbursement: "" };
      if (k === "sanction") {
        const owner = openOrDone.find((y) => y.sanctionNo === v)?.custNo;
        return {
          ...x,
          sanction: v,
          disbursement: "",
          customer: v && owner ? owner : x.customer,
        };
      }
      return { ...x, [k]: v };
    });
  };

  /* A receipt as the queue takes it. */
  function queueReceipt(r) {
    return {
      companyCode: r.companyCode,
      sanctionNo: r.sanctionNo,
      customer: r.custNo,
      date: r.date,
      // What it has left: the invoice check looks only at the dues it reaches.
      amount: r.remaining,
      // Sale proceeds (04) are not held to the invoice check (allocation-queue.mjs invoiceChecked).
      purpose: r.purpose,
    };
  }
  /* The receipts' allocation as SAP will post it, oldest receipt first (SAP's order), each against
     what the ones before it leave open; or a reason there is none. */
  function previewFor(chosen, single) {
    if (!bookReady)
      return setNotice(
        book.error
          ? `The dues could not be loaded: ${book.error}`
          : "The dues are still loading. Try again in a moment.",
      );
    const ordered = chosen
      .slice()
      .sort(
        (a, b) =>
          String(a.date).localeCompare(String(b.date)) ||
          String(a.srNo).localeCompare(String(b.srNo)),
      );
    const plans = previewAllocation(
      ordered.map((r) => ({ ...queueReceipt(r), amount: r.remaining })),
      flows,
      asOf,
    );
    const items = ordered
      .map((r, i) => ({ receipt: r, ...plans[i] }))
      .filter((x) => x.dues.length || x.carried.length);
    if (!items.length)
      return setNotice(
        single
          ? `No open dues on or before ${date(asOf)}. The receipt keeps its remaining amount.`
          : `No open dues on or before ${date(asOf)} for the selected receipts.`,
      );
    setPosting({ busy: false, error: "" });
    setPreview({ companyCode: f.companyCode, asOf, items });
  }
  async function confirm() {
    if (sending.current) return;
    sending.current = true;
    setPosting({ busy: true, error: "" });
    try {
      const r = await act(
        "allocationPost",
        {
          receiptIds: preview.items.map((x) => x.receipt.id),
          allocationDate: preview.asOf,
        },
        false,
      );
      setPreview(null);
      setSelected(new Set());
      setResult(r.allocationRun);
      loadBook();
    } catch (e) {
      setPosting({ busy: false, error: e.message });
    } finally {
      sending.current = false;
    }
  }
  function cancel() {
    setPreview(null);
    setNotice("Allocation cancelled — no changes were saved.");
  }

  const eligible = pending.filter((r) => !r.blocked);
  const chosen = pending.filter((r) => selected.has(r.id) && !r.blocked);
  const toggle = (id, on) =>
    setSelected((s) => {
      const n = new Set(s);
      on ? n.add(id) : n.delete(id);
      return n;
    });

  return (
    <div className="ra-page">
      <div className="ra-kpis" aria-label="Totals">
        <KpiButton
          title="Total Receipts"
          value={kpi.count}
          drill={{
            rows: scoped,
            cols: receiptKpiCols,
            onRow: (r) => setModal({ type: "receipt", id: r.id }),
          }}
        >
          <span>Total Receipts</span>
          <b>{countText(kpi.count)}</b>
        </KpiButton>
        <KpiButton
          title="Total Received Amount"
          value={total(kpi.total)}
          drill={{
            rows: scoped,
            cols: receiptKpiCols,
            onRow: (r) => setModal({ type: "receipt", id: r.id }),
          }}
        >
          <span>Total Received Amount</span>
          <b>{kpi.count ? figure(total(kpi.total)) : ""}</b>
        </KpiButton>
        <KpiButton
          title="Unallocated Amount"
          value={total(kpi.unallocated)}
          drill={{
            rows: scoped.filter((r) => r.remaining > 0),
            cols: receiptKpiCols,
            onRow: (r) => setModal({ type: "receipt", id: r.id }),
          }}
        >
          <span>Unallocated Amount</span>
          <b>{kpi.count ? figure(total(kpi.unallocated)) : ""}</b>
        </KpiButton>
      </div>

      <Panel
        className="rc-card"
        title="Selection Criteria"
        action={
          <div className="ra-actions">
            {refreshButton}
            <button
              type="button"
              className="text-button"
              onClick={() => setOpen((o) => !o)}
              aria-expanded={open}
            >
              {open ? "Hide" : "Show"}
            </button>
          </div>
        }
      >
        {open && (
          <div className="rc-criteria inv-criteria">
            <label className="field" data-size="md">
              <span>
                Company Code<em> *</em>
              </span>
              <SearchSelect
                aria-label="Company Code"
                value={f.companyCode}
                onChange={set("companyCode")}
              >
                <option value="">Select company code…</option>
                {companyOptions.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name ? `${c.code} - ${c.name}` : c.code}
                  </option>
                ))}
              </SearchSelect>
            </label>
            <label className="field" data-size="sm">
              <span>
                Allocation Date<em> *</em>
              </span>
              <input
                type="date"
                aria-label="Allocation Date"
                value={asOf}
                onChange={(e) => (
                  setSelected(new Set()),
                  setAsOf(e.target.value || localToday())
                )}
              />
            </label>
            <label className="field" data-size="lg">
              <span>Customer</span>
              <SearchSelect
                aria-label="Customer"
                value={f.customer}
                onChange={set("customer")}
                disabled={!f.companyCode}
              >
                <option value="">All customers</option>
                {customerOptions.map(([code, name]) => (
                  <option key={code} value={code}>
                    {name ? `${code} - ${name}` : code}
                  </option>
                ))}
              </SearchSelect>
            </label>
            <label className="field" data-size="md">
              <span>Sanction Number</span>
              <SearchSelect
                aria-label="Sanction Number"
                value={f.sanction}
                onChange={set("sanction")}
                disabled={!f.companyCode}
              >
                <option value="">All sanctions</option>
                {sanctionOptions.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </SearchSelect>
            </label>
            <label className="field" data-size="md">
              <span>Disbursement No</span>
              <SearchSelect
                aria-label="Disbursement No"
                value={f.disbursement}
                onChange={set("disbursement")}
                disabled={!f.sanction}
              >
                <option value="">All disbursements</option>
                {disbursementOptions.map((x) => (
                  <option key={x} value={x}>
                    {x}
                  </option>
                ))}
              </SearchSelect>
              {f.disbursement && (
                <DrawdownLink
                  number={f.disbursement}
                  companyCode={f.companyCode}
                />
              )}
            </label>
            <div className="rc-criteria-actions">
              <Button
                type="button"
                secondary
                onClick={() => (
                  setF({ ...EMPTY }),
                  setAsOf(localToday()),
                  setSelected(new Set())
                )}
              >
                Clear Data
              </Button>
            </div>
          </div>
        )}
        {book.loading && (
          <Skeleton variant="table" rows={4} label="Loading the open dues from SAP" />
        )}
        {book.error && (
          <p className="rc-err rc-criteria-note" role="alert">
            The dues could not be loaded: {book.error}{" "}
            <button
              type="button"
              className="text-button"
              onClick={() => loadBook()}
            >
              Retry
            </button>
          </p>
        )}
      </Panel>

      <div className="ra-tabs-row">
        <div className="tabs" role="tablist">
          <button
            role="tab"
            aria-selected={tab === "pending"}
            className={tab === "pending" ? "active" : ""}
            onClick={() => setTab("pending")}
          >
            To Be Allocated <span className="ra-count">{pending.length}</span>
          </button>
          <button
            role="tab"
            aria-selected={tab === "allocated"}
            className={tab === "allocated" ? "active" : ""}
            onClick={() => setTab("allocated")}
          >
            Allocated <span className="ra-count">{allocatedRows.length}</span>
          </button>
        </div>
        <div className="ra-unit" role="group" aria-label="Amounts in">
          <span>Amt:</span>
          <button
            type="button"
            className={!crores ? "active" : ""}
            onClick={() => setCrores(false)}
          >
            Actual
          </button>
          <button
            type="button"
            className={crores ? "active" : ""}
            onClick={() => setCrores(true)}
          >
            Crores
          </button>
        </div>
      </div>

      {prepaymentOnlyCount > 0 && (
        <p className="panel-note" role="note">
          {prepaymentOnlyCount} Asset Sold, Full or Partial prepayment {prepaymentOnlyCount === 1 ? "receipt is" : "receipts are"} used on the Prepayment screen, not allocated here.
        </p>
      )}

      {tab === "pending" ? (
        <Panel
          className="rc-card"
          title="To Be Allocated"
          subtitle="Approved receipts with an amount left. Allocate shows the dues SAP will pay, oldest first; you confirm before anything is posted"
          action={
            <div className="ra-actions">
              <Button
                type="button"
                secondary
                disabled={!eligible.length}
                onClick={() =>
                  setSelected(
                    chosen.length === eligible.length
                      ? new Set()
                      : new Set(eligible.map((r) => r.id)),
                  )
                }
              >
                {chosen.length && chosen.length === eligible.length
                  ? "Clear selection"
                  : `Select all eligible (${eligible.length})`}
              </Button>
              <Button
                type="button"
                disabled={!chosen.length || busy || !bookReady}
                onClick={() => previewFor(chosen, false)}
              >
                Allocate{chosen.length ? ` selected (${chosen.length})` : ""}
              </Button>
            </div>
          }
        >
          <Table refresh={false}
            cols={[
              {
                key: "select",
                label: "Select",
                render: (r) => (
                  <input
                    type="checkbox"
                    aria-label={`Select receipt ${r.receiptNo}`}
                    disabled={!!r.blocked}
                    title={r.blocked || undefined}
                    checked={selected.has(r.id) && !r.blocked}
                    onChange={(e) => toggle(r.id, e.target.checked)}
                  />
                ),
                export: () => "",
              },
              {
                key: "action",
                label: "Action",
                render: (r) => (
                  <button
                    type="button"
                    className="rc-row-action"
                    disabled={!!r.blocked || busy || !bookReady}
                    title={r.blocked || undefined}
                    onClick={() => previewFor([r], true)}
                  >
                    Allocate
                  </button>
                ),
                export: () => "",
              },
              { key: "custNo", label: "Customer No" },
              {
                key: "custName",
                label: "Customer Name",
                render: (r) => dash(r.custName),
              },
              {
                key: "sanctionNo",
                label: "Sanction No",
                render: (r) =>
                  r.sanctionNo ? (
                    <FacilityLink number={r.sanctionNo} companyCode={r.companyCode} />
                  ) : (
                    <span title="Receipt on customer level">—</span>
                  ),
              },
              {
                key: "disbursementNo",
                label: "Disb No",
                render: (r) => (
                  <DrawdownLink
                    number={r.disbursementNo}
                    companyCode={r.companyCode}
                  />
                ),
              },
              { key: "receiptNo", label: "Receipt ID", link: true },
              {
                key: "date",
                label: "Receipt Date",
                render: (r) => date(r.date),
                export: (r) => date(r.date),
              },
              { key: "utrNo", label: "UTR No", render: (r) => dash(r.utrNo) },
              {
                key: "purposeText",
                label: "Purpose",
                render: (r) => dash(r.purposeText),
              },
              {
                key: "amount",
                label: head("Receipt Amt"),
                numeric: true,
                formatTotal: money,
                render: (r) => (
                  <ReceiptAmountLink receipt={r}>
                    {money(r.amount)}
                  </ReceiptAmountLink>
                ),
                export: (r) => r.amount,
              },
              {
                key: "allocated",
                label: head("Allocated Amt"),
                numeric: true,
                formatTotal: money,
                render: (r) => money(r.allocated),
                export: (r) => r.allocated,
              },
              {
                key: "remaining",
                label: head("Remaining Amt"),
                numeric: true,
                formatTotal: money,
                render: (r) => money(r.remaining),
                export: (r) => r.remaining,
              },
              {
                key: "statusText",
                label: "Status",
                render: (r) =>
                  r.blocked ? (
                    <span className="ra-blocked">{r.blocked}</span>
                  ) : (
                    <Badge>{r.statusText}</Badge>
                  ),
              },
            ]}
            rows={pending}
            name="Receipts to be allocated"
            filterColumns={["statusText"]}
            onRow={(r) => setModal({ type: "receipt", id: r.id })}
          />
          {pending.length === 0 && (
            <p className="panel-note rc-empty-note">
              Nothing left to allocate for these criteria. The Allocated tab has
              what was allocated.
            </p>
          )}
        </Panel>
      ) : (
        <Panel
          className="rc-card"
          title="Allocated"
          subtitle="Dues paid from receipts, as SAP's T008 holds them: each due's total allocated and the latest receipt that paid it"
        >
          <Table refresh={false}
            cols={[
              { key: "custNo", label: "Customer Number" },
              {
                key: "custName",
                label: "Customer Name",
                render: (r) => dash(r.custName),
              },
              {
                key: "sanctionNo",
                label: "Sanction Number",
                render: (r) => <FacilityLink number={r.sanctionNo} companyCode={r.companyCode} />,
              },
              {
                key: "disbursementNo",
                label: "Disb No",
                render: (r) => (
                  <DrawdownLink
                    number={r.disbursementNo}
                    companyCode={r.companyCode}
                  />
                ),
              },
              { key: "flowText", label: "Flow Type", link: true },
              {
                key: "payDate",
                label: "Pay Date",
                render: (r) => date(r.payDate),
                export: (r) => date(r.payDate),
              },
              {
                key: "receiptNo",
                label: "Receipt ID",
                render: (r) => (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() =>
                      setModal({ type: "receiptAllocation", id: r.receiptId })
                    }
                  >
                    {r.receiptNo}
                  </button>
                ),
                export: (r) => r.receiptNo,
              },
              {
                key: "allocDate",
                label: "Allocation Date",
                render: (r) => (r.allocDate ? date(r.allocDate) : "—"),
                export: (r) => (r.allocDate ? date(r.allocDate) : ""),
              },
              {
                key: "allocated",
                label: head("Allocated Amount"),
                numeric: true,
                formatTotal: money,
                render: (r) => money(r.allocated),
                export: (r) => r.allocated,
              },
              {
                key: "enteredBy",
                label: "Entered By",
                render: (r) => dash(r.enteredBy),
              },
              {
                key: "enteredOn",
                label: "Entered On",
                render: (r) => (r.enteredOn ? date(r.enteredOn) : "—"),
                export: (r) => (r.enteredOn ? date(r.enteredOn) : ""),
              },
            ]}
            rows={allocatedRows}
            name="Allocated"
            onRow={setDetail}
            // Each Drawdown once, its allocations under it (human, 2026-11-13; tables/tree.jsx).
            tree={ALLOCATED_TREE}
          />
          {allocatedRows.length === 0 ? (
            <p className="panel-note rc-empty-note">
              No allocations posted yet for these criteria.
            </p>
          ) : (
            <p className="ra-footnote">
              <b>Filtered:</b> {allocatedRows.length} record
              {allocatedRows.length === 1 ? "" : "s"} &nbsp;|&nbsp;{" "}
              <b>Total Allocated:</b>{" "}
              {money(allocatedRows.reduce((a, r) => a + r.allocated, 0))}
            </p>
          )}
        </Panel>
      )}

      {preview && (
        <ConfirmModal
          preview={preview}
          posting={posting}
          onCancel={cancel}
          onConfirm={confirm}
        />
      )}
      {result && <ResultModal run={result} onClose={() => setResult(null)} />}
      {detail && (
        <AllocationDetailModal
          detail={detail}
          onClose={() => setDetail(null)}
        />
      )}
    </div>
  );
}

function Cards({ items, disabled = false }) {
  return (
    <div className="ra-cards">
      {items.map(([label, value, sub, tone, drill]) => (
        <KpiButton
          key={label}
          title={label}
          value={value}
          drill={drill}
          disabled={disabled}
          className={"ra-card" + (tone ? " " + tone : "")}
        >
          <span>{label}</span>
          <b>{figure(value)}</b>
          <small>{sub}</small>
        </KpiButton>
      ))}
    </div>
  );
}

export function ConfirmModal({ preview, posting, onCancel, onConfirm }) {
  const sum = (k) => rupees(preview.items.reduce((a, x) => a + paise(x[k]), 0));
  const count = preview.items.length,
    s = count === 1 ? "" : "s";
  const receiptRows = preview.items.map((p) => ({
    ...p.receipt,
    amount: p.amount,
    allocated: p.allocated,
    remaining: p.remaining,
  }));
  const dues = preview.items.flatMap((p) =>
    p.dues.map((d) => ({
      ...d,
      id: `${p.receipt.id}#${d.id}`,
      receiptNo: p.receipt.receiptNo,
    })),
  );
  const firstDues = new Map();
  for (const plan of preview.items)
    for (const due of plan.dues)
      if (!firstDues.has(due.id)) firstDues.set(due.id, due);
  const eligible = [...firstDues.values()];
  const receiptDrill = (rows) => ({
    rows,
    cols: [...receiptKpiCols, kpiAmount("allocated", "Allocated Amount")],
  });
  return (
    <Modal
      title="Confirm Receipt Allocation"
      subtitle="Review each receipt, its FIFO allocation order and the remaining dues before confirming."
      onClose={onCancel}
      wide="full"
      className="ra-review"
      closeDisabled={posting.busy}
    >
      <div className="ra-context" aria-label="Allocation session">
        <span>
          <Building2 size={14} /> Company Code <b>{preview.companyCode}</b>
        </span>
        <span>
          <CalendarDays size={14} /> Allocation Date <b>{date(preview.asOf)}</b>
        </span>
        <span>
          <ReceiptText size={14} />
          <b>{count}</b> receipt{s} selected
        </span>
        <span className="ra-currency">All amounts in INR (₹)</span>
      </div>
      <div className="ra-modal-body">
        <Cards
          disabled={posting.busy}
          items={[
            [
              "Receipt Amount",
              num(sum("amount")),
              `Available across ${count} receipt${s}`,
              "blue",
              receiptDrill(receiptRows),
            ],
            [
              "Eligible Dues",
              num(eligibleDues(preview.items)),
              `Due on or before ${date(preview.asOf)}`,
              "",
              { rows: eligible, cols: dueKpiCols },
            ],
            [
              "Allocated Amount",
              num(sum("allocated")),
              "Applied to eligible dues",
              "green",
              {
                rows: dues.filter((d) => d.allocated > 0),
                cols: [
                  { key: "receiptNo", label: "Receipt No" },
                  ...dueKpiCols,
                  kpiAmount("allocated", "Allocated Amount"),
                ],
              },
            ],
            [
              "Remaining Amount",
              num(sum("remaining")),
              sum("advance") > 0
                ? `Retained on the receipts · ${num(sum("advance"))} held as advance on dues`
                : "Retained on the receipts",
              "",
              receiptDrill(receiptRows.filter((r) => r.remaining > 0)),
            ],
          ]}
        />
        {preview.items.map((plan, index) => (
          <ReceiptPlan
            key={plan.receipt.id}
            plan={plan}
            companyCode={preview.companyCode}
            asOf={preview.asOf}
            index={index}
            count={count}
          />
        ))}
        {posting.error && (
          <p className="rc-err" role="alert">
            {posting.error}
          </p>
        )}
      </div>
      <footer className="modal-foot record-foot ra-foot">
        <small className="muted">
          <CheckCircle2 size={14} />
          <span>
            {count} receipt{s} · {num(sum("allocated"))} to allocate. Confirm
            posts this allocation to SAP.
          </span>
        </small>
        <div className="record-actions">
          <Button
            type="button"
            secondary
            onClick={onCancel}
            disabled={posting.busy}
          >
            Cancel
          </Button>
          <Button type="button" onClick={onConfirm} disabled={posting.busy}>
            {posting.busy ? "Posting allocation…" : "Confirm Allocation"}
          </Button>
        </div>
      </footer>
    </Modal>
  );
}

const PILL = {
  "Fully Paid": "full",
  "Dues Cleared": "full",
  "Fully Allocated": "full",
  "Partially Paid": "part",
  "Partially Cleared": "part",
  "Partially Allocated": "part",
};
const dueKpiCols = [
  { key: "disbursementNo", label: "Disbursement No" },
  { key: "flowType", label: "Flow Type" },
  { key: "flowName", label: "Flow" },
  kpiDate("payDate", "Due Date"),
  kpiAmount("due", "Eligible Dues"),
];
/* The shared status pill (components/Badge.jsx): full → green, part → amber. */
const Pill = ({ status }) => <Badge tone={PILL[status] === "full" ? "green" : PILL[status] === "part" ? "amber" : undefined}>{status}</Badge>;

function ReceiptPlan({ plan, companyCode, asOf, index, count }) {
  const r = plan.receipt,
    sanctionWise = plan.basis === "sanction",
    advance = plan.advance > 0;
  return (
    <section className="ra-group detail-section" aria-label={`Receipt ${r.receiptNo}`}>
      <header className="ra-receipt-head">
        <div className="ra-receipt-title">
          <i>
            <ReceiptText size={18} />
          </i>
          <div>
            <small>
              Receipt {index + 1} of {count}
            </small>
            <h3>Receipt {displayIdentifier(r.receiptNo)}</h3>
            <p>
              {sanctionWise ? `Sanction ${r.sanctionNo} · ` : "Customer "}
              {r.custNo}
              {r.custName ? ` - ${r.custName}` : ""}
            </p>
          </div>
        </div>
        <Pill status={plan.status} />
      </header>
      <ReviewSection
        title="Receipt summary"
        description="Receipt details and the amount available for this allocation."
      />
      <div className="ra-scroll">
        <table className="ra-t ra-summary" aria-label="Receipt summary">
          <thead>
            <tr>
              <th>Receipt Date</th>
              <th>UTR No</th>
              <th>Purpose</th>
              <th>Upload Basis</th>
              <th className="r">Receipt Amt (₹)</th>
              <th className="r">Eligible Dues (₹)</th>
              <th className="r">Allocated Amt (₹)</th>
              <th className="r">Remaining Amt (₹)</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <DisplayValue>{date(r.date)}</DisplayValue>
              </td>
              <td>
                <DisplayValue>{dash(r.utrNo)}</DisplayValue>
              </td>
              <td>
                <DisplayValue>{dash(r.purposeText)}</DisplayValue>
              </td>
              <td>
                <DisplayValue>
                  {sanctionWise
                    ? "Sanction Wise"
                    : "Customer Wise (all sanctions)"}
                </DisplayValue>
              </td>
              <td
                className="r"
                title={
                  r.allocated > 0
                    ? `${num(plan.amount)} left of ${num(r.amount)}`
                    : undefined
                }
              >
                {num(plan.amount)}
              </td>
              <td className="r">
                <DisplayValue>{num(plan.eligible)}</DisplayValue>
              </td>
              <td className="r ra-alloc">
                <DisplayValue>{num(plan.allocated)}</DisplayValue>
              </td>
              <td className="r">
                <DisplayValue>{num(plan.remaining)}</DisplayValue>
              </td>
              <td>
                <Pill status={plan.status} />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      {plan.carried.length > 0 && (
        <>
          <ReviewSection
            title="Advances carried first"
            description="Paid dues holding an advance pay their sanction's open dues before this receipt is used."
          />
          <div className="ra-scroll">
            <table className="ra-t" aria-label="Advances carried">
              <thead>
                <tr>
                  <th>From Disb No</th>
                  <th>From Due</th>
                  <th>To Disb No</th>
                  <th>To Due</th>
                  <th className="r">Carried (₹)</th>
                </tr>
              </thead>
              <tbody>
                {plan.carried.map((m) => (
                  <tr key={`${m.from}>${m.to}`}>
                    <td>
                      <DrawdownLink
                        number={m.fromDue.disbursementNo}
                        companyCode={companyCode}
                      />
                    </td>
                    <td>
                      <DisplayValue>
                        {`${m.fromDue.flowType} · ${date(m.fromDue.payDate)}`}
                      </DisplayValue>
                    </td>
                    <td>
                      <DrawdownLink
                        number={m.toDue.disbursementNo}
                        companyCode={companyCode}
                      />
                    </td>
                    <td>
                      <DisplayValue>
                        {`${m.toDue.flowType} · ${date(m.toDue.payDate)}`}
                      </DisplayValue>
                    </td>
                    <td className="r ra-alloc">
                      <DisplayValue>{num(m.amount)}</DisplayValue>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <ReviewSection
        title="FIFO allocation of dues"
        description={`${sanctionWise ? "Sanction dues: oldest due date first, then priority" : "Customer dues: oldest disbursement first, then its oldest due"}. Dues through ${date(asOf)}.${advance ? ` ${num(plan.advance)} beyond the dues is held as an advance on the last due paid (balance +).` : ""}`}
      />
      <div className="ra-scroll">
        <table className="ra-t ra-queue" aria-label="FIFO allocation of dues">
          <thead>
            <tr>
              <th>FIFO Seq</th>
              {!sanctionWise && <th>Sanction No</th>}
              <th>Disb No</th>
              {!sanctionWise && <th>Disb Date</th>}
              <th>Flow Type</th>
              <th>Flow Date</th>
              <th>Priority</th>
              <th className="r">Due Amt (₹)</th>
              <th className="r">Dues Ahead in Queue (₹)</th>
              <th className="r">Allocated Amt (₹)</th>
              {advance && <th className="r">Advance (₹)</th>}
              <th className="r">Outstanding After (₹)</th>
              <th>Flow Status</th>
            </tr>
          </thead>
          <tbody>
            {plan.dues.map((d) => (
              <tr key={d.id}>
                <td>
                  <DisplayValue>{d.seq}</DisplayValue>
                </td>
                {!sanctionWise && (
                  <td>
                    <DisplayValue>
                      <FacilityLink number={d.sanctionNo} companyCode={companyCode} />
                    </DisplayValue>
                  </td>
                )}
                <td>
                  <DrawdownLink
                    number={d.disbursementNo}
                    companyCode={companyCode}
                  />
                </td>
                {!sanctionWise && (
                  <td>
                    <DisplayValue>
                      {d.disbursementDate ? date(d.disbursementDate) : "—"}
                    </DisplayValue>
                  </td>
                )}
                <td>
                  <DisplayValue>
                    {d.flowName ? `${d.flowType} - ${d.flowName}` : d.flowType}
                  </DisplayValue>
                </td>
                <td>
                  <DisplayValue>{date(d.payDate)}</DisplayValue>
                </td>
                <td>
                  <DisplayValue>{d.priority}</DisplayValue>
                </td>
                <td className="r">
                  <DisplayValue>{num(d.due)}</DisplayValue>
                </td>
                <td className="r ra-muted">
                  <DisplayValue>{num(d.ahead)}</DisplayValue>
                </td>
                <td className="r ra-alloc">
                  <DisplayValue>{num(d.allocated)}</DisplayValue>
                </td>
                {advance && (
                  <td className="r">
                    <DisplayValue>{d.advance > 0 ? `+${num(d.advance)}` : "—"}</DisplayValue>
                  </td>
                )}
                <td className="r">
                  <DisplayValue>{num(d.after)}</DisplayValue>
                </td>
                <td>
                  <Pill status={d.status} />
                </td>
              </tr>
            ))}
          </tbody>
          <TotalsRow
            cols={[
              { key: "label", colSpan: sanctionWise ? 5 : 7 },
              { key: "due", total: true },
              { key: "ahead", total: false },
              { key: "allocated", total: true },
              ...(advance ? [{ key: "advance", total: true }] : []),
              { key: "after", total: true },
              { key: "status" },
            ]}
            rows={plan.dues}
          />
        </table>
      </div>
      <ReviewSection
        title="Disbursement summary"
        description="Allocation and outstanding dues for each disbursement after this receipt is applied."
      />
      <div className="ra-scroll">
        <table className="ra-t ra-disb" aria-label="Disbursement-wise result">
          <thead>
            <tr>
              <th>Sanction No</th>
              <th>Disb No</th>
              <th>Disb Date</th>
              <th className="r">Disb Dues (₹)</th>
              <th className="r">Allocated Amt (₹)</th>
              <th className="r">Dues O/S After (₹)</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {plan.disbursements.map((x) => (
              <tr key={x.disbursementNo}>
                <td>
                  <DisplayValue>
                    <FacilityLink number={x.sanctionNo} companyCode={companyCode} />
                  </DisplayValue>
                </td>
                <td>
                  <DrawdownLink
                    number={x.disbursementNo}
                    companyCode={companyCode}
                  />
                </td>
                <td>
                  <DisplayValue>
                    {x.disbursementDate ? date(x.disbursementDate) : "—"}
                  </DisplayValue>
                </td>
                <td className="r">
                  <DisplayValue>{num(x.dues)}</DisplayValue>
                </td>
                <td className="r ra-alloc">
                  <DisplayValue>{num(x.allocated)}</DisplayValue>
                </td>
                <td className="r">
                  <DisplayValue>{num(x.after)}</DisplayValue>
                </td>
                <td>
                  <Pill status={x.status} />
                </td>
              </tr>
            ))}
          </tbody>
          <TotalsRow
            cols={[
              { key: "label", colSpan: 3 },
              { key: "dues", total: true },
              { key: "allocated", total: true },
              { key: "after", total: true },
              { key: "status" },
            ]}
            rows={plan.disbursements}
          />
        </table>
      </div>
    </section>
  );
}

function ReviewSection({ title, description }) {
  return (
    <div className="ra-section-head">
      <div>
        <h4>{title}</h4>
        <p>{description}</p>
      </div>
    </div>
  );
}

export function ResultModal({ run, onClose }) {
  const ok = run.results.filter((r) => r.status === "S"),
    bad = run.results.filter((r) => r.status !== "S");
  const allocated = ok.reduce((a, r) => a + r.allocated, 0),
    remaining = ok.reduce((a, r) => a + r.remaining, 0),
    dues = ok.reduce((a, r) => a + r.dues.length, 0);
  const receipts = ok.map((r) => ({
    ...r,
    id: r.srNo,
    receiptNo: r.srNo,
    amount: r.received,
  }));
  const lines = ok.flatMap((r) =>
    r.dues.map((d) => ({ ...d, id: `${r.srNo}#${d.id}`, receiptNo: r.srNo })),
  );
  const receiptDrill = (rows) => ({
    rows,
    cols: [
      { key: "receiptNo", label: "Receipt No" },
      { key: "allocationNo", label: "Allocation No" },
      kpiAmount("allocated", "Allocated Amount"),
      kpiAmount("remaining", "Remaining Amount"),
    ],
  });
  return (
    <Modal
      title="Allocation Posted"
      subtitle={`${ok.length} of ${run.results.length} receipt${run.results.length === 1 ? "" : "s"} allocated`}
      onClose={onClose}
      wide="full"
    >
      <div className="ra-modal-body">
        <Cards
          items={[
            [
              "Allocation Amount",
              num(allocated),
              `to ${dues} due${dues === 1 ? "" : "s"}`,
              "blue",
              {
                rows: lines,
                cols: [
                  { key: "receiptNo", label: "Receipt No" },
                  { key: "disbursementNo", label: "Disbursement No" },
                  kpiDate("payDate", "Due Date"),
                  kpiAmount("allocation", "Allocated Amount"),
                  kpiAmount("balance", "Balance (−/+)"),
                ],
              },
            ],
            [
              "Remaining Amount",
              num(remaining),
              "kept on the receipts",
              "green",
              receiptDrill(receipts.filter((r) => r.remaining > 0)),
            ],
            [
              "Allocated",
              `${ok.length} of ${run.results.length}`,
              "receipts",
              "",
              receiptDrill(receipts),
            ],
          ]}
        />
        {ok.map((r) => (
          <section
            key={r.srNo}
            className="ra-group"
            aria-label={`Receipt ${r.srNo}`}
          >
            <header>
              <b>
                <span>Receipt {displayIdentifier(r.srNo)}</span> Allocation No.{" "}
                {displayIdentifier(r.allocationNo)}
              </b>
              <span className="ra-group-meta">
                {r.basis === "sanction"
                  ? `Sanction ${r.sanctionNo}`
                  : `Customer ${r.customer}`}{" "}
                · Allocated <b>{num(r.allocated)}</b>
                {r.advance > 0 && (
                  <>
                    {" "}
                    (advance on dues <b>+{num(r.advance)}</b>)
                  </>
                )}{" "}
                · Remaining <b>{num(r.remaining)}</b> ·{" "}
                {r.full ? "Fully Allocated" : "Partially Allocated"}
              </span>
            </header>
            {r.message && <small className="ra-small">{r.message}</small>}
            <table className="ra-t">
              <thead>
                <tr>
                  <th>Sanction No</th>
                  <th>Disb No</th>
                  <th>Due Date</th>
                  <th>Flow</th>
                  <th className="r">Due Amount</th>
                  <th className="r">Allocation</th>
                  <th
                    className="r"
                    title="As SAP holds it: − still owed, + advance held on the due"
                  >
                    Balance Amount (−/+)
                  </th>
                  <th className="r">Status</th>
                </tr>
              </thead>
              <tbody>
                {r.dues.map((d) => (
                  <tr key={d.id}>
                    <td>
                      <DisplayValue>
                        <FacilityLink number={d.sanctionNo} companyCode={r.companyCode} />
                      </DisplayValue>
                    </td>
                    <td>
                      <DisplayValue>
                        <DrawdownLink
                          number={d.disbursementNo}
                          companyCode={r.companyCode}
                        />
                      </DisplayValue>
                    </td>
                    <td>
                      <DisplayValue>{date(d.payDate)}</DisplayValue>
                    </td>
                    <td>
                      <DisplayValue>{d.flowName || d.flowType}</DisplayValue>
                    </td>
                    <td className="r">
                      <DisplayValue>{num(d.dueAmount)}</DisplayValue>
                    </td>
                    <td className="r ra-alloc">
                      <DisplayValue>{num(d.allocation)}</DisplayValue>
                    </td>
                    <td className="r">
                      <DisplayValue>{signed(d.balance)}</DisplayValue>
                    </td>
                    <td className="r">
                      <Badge tone={d.full ? "green" : "amber"} icon={d.full ? undefined : CircleDashed}>
                        {d.allocation < 0
                          ? "Advance carried"
                          : d.balance > 0
                            ? "Full + Advance"
                            : d.full
                              ? "Full"
                              : "Partial"}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
              <TotalsRow
                cols={[
                  { key: "label", colSpan: 4 },
                  { key: "dueAmount", total: true },
                  { key: "allocation", total: true },
                  { key: "balance", total: true },
                  { key: "status" },
                ]}
                rows={r.dues}
              />
            </table>
          </section>
        ))}
        {bad.map((r) => (
          <div key={r.srNo} className="ra-notposted" role="alert">
            <span>Receipt {r.srNo} — not allocated</span>
            <span>{r.message}</span>
          </div>
        ))}
      </div>
      <footer className="modal-foot">
        <Button type="button" onClick={onClose}>
          Done
        </Button>
      </footer>
    </Modal>
  );
}

export function AllocationDetailModal({ detail, onClose }) {
  return (
    <Modal
      wide="preview"
      title="Allocation Detail"
      subtitle={`Receipt ${detail.receiptNo}`}
      onClose={onClose}
    >
      <dl className="ra-detail">
        {[
          ["Company Code", detail.companyCode],
          [
            "Customer",
            `${detail.custNo}${detail.custName ? ` - ${detail.custName}` : ""}`,
          ],
          ["Sanction Number", <FacilityLink number={detail.sanctionNo} companyCode={detail.companyCode} />],
          [
            "Disbursement No",
            <DrawdownLink
              number={detail.disbursementNo}
              companyCode={detail.companyCode}
            />,
          ],
          ["Flow Type", detail.flowText],
          ["Pay Date", date(detail.payDate)],
          ["Receipt ID", detail.receiptNo],
          ["Allocation Date", detail.allocDate ? date(detail.allocDate) : "—"],
          ["Allocated Amount (₹)", num(detail.allocated)],
          ["Due Amount (₹)", num(detail.flowAmount)],
          ["Due Remaining (₹)", num(detail.flowRemaining)],
          ["Due Balance (₹)", signed(detail.flowBalance)],
          ["Entered By", dash(detail.enteredBy)],
          ["Entered On", detail.enteredOn ? date(detail.enteredOn) : "—"],
        ].map(([k, v]) => (
          <div key={k} className={k === "Customer" ? "detail-field-wide" : undefined}>
            <dt>{k}</dt>
            <dd>
              <DisplayValue>{v}</DisplayValue>
            </dd>
          </div>
        ))}
      </dl>
    </Modal>
  );
}
