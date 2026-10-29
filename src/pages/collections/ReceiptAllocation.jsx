/*
 * Receipt Allocation: the checker's Allocations page, after the SAP prototype the human
 * gave on 2026-10-14 ("Reciept Allocaiton HTML" and its ABAP ZFS_LMSDEMO_R007).
 *
 *   Selection Criteria  Company Code* and Key Date* (today by default); Customer, then
 *                Sanction No., then Disbursement No., each narrowing the next. Every change
 *                applies at once to both tabs and to the header totals.
 *   To Be Allocated  approved receipts with something left (T007), not cancelled or
 *                written off. A receipt received after the key date, or with no due of its
 *                own scope by then, cannot be picked (it says why). Allocate (one receipt)
 *                or Allocate selected (several) previews the waterfall and asks to confirm.
 *   Allocated    the T008 flows receipts have paid: each flow's total so far and the latest
 *                receipt that paid it (SAP has no allocation register, so earlier receipts
 *                of a flow are not listed).
 *
 * The waterfall (server/services/allocation-waterfall.mjs) runs here on the open dues of
 * the company code up to the key date (GET /api/sap/allocation-book) for the preview;
 * Confirm sends only the runs and the key date (allocationPost, checker-only), and the
 * server works the waterfall out again on SAP's latest data before it posts.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_COMPANY_CODE } from "../../utils/companyCode.js";
import { TableTotals } from "../../components/TableTotals.jsx";
import { getAllocationBook, getCompanyCodes } from "../../api/endpoints.js";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Loader } from "../../components/Loader.jsx";
import { Modal } from "../../components/Modal.jsx";
import { Panel } from "../../components/Panel.jsx";
import { Table } from "../../components/Table.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { date, num } from "../../utils/format.js";
import {
  blockReason,
  groupsFor,
  paise,
  runWaterfall,
} from "../../../server/services/allocation-waterfall.mjs";
import { useFresh } from "./CheckerAllocationsTab.jsx";
import { RECEIPT_STATUS, purposeLabel } from "./receiptCodes.js";
import "./collections.css";

const un = (n) =>
  String(n ?? "")
    .trim()
    .replace(/^0+(?=\d)/, "");
const dash = (v) => (v === undefined || v === null || v === "" ? "—" : v);
const today = () => new Date().toISOString().slice(0, 10);
const rupees = (p) => p / 100;
const EMPTY = {
  companyCode: "",
  keyDate: "",
  customer: "",
  sanction: "",
  disbursement: "",
};
/* What remains of a receipt (SAP's ZbAmt once allocation began). */
const leftOf = (r) => r.remaining ?? r.amount;
const allocatable = (r) =>
  r.status === RECEIPT_STATUS.approved &&
  !r.cancelled &&
  !r.writtenOff &&
  paise(leftOf(r)) > 0;

export function ReceiptAllocation() {
  const { act, busy, data, setModal, setNotice } = useWorkspace();
  const { gate, refreshButton } = useFresh("Receipt allocation", "receipts");
  const [f, setF] = useState({ ...EMPTY, keyDate: today() });
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState("pending");
  const [crores, setCrores] = useState(false);
  const [selected, setSelected] = useState(() => new Set());
  const [companies, setCompanies] = useState([]);
  const [book, setBook] = useState({ flows: [], gst: {}, loading: false });
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [detail, setDetail] = useState(null);
  const [history, setHistory] = useState("");
  const [posting, setPosting] = useState({ busy: false, error: "" });
  // A posting at SAP now: a second click before the dialog re-renders sends nothing.
  const sending = useRef(false);

  const money = (v) => (crores ? (Number(v || 0) / 1e7).toFixed(2) : num(v));
  const head = (label) => (crores ? `${label} (Cr)` : `${label} (₹)`);
  const cr = (v) => `${(Number(v || 0) / 1e7).toFixed(2)} Cr`;

  /* Every approved receipt LAS can see, with its customer, as the screens show it. */
  const receipts = useMemo(
    () =>
      (data?.receipts || [])
        .filter(
          (r) =>
            [RECEIPT_STATUS.approved, RECEIPT_STATUS.allocated].includes(
              r.status,
            ) &&
            !r.cancelled &&
            !r.writtenOff,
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
  // The open dues up to the key date, whenever either changes.
  async function loadBook(companyCode = f.companyCode, keyDate = f.keyDate) {
    if (!companyCode || !keyDate)
      return setBook({ flows: [], gst: {}, loading: false });
    setBook((b) => ({ ...b, loading: true, error: "" }));
    try {
      const r = await getAllocationBook(companyCode, keyDate);
      setBook({
        flows: r.flows || [],
        gst: r.gst || {},
        loading: false,
        for: `${companyCode}|${keyDate}`,
      });
    } catch (e) {
      setBook({ flows: [], gst: {}, loading: false, error: e.message });
    }
  }
  useEffect(() => {
    loadBook();
  }, [f.companyCode, f.keyDate]);

  if (gate) return gate;

  const flows = book.flows.map((x) => ({
    ...x,
    amount: paise(x.amount),
    allocated: paise(x.allocated),
  }));
  const bookReady =
    !book.loading &&
    !book.error &&
    book.for === `${f.companyCode}|${f.keyDate}`;
  const inCriteria = (x) =>
    (!f.companyCode || x.companyCode === f.companyCode) &&
    (!f.customer || un(x.custNo) === f.customer) &&
    (!f.sanction || un(x.sanctionNo) === f.sanction) &&
    (!f.disbursement || un(x.disbursementNo) === f.disbursement);
  const why = (r) =>
    bookReady
      ? blockReason(
          waterfallReceipt(r),
          f.keyDate,
          flows,
          sanctionsOf(r.companyCode, r.custNo),
        )
      : "";
  const pending = receipts
    .filter(
      (r) =>
        r.status === RECEIPT_STATUS.approved &&
        paise(r.remaining) > 0 &&
        inCriteria(r),
    )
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

  /* A receipt as the waterfall takes it (paise). */
  function waterfallReceipt(r) {
    return {
      id: r.id,
      srNo: r.srNo,
      companyCode: r.companyCode,
      sanctionNo: r.sanctionNo,
      disbursementNo: r.disbursementNo,
      customer: r.custNo,
      date: r.date,
      remaining: paise(r.remaining),
    };
  }
  /* The preview of the runs the given receipts make, or a reason there is none. */
  function previewFor(chosen, single) {
    if (!f.keyDate) return setNotice("Select a key date.");
    if (!bookReady)
      return setNotice(
        book.error
          ? `The dues could not be loaded: ${book.error}`
          : "The dues are still loading. Try again in a moment.",
      );
    const groups = groupsFor(chosen.map(waterfallReceipt), (cc, customer) =>
      sanctionsOf(cc, customer),
    );
    if (groups.some((g) => g.customer && !g.sanctions.length))
      return setNotice(
        "No sanctions found for this customer under the selected company code.",
      );
    const pool = receipts
      .filter(
        (r) => r.status === RECEIPT_STATUS.approved && paise(r.remaining) > 0,
      )
      .map(waterfallReceipt);
    const runs = runWaterfall({
      groups,
      keyDate: f.keyDate,
      flows,
      receipts: pool,
      gst: book.gst,
    }).filter((r) => r.rows.length);
    if (!runs.length)
      return setNotice(
        single
          ? "No dues to be allocated as of the key date. The receipt still has its remaining amount."
          : "No unpaid dues found on or before the key date for the selected receipts.",
      );
    setPosting({ busy: false, error: "" });
    setPreview({
      keyDate: f.keyDate,
      companyCode: f.companyCode,
      groups,
      runs,
    });
  }
  async function confirm() {
    if (sending.current) return;
    sending.current = true;
    setPosting({ busy: true, error: "" });
    try {
      const groups = preview.runs.map(({ group: g }) =>
        g.sanctionNo
          ? { sanctionNo: g.sanctionNo, disbursementNo: g.disbursementNo || "" }
          : { customer: g.customer },
      );
      const r = await act(
        "allocationPost",
        { companyCode: preview.companyCode, keyDate: preview.keyDate, groups },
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
  const histRows = register.filter((a) => a.receiptId === history);

  return (
    <div className="ra-page">
      <div className="ra-kpis" aria-label="Totals">
        <div>
          <span>Total Receipts</span>
          <b>{kpi.count || "—"}</b>
        </div>
        <div>
          <span>Total Received Amount</span>
          <b>{kpi.count ? cr(kpi.total) : "—"}</b>
        </div>
        <div>
          <span>Unallocated Amount</span>
          <b>{kpi.count ? cr(kpi.unallocated) : "—"}</b>
        </div>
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
          <div className="rc-criteria">
            <label className="field">
              <span>
                Company Code<em> *</em>
              </span>
              <select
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
              </select>
            </label>
            <label className="field">
              <span>
                Key Date<em> *</em>
              </span>
              <input
                type="date"
                aria-label="Key Date"
                value={f.keyDate}
                onChange={set("keyDate")}
                aria-invalid={!f.keyDate}
              />
            </label>
            <label className="field">
              <span>Customer</span>
              <select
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
              </select>
            </label>
            <label className="field">
              <span>Sanction Number</span>
              <select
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
              </select>
            </label>
            <label className="field">
              <span>Disbursement No</span>
              <select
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
              </select>
            </label>
            <div className="rc-criteria-actions">
              <Button
                type="button"
                secondary
                onClick={() => (setF({ ...EMPTY }), setSelected(new Set()))}
              >
                Clear Data
              </Button>
            </div>
          </div>
        )}
        {book.loading && (
          <p className="panel-note rc-criteria-note">
            <Loader label="Loading dues" /> Loading the dues up to the key date
            from SAP…
          </p>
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

      {tab === "pending" ? (
        <Panel
          className="rc-card"
          title="To Be Allocated"
          subtitle="Approved receipts with funds available to settle dues up to the key date, oldest first"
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
          <Table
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
                    r.sanctionNo
                  ) : (
                    <span title="Receipt on customer level">—</span>
                  ),
              },
              {
                key: "disbursementNo",
                label: "Disb No",
                render: (r) => dash(r.disbursementNo),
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
                render: (r) => money(r.amount),
                export: (r) => r.amount,
              },
              {
                key: "allocated",
                label: head("Allocated Amt"),
                numeric: true,
                render: (r) => money(r.allocated),
                export: (r) => r.allocated,
              },
              {
                key: "remaining",
                label: head("Remaining Amt"),
                numeric: true,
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
          subtitle="Dues settled from receipts, with the amount allocated and the latest receipt applied"
        >
          <Table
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
                render: (r) => dash(r.sanctionNo),
              },
              {
                key: "disbursementNo",
                label: "Disb No",
                render: (r) => dash(r.disbursementNo),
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
                    onClick={() => setHistory(r.receiptId)}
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
          />
          {allocatedRows.length === 0 ? (
            <p className="panel-note rc-empty-note">
              No allocations posted yet for these criteria.
            </p>
          ) : (
            <p className="panel-note">
              <b>Filtered:</b> {allocatedRows.length} records &nbsp;|&nbsp;{" "}
              <b>Total Allocated:</b>{" "}
              {money(allocatedRows.reduce((a, r) => a + r.allocated, 0))}
            </p>
          )}
        </Panel>
      )}

      {preview && (
        <ConfirmModal
          preview={preview}
          customers={receipts}
          posting={posting}
          onCancel={cancel}
          onConfirm={confirm}
        />
      )}
      {result && (
        <ResultModal
          run={result}
          customers={receipts}
          onClose={() => setResult(null)}
        />
      )}
      {detail && (
        <Modal
          title="Allocation Detail"
          subtitle={`Receipt ${detail.receiptNo}`}
          onClose={() => setDetail(null)}
        >
          <dl className="ra-detail">
            {[
              ["Company Code", detail.companyCode],
              [
                "Customer",
                `${detail.custNo}${detail.custName ? ` - ${detail.custName}` : ""}`,
              ],
              ["Sanction Number", dash(detail.sanctionNo)],
              ["Disbursement No", dash(detail.disbursementNo)],
              ["Flow Type", detail.flowText],
              ["Pay Date", date(detail.payDate)],
              ["Receipt ID", detail.receiptNo],
              [
                "Allocation Date",
                detail.allocDate ? date(detail.allocDate) : "—",
              ],
              ["Allocated Amount (₹)", num(detail.allocated)],
              ["Due Amount (₹)", num(detail.flowAmount)],
              ["Due Remaining (₹)", num(detail.flowRemaining)],
              ["Entered By", dash(detail.enteredBy)],
              ["Entered On", detail.enteredOn ? date(detail.enteredOn) : "—"],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </Modal>
      )}
      {history && (
        <Modal
          title="Allocation History for Receipt"
          subtitle={`Receipt ${histRows[0]?.receiptNo || history} - ${histRows.length} allocation(s)`}
          onClose={() => setHistory("")}
        >
          <div className="ra-modal-body">
            <table className="ra-t">
              <thead>
                <tr>
                  <th>Sanction No</th>
                  <th>Disb No</th>
                  <th>Flow Type</th>
                  <th>Allocation Date</th>
                  <th className="r">Allocated Amt (₹)</th>
                </tr>
              </thead>
              <tbody>
                {histRows.length ? (
                  histRows.map((a) => (
                    <tr key={a.id}>
                      <td>{dash(a.sanctionNo)}</td>
                      <td>{dash(a.disbursementNo)}</td>
                      <td>{a.flowText}</td>
                      <td>{a.allocDate ? date(a.allocDate) : "—"}</td>
                      <td className="r">{num(a.allocated)}</td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={5}>No allocations found for this receipt.</td>
                  </tr>
                )}
              </tbody>
              <TableTotals
                rows={histRows}
                columns={[null, null, null, null, { key: "allocated" }]}
              />
            </table>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* A customer's name, from the receipts LAS holds. */
const nameOf = (customers, custNo) =>
  customers.find((r) => r.custNo === un(custNo))?.custName || "";

function Cards({ items }) {
  return (
    <div className="ra-cards">
      {items.map(([label, value, sub, tone]) => (
        <div key={label} className={"ra-card" + (tone ? " " + tone : "")}>
          <span>{label}</span>
          <b>{value}</b>
          <small>{sub}</small>
        </div>
      ))}
    </div>
  );
}

/* Confirm Receipt Allocation: the runs' dues, by customer (the prototype's renderSimTable). */
function ConfirmModal({ preview, customers, posting, onCancel, onConfirm }) {
  const rows = preview.runs.flatMap((run) =>
    run.rows.map((r) => ({ ...r, run: run.key })),
  );
  const received = preview.runs.reduce((a, r) => a + r.received, 0);
  const allocated = preview.runs.reduce((a, r) => a + r.allocated, 0);
  const balance = rows.reduce((a, r) => a + r.balance, 0);
  const byCustomer = new Map();
  for (const run of preview.runs) {
    const c = un(run.rows[0]?.customer || run.group.customer);
    if (!byCustomer.has(c)) byCustomer.set(c, { runs: [], rows: [] });
    byCustomer.get(c).runs.push(run);
    byCustomer.get(c).rows.push(...run.rows);
  }
  const sanctions = new Set(rows.map((r) => un(r.sanctionNo)));
  const multi = byCustomer.size > 1;
  return (
    <Modal
      title="Confirm Receipt Allocation"
      subtitle={`Key Date ${date(preview.keyDate)}`}
      onClose={onCancel}
      wide="full"
    >
      <div className="ra-modal-body">
        <Cards
          items={[
            [
              "Received Amount",
              num(rupees(received)),
              `${byCustomer.size} customer${byCustomer.size === 1 ? "" : "s"}${sanctions.size > 1 ? ` · ${sanctions.size} sanctions` : ""}`,
            ],
            [
              "Allocation Amount",
              num(rupees(allocated)),
              `to ${rows.length} due${rows.length === 1 ? "" : "s"}`,
              "blue",
            ],
            [
              "Unallocated Amount",
              num(rupees(Math.max(0, received - allocated))),
              "Remaining Amount",
              "green",
            ],
            [
              "Balance Amount",
              num(rupees(balance)),
              "outstanding after allocation",
            ],
          ]}
        />
        {[...byCustomer.entries()].map(([c, g]) => {
          const gReceived = g.runs.reduce((a, r) => a + r.received, 0),
            gAllocated = g.runs.reduce((a, r) => a + r.allocated, 0);
          return (
            <section key={c} className="ra-group" aria-label={`Customer ${c}`}>
              <header>
                <b>
                  <span>{c}</span> {nameOf(customers, c) || "—"}
                </b>
                {multi && (
                  <span className="ra-group-meta">
                    Received <b>{num(rupees(gReceived))}</b> · Allocation{" "}
                    <b>{num(rupees(gAllocated))}</b> · Unallocated{" "}
                    <b>{num(rupees(Math.max(0, gReceived - gAllocated)))}</b>
                  </span>
                )}
              </header>
              <table className="ra-t">
                <thead>
                  <tr>
                    <th>Sanction No</th>
                    <th>Disb No</th>
                    <th>Due Date</th>
                    <th>Flow</th>
                    <th className="r">Due Amount</th>
                    <th className="r">Previously allocated</th>
                    <th className="r">Allocation</th>
                    <th className="r">Balance Amount</th>
                    <th className="r">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {g.rows.map((r) => (
                    <tr key={r.run + r.flowId}>
                      <td>{dash(un(r.sanctionNo))}</td>
                      <td>{dash(un(r.disbursementNo))}</td>
                      <td>{date(r.dueDate)}</td>
                      <td>{r.flowName || r.flowType}</td>
                      <td className="r">{num(rupees(r.dueAmount))}</td>
                      <td className="r">
                        {num(rupees(r.priorAllocated || 0))}
                      </td>
                      <td className="r ra-alloc">
                        {num(rupees(r.allocation))}
                      </td>
                      <td className="r">{num(rupees(r.balance))}</td>
                      <td className="r">
                        <span
                          className={
                            "ra-pill " + (r.balance <= 0 ? "full" : "part")
                          }
                        >
                          {r.balance <= 0 ? "Full" : "Partial"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <TableTotals
                  rows={g.rows}
                  columns={[
                    null,
                    null,
                    null,
                    null,
                    { key: "dueAmount", export: (r) => rupees(r.dueAmount) },
                    {
                      key: "priorAllocated",
                      export: (r) => rupees(r.priorAllocated || 0),
                    },
                    { key: "allocation", export: (r) => rupees(r.allocation) },
                    { key: "balance", export: (r) => rupees(r.balance) },
                    null,
                  ]}
                />
              </table>
            </section>
          );
        })}
        {posting.error && (
          <p className="rc-err" role="alert">
            {posting.error}
          </p>
        )}
      </div>
      <footer className="modal-foot ra-foot">
        <small>
          SAP's latest balances are checked again when you confirm; each due is
          posted on its own.
        </small>
        <div>
          <Button
            type="button"
            secondary
            onClick={onCancel}
            disabled={posting.busy}
          >
            Cancel
          </Button>
          <Button type="button" onClick={onConfirm} loading={posting.busy}>
            {posting.busy ? "Posting allocation…" : "Confirm Allocation"}
          </Button>
        </div>
      </footer>
    </Modal>
  );
}

/* Allocation Posted: one row per run that posted, a note per run that did not (the
   prototype's renderBulkSuccessModal). */
function ResultModal({ run, customers, onClose }) {
  const ok = run.results.filter((r) => r.status === "S"),
    bad = run.results.filter((r) => r.status !== "S");
  const allocated = ok.reduce((a, r) => a + r.allocated, 0),
    unallocated = ok.reduce((a, r) => a + r.unallocated, 0),
    balance = ok.reduce((a, r) => a + r.balance, 0),
    dues = ok.reduce((a, r) => a + r.posted, 0);
  return (
    <Modal
      title="Allocation Posted"
      subtitle={`${ok.length} of ${run.results.length} run${run.results.length === 1 ? "" : "s"} posted · Key Date ${date(run.keyDate)}`}
      onClose={onClose}
      wide="full"
    >
      <div className="ra-modal-body">
        <Cards
          items={[
            [
              "Allocation Amount",
              num(allocated),
              `posted to ${dues} due${dues === 1 ? "" : "s"}`,
              "blue",
            ],
            [
              "Unallocated Amount",
              num(unallocated),
              "Remaining Amount",
              "green",
            ],
            ["Balance Amount", num(balance), "outstanding after allocation"],
            ["Posted", `${ok.length} of ${run.results.length}`, "runs"],
          ]}
        />
        {ok.length > 0 && (
          <table className="ra-t">
            <thead>
              <tr>
                <th>Customer</th>
                <th>Sanction No</th>
                <th>Disb No</th>
                <th>Allocation ID</th>
                <th className="r">Allocation Amount</th>
                <th className="r">Unallocated Amount</th>
                <th>Dues Settled</th>
                <th>Not posted</th>
              </tr>
            </thead>
            <tbody>
              {ok.map((r) => (
                <tr key={r.key}>
                  <td>
                    <b>{un(r.customer) || "—"}</b>{" "}
                    <span className="ra-muted">
                      {nameOf(customers, r.customer)}
                    </span>
                  </td>
                  <td>{dash(r.sanctionNo)}</td>
                  <td>{dash(r.disbursementNo)}</td>
                  <td title="SAP has no allocation number range yet">—</td>
                  <td className="r ra-alloc">{num(r.allocated)}</td>
                  <td className="r">{num(r.unallocated)}</td>
                  <td>
                    {r.posted} due{r.posted === 1 ? "" : "s"}
                    {r.full > 0 && (
                      <span className="ra-chip">{r.full} Full</span>
                    )}
                    {r.posted - r.full > 0 && (
                      <span className="ra-chip">
                        {r.posted - r.full} Partial
                      </span>
                    )}
                  </td>
                  <td>{r.message || "—"}</td>
                </tr>
              ))}
            </tbody>
            <TableTotals
              rows={ok}
              columns={[
                null,
                null,
                null,
                null,
                { key: "allocated" },
                { key: "unallocated" },
                null,
                null,
              ]}
            />
          </table>
        )}
        {bad.map((r) => (
          <div key={r.key} className="ra-notposted" role="alert">
            <span>
              {r.sanctionNo
                ? `Sanction ${r.sanctionNo}`
                : `Customer ${un(r.customer)}`}{" "}
              — not posted
            </span>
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
