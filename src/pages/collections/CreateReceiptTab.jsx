/*
 * Maker, tab 1: Create Receipt, laid out as the business's Receipt Creation reference
 * (human, 2026-10-12): a "Create Receipts" grid — the company code once, above, then one
 * editable row per receipt (marked by its tick box: + Add Row, Delete Marked) — and,
 * below it, "Existing Receipts" with its purpose and status filters, a search and the
 * amounts in actual rupees or crores.
 *
 * Every row is submitted for the checker together (receiptSubmit): each becomes its own
 * receipt record and the server stores all of them or none, saying what is wrong with
 * each row. Company Code, Customer, Sanction and Disbursement come from the lists the
 * application already reads (receiptOptions.js: the eligibility rules and the
 * dependencies between them); UTR Type and Purpose of Collection are the business's
 * fixed lists, so submitting sends their technical codes.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { TableTotals } from "../../components/TableTotals.jsx";
import { createPortal } from "react-dom";
import { ChevronRight, Plus, Send, Table2, Trash2, X } from "lucide-react";
import {
  getBusinessPartners,
  getCompanyCodes,
  getDrawdowns,
  getSanctions,
  getTreasuryFlows,
  runCommand,
} from "../../api/endpoints.js";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Combo } from "../../components/Combo.jsx";
import { Loader } from "../../components/Loader.jsx";
import { Panel } from "../../components/Panel.jsx";
import { Table } from "../../components/Table.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { ReceiptAmountLink, allocatedOf } from "./ReceiptAmountLink.jsx";
import { FlowTable, amountText, shownFlow, signed } from "./FlowTable.jsx";
import { date, num } from "../../utils/format.js";
import {
  PURPOSE_OPTIONS,
  RETIRED_PURPOSES,
  RECEIPT_STATUS,
  UTR_TYPES,
  purposeLabel,
  statusLabel,
  utrTypeLabel,
} from "./receiptCodes.js";
import {
  companyOptions,
  customerDisbursementOptions,
  customerOptions,
  disbursementOptions,
  eligibleDisbursements,
  eligibleSanctions,
  reconcile,
  sameNumber,
  sanctionOptions,
} from "./receiptOptions.js";
import { needsInvoice, noInvoicedDueMessage, openInvoicedDue } from "../../utils/invoicedDues.js";
import { defaultCompanyCode } from "../../utils/companyCode.js";
import { takeHandoff } from "../../utils/handoff.js";
import { alphaOut } from "../../utils/sapNumber.js";
import { indian, parseAmount } from "../../utils/amount.js";
import { UTR_RULES, normalizeUtr, utrProblem } from "../../../server/services/utr-rules.mjs";
import "./collections.css";

/* The Receipt Amount as typed: plain digits are grouped the Indian way as they are typed
   ("1000000" shows as "10,00,000"); an amount with a unit ("2k", "1.5L", "1 crore") is left as
   typed and becomes its figure on leaving the field (human, 2026-11-09: "2k" was refused), as
   the app's other amount inputs read it (utils/amount.js parseAmount). `amountOf` turns the row's
   text into the plain number sent. */
const groupAmount = (text) => {
  const clean = String(text ?? "").replace(/[^\d.]/g, "");
  const dot = clean.indexOf(".");
  const whole = (dot < 0 ? clean : clean.slice(0, dot)).replace(/^0+(?=\d)/, "");
  const paise = dot < 0 ? null : clean.slice(dot + 1).replace(/\./g, "").slice(0, 2);
  const grouped = whole ? indian(Number(whole)) : dot < 0 ? "" : "0";
  return paise == null ? grouped : `${grouped}.${paise}`;
};
const amountOf = (text) => parseAmount(text).value ?? NaN;
/* Why the typed amount cannot be read, or "" (none typed is "Required", elsewhere). */
const amountProblem = (text) => (String(text ?? "").trim() ? parseAmount(text).error || "" : "");
const hasUnit = (text) => /[a-z]/i.test(String(text ?? ""));
/* Regroups the field and keeps the caret after the same digit it followed; a unit being typed
   is left alone. */
function onAmountInput(e, setAmount) {
  const el = e.target;
  if (hasUnit(el.value)) return setAmount(el.value);
  const before = el.value.slice(0, el.selectionStart ?? el.value.length).replace(/[^\d.]/g, "").length;
  const next = groupAmount(el.value);
  setAmount(next);
  requestAnimationFrame(() => {
    if (document.activeElement !== el) return;
    let pos = 0;
    for (let seen = 0; pos < next.length && seen < before; pos++)
      if (/[\d.]/.test(next[pos])) seen++;
    el.setSelectionRange(pos, pos);
  });
}

/* A new row. UTR Type starts at RTGS, as in the reference screen; it can be changed. */
let nextKey = 0;
const newRow = () => ({
  key: ++nextKey,
  customer: "",
  sanctionNo: "",
  disbursement: "",
  purpose: "",
  utrType: "R",
  utrNo: "",
  date: "",
  amount: "",
});

/* The grid's columns, in the reference's order; all but Disbursement No. are required
   (human, 2026-10-12; Sanction since 2026-11-11, as receipts are taken against its invoiced
   dues). */
const COLUMNS = [
  "Customer",
  "Sanction",
  "Disbursement No.",
  "Purpose of Collection",
  "UTR Type",
  "UTR No.",
  "Receipt Date",
  "Receipt Amount (₹)",
];
const COLUMN_CLASS = [
  "rc-c-customer",
  "rc-c-sanction",
  "rc-c-disb",
  "rc-c-purpose",
  "rc-c-utrtype",
  "rc-c-utr",
  "rc-c-date",
  "rc-c-amount",
];
const OPTIONAL = ["Disbursement No."];

export function CreateReceiptTab() {
  const { data, reload, setModal, setNotice, user } = useWorkspace();
  // { loading } → { companies, partners, sanctions, disbursements } or { error }.
  const [lookups, setLookups] = useState({ loading: true });
  const [companyCode, setCompanyCode] = useState(""),
    [rows, setRows] = useState(() => [newRow()]),
    [marked, setMarked] = useState([]),
    [editing, setEditing] = useState(null),
    // The cashflow the button beside Submit opens: what the chosen row picks out.
    [cashflow, setCashflow] = useState(null),
    // { company: message, [row key]: { field: message } }
    [errors, setErrors] = useState({}),
    [busy, setBusy] = useState(false),
    [problems, setProblems] = useState([]);
  // Set at once on submit: a double click lands two submits before `busy` renders.
  const sending = useRef(false);
  /* A facility handed over by the Limit Monitoring Report's Do Prepayment when no receipt can fund
     a prepayment yet (human, 2026-11-04): the first row opens with its company code, customer,
     sanction and the suggested amount. UTR, date and purpose are the maker's (the bank's). */
  const [prefill] = useState(() => takeHandoff("receipt") || null);
  const prefilled = useRef(false);

  function load() {
    setLookups({ loading: true });
    // Invoices posted since are read again.
    setDealDues({});
    Promise.all([
      getCompanyCodes(),
      getBusinessPartners(),
      getSanctions(data),
      getDrawdowns(),
    ]).then(
      ([companies, partners, sanctions, drawdowns]) =>
        setLookups({
          companies: companies.records,
          partners: partners.records,
          sanctions: eligibleSanctions(sanctions.records),
          disbursements: eligibleDisbursements(drawdowns.records),
        }),
      (e) => setLookups({ error: e.message }),
    );
  }
  useEffect(load, []);

  const pools = useMemo(
    () => ({
      partners: lookups.partners || [],
      sanctions: lookups.sanctions || [],
      disbursements: lookups.disbursements || [],
    }),
    [lookups],
  );
  const companies = useMemo(
    () => companyOptions(lookups.companies),
    [lookups.companies],
  );
  // A new batch opens on 9990 when SAP lists it; a receipt being corrected keeps its own.
  useEffect(() => {
    if (!companyCode && !editing && lookups.companies?.length)
      pickCompany(defaultCompanyCode(lookups.companies));
  }, [lookups.companies]);
  useEffect(() => {
    if (!prefill || prefilled.current || !lookups.sanctions) return;
    prefilled.current = true;
    const same = (a, b) => !!a && !!b && alphaOut(String(a)) === alphaOut(String(b));
    const s = lookups.sanctions.find((x) => x.companyCode === prefill.companyCode && same(x.value, prefill.sanctionNo));
    if (!s) return;
    setCompanyCode(s.companyCode);
    setRows([
      {
        ...newRow(),
        customer: s.customer,
        sanctionNo: s.value,
        // A shortfall payment is a partial prepayment, not an invoiced due (utils/invoicedDues.js).
        purpose: "09",
        amount: prefill.amount > 0 ? groupAmount(prefill.amount.toFixed(2)) : "",
      },
    ]);
  }, [lookups.sanctions]);
  const customers = useMemo(
    () => customerOptions(pools.partners, pools.sanctions, companyCode),
    [pools, companyCode],
  );

  /* Receipts against invoiced dues (utils/invoicedDues.js, human, 2026-11-11): a row whose
     purpose needs an invoice must find, on its disbursement's TRM deal or on any of its
     sanction's, a due SAP has invoiced and receipts have not fully paid. Each deal's flows are
     read once (GET /api/sap/treasury-flows, with what is paid of each) and kept by
     "companyCode|deal" as { loading } | { open } | { error }. The server checks again on submit. */
  const [dealDues, setDealDues] = useState({});
  const dealsOf = (r) => {
    if (!r.sanctionNo) return [];
    const list = disbursementOptions(pools.disbursements, companyCode, r.sanctionNo);
    const chosen = r.disbursement ? list.filter((d) => d.value === r.disbursement) : list;
    return [...new Set(chosen.map((d) => d.transactionNo).filter(Boolean))];
  };
  useEffect(() => {
    if (!companyCode) return;
    const wanted = [...new Set(rows.flatMap(dealsOf))].filter((deal) => !dealDues[`${companyCode}|${deal}`]);
    if (!wanted.length) return;
    setDealDues((m) => ({ ...m, ...Object.fromEntries(wanted.map((d) => [`${companyCode}|${d}`, { loading: true }])) }));
    wanted.forEach((deal) =>
      getTreasuryFlows({ companyCode, deal }).then(
        ({ flows }) =>
          setDealDues((m) => ({ ...m, [`${companyCode}|${deal}`]: { open: (Array.isArray(flows) ? flows : []).some(openInvoicedDue) } })),
        (e) => setDealDues((m) => ({ ...m, [`${companyCode}|${deal}`]: { error: e.message } })),
      ),
    );
  }, [rows, companyCode, pools.disbursements]);
  /* A row's invoice check: null when it does not apply (no sanction yet, or a purpose that
     needs no invoice), else "open", "checking", "error" (SAP unreadable: the server decides)
     or "none". */
  const invoiceState = (r) => {
    if (!r.sanctionNo || !needsInvoice(r.purpose)) return null;
    const states = dealsOf(r).map((d) => dealDues[`${companyCode}|${d}`] || { loading: true });
    if (states.some((x) => x.open)) return "open";
    if (states.some((x) => x.loading)) return "checking";
    if (states.some((x) => x.error)) return "error";
    return "none";
  };
  const disbursementLabel = (r) =>
    r.disbursement ? pools.disbursements.find((d) => d.value === r.disbursement)?.label.split(" · ")[0] || r.disbursement : "";
  /* No invoiced due (human, 2026-11-12: "show it in popup and if this error is hit the submit for
     approval button is disabled"): said once in a pop-up for each row's sanction, disbursement
     and purpose, and Submit for Approval stays disabled until the row is changed or SAP invoices
     the due. A row still being checked keeps it disabled too. */
  const invoiceBlocked = rows.some((r) => r.purpose && ["none", "checking"].includes(invoiceState(r)));
  const told = useRef(new Set());
  useEffect(() => {
    const fresh = rows
      .map((r, i) => ({ r, i, key: [r.key, r.sanctionNo, r.disbursement, r.purpose].join("|") }))
      .filter(({ r, key }) => r.purpose && invoiceState(r) === "none" && !told.current.has(key));
    if (!fresh.length) return;
    fresh.forEach(({ key }) => told.current.add(key));
    setModal({
      type: "result",
      tone: "error",
      title: "No invoiced due outstanding",
      lines: fresh.map(({ r, i }) => `${rows.length > 1 ? `Row ${i + 1}: ` : ""}${noInvoicedDueMessage(r.sanctionNo, disbursementLabel(r))}`),
    });
  }, [rows, dealDues]);

  /* A parent's change clears every child choice it makes invalid, row by row. */
  const fit = (row, code = companyCode) => {
    const { companyCode: _, ...rest } = reconcile(
      { ...row, companyCode: code },
      pools,
    );
    return rest;
  };
  function pickCompany(code) {
    setCompanyCode(code);
    setRows((list) => list.map((r) => fit(r, code)));
    setErrors((e) => ({ ...e, company: undefined }));
  }
  const set = (key, field) => (v) => {
    setRows((list) =>
      list.map((r) => (r.key === key ? fit({ ...r, [field]: v }) : r)),
    );
    // The purpose and disbursement decide the invoice check shown under the sanction too, and
    // the UTR Type the UTR No.'s format.
    const cleared = ["purpose", "disbursement"].includes(field)
      ? [field, "sanctionNo"]
      : field === "utrType"
        ? [field, "utrNo"]
        : [field];
    setErrors((e) =>
      cleared.some((f) => e[key]?.[f])
        ? { ...e, [key]: { ...e[key], ...Object.fromEntries(cleared.map((f) => [f, undefined])) } }
        : e,
    );
  };
  const typed = (key, field) => (e) => set(key, field)(e.target.value);

  /* The UTR No. checked as it is typed (human, 2026-11-12: "real-time UTR number validation
     directly within the input field"), by its UTR Type's format (utr-rules.mjs, the server's
     own rules), against the other rows and against the receipts LAS already holds (one UTR,
     one receipt; a rejected receipt's UTR may be used again, as the server allows). Spaces
     before or after are ignored, and dropped on leaving the field. An untouched empty field
     says nothing until Submit. Returns null, { bad } or { ok }. */
  const recordedUtrs = useMemo(
    () =>
      new Set(
        (data.receipts || [])
          .filter((x) => x.status !== RECEIPT_STATUS.rejected && x.id !== editing?.id)
          .map((x) => normalizeUtr(x.utrNo || x.reference))
          .filter(Boolean),
      ),
    [data.receipts, editing],
  );
  const utrCheck = (r, { submitting = false } = {}) => {
    const utr = normalizeUtr(r.utrNo);
    if (!utr) return submitting || r.utrTouched ? { bad: "Required" } : null;
    const format = r.utrType ? utrProblem(r.utrType, utr) : "";
    // Short in the cell (its column is narrow), the server's full wording on hover; a length or
    // shape problem also says how many characters there are so far.
    if (format)
      return /[^A-Z0-9]/.test(utr)
        ? { bad: "Letters and digits only", full: format }
        : { bad: `${UTR_SHORT[r.utrType] || UTR_SHORT.other} (${utr.length} entered)`, full: format };
    const first = rows.findIndex((x) => normalizeUtr(x.utrNo) === utr);
    if (rows[first] !== r) return { bad: `Same as row ${first + 1}` };
    if (recordedUtrs.has(utr)) return { bad: `UTR No. ${utr} has already been recorded.` };
    const type = UTR_TYPES.find((t) => t.value === r.utrType)?.label;
    return { ok: type ? `Valid ${type} UTR` : "Valid UTR" };
  };
  const typedUtr = (key) => (e) => {
    const v = e.target.value;
    setRows((list) => list.map((r) => (r.key === key ? { ...r, utrNo: v, utrTouched: true } : r)));
    setErrors((x) => (x[key]?.utrNo ? { ...x, [key]: { ...x[key], utrNo: undefined } } : x));
  };
  const tidyUtr = (key) => (e) => {
    const clean = normalizeUtr(e.target.value);
    if (clean !== e.target.value) setRows((list) => list.map((r) => (r.key === key ? { ...r, utrNo: clean } : r)));
  };

  const toggle = (key) =>
    setMarked((m) =>
      m.includes(key) ? m.filter((k) => k !== key) : [...m, key],
    );
  const allMarked =
    rows.length > 0 && rows.every((r) => marked.includes(r.key));
  const markAll = () => setMarked(allMarked ? [] : rows.map((r) => r.key));
  const addRow = () => setRows((list) => [...list, newRow()]);
  /* The row the cashflow button reads: the one ticked, else the last with a customer. Its
     deepest pick sets the level: a disbursement, a sanction, or the whole customer. */
  const flowRow =
    (marked.length === 1 && rows.find((r) => r.key === marked[0] && r.customer)) ||
    [...rows].reverse().find((r) => r.customer);
  const openCashflow = () =>
    flowRow &&
    setCashflow({
      companyCode,
      customer: flowRow.customer,
      sanctionNo: flowRow.sanctionNo || "",
      disbursement: flowRow.disbursement || "",
    });
  function deleteMarked() {
    setRows((list) => list.filter((r) => !marked.includes(r.key)));
    setMarked([]);
  }
  function editReturned(receipt) {
    setEditing(receipt);
    setCompanyCode(receipt.companyCode);
    setRows([
      {
        key: ++nextKey,
        customer: receipt.customerCode,
        sanctionNo: receipt.sanctionNo,
        disbursement: receipt.disbursementId || "",
        // A purpose no longer offered (receiptCodes.js RETIRED_PURPOSES) is picked again.
        purpose: RETIRED_PURPOSES.includes(receipt.purpose) ? "" : receipt.purpose,
        utrType: receipt.utrType,
        utrNo: receipt.utrNo,
        date: receipt.date,
        amount: groupAmount(String(receipt.amount)),
      },
    ]);
    setMarked([]);
    setErrors({});
    setProblems([]);
  }
  function cancelEdit() {
    setEditing(null);
    setRows([newRow()]);
    setErrors({});
    setProblems([]);
  }

  function validate() {
    const e = {};
    if (!companyCode) e.company = "Select Company code";
    for (const r of rows) {
      const f = {};
      if (!r.customer) f.customer = "Select Customer";
      // A returned receipt keeps its own sanction; one raised before it was required has none.
      if (!r.sanctionNo && !editing) f.sanctionNo = "Select Sanction";
      else if (r.purpose && invoiceState(r) === "checking") f.sanctionNo = "Still checking invoiced dues";
      if (!r.purpose) f.purpose = "Select Purpose";
      if (!r.utrType) f.utrType = "Select UTR Type";
      // Its format by the UTR Type (human, 2026-11-11), as the server checks it: the live check.
      const utr = utrCheck(r, { submitting: true });
      if (utr?.bad) f.utrNo = utr.bad;
      // Any date, past or future (human, 2026-10-13).
      if (!r.date) f.date = "Required";
      const amount = amountOf(r.amount);
      if (amountProblem(r.amount)) f.amount = amountProblem(r.amount);
      else if (r.amount === "" || !Number.isFinite(amount)) f.amount = "Required";
      else if (!(amount > 0)) f.amount = "Must be above 0";
      if (Object.keys(f).length) e[r.key] = f;
    }
    return e;
  }

  async function submit() {
    if (sending.current || !rows.length) return;
    const e = validate();
    setErrors(e);
    // The invoice check's full reason, which the Sanction cell has no room for.
    setProblems(
      rows
        .map((r, i) =>
          r.purpose && invoiceState(r) === "none" ? `Row ${i + 1}: ${noInvoicedDueMessage(r.sanctionNo, disbursementLabel(r))}` : "",
        )
        .filter(Boolean),
    );
    if (Object.keys(e).length) return;
    sending.current = true;
    setBusy(true);
    try {
      const r = editing
        ? await runCommand("receiptResubmit", {
            id: editing.id,
            purpose: rows[0].purpose,
            utrType: rows[0].utrType,
            utrNo: normalizeUtr(rows[0].utrNo),
            amount: amountOf(rows[0].amount),
          })
        : await runCommand("receiptSubmit", {
            receipts: rows.map((x) => ({
              companyCode,
              customer: x.customer,
              sanctionNo: x.sanctionNo,
              disbursement: x.disbursement,
              purpose: x.purpose,
              utrType: x.utrType,
              utrNo: normalizeUtr(x.utrNo),
              date: x.date,
              amount: amountOf(x.amount),
            })),
          });
      // SAP's receipt numbers (ZFS_LAS_WEB_T007 SrNo, number range ZFS_LAS03).
      const ids = editing
        ? [editing.srNo || editing.id]
        : r.receiptNos || String(r.id).split(", ");
      setRows([newRow()]);
      setMarked([]);
      setEditing(null);
      setNotice(
        `${editing ? "Receipt" : `${ids.length} receipt${ids.length === 1 ? "" : "s"}`} ${editing ? "resubmitted" : "submitted"} for approval: Receipt No. ${ids.join(", ")}.`,
      );
      await reload();
    } catch (err) {
      // Nothing was stored: the server accepts a submission whole or not at all.
      setProblems(String(err.message).split("\n"));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const err = (key, field) =>
    errors[key]?.[field] && (
      <small className="rc-err" role="alert" title={errors[key][field]}>
        {errors[key][field]}
      </small>
    );
  /* What the row's invoice check says under its Sanction while no error is shown there. */
  const invoiceNote = (r) => {
    const state = invoiceState(r);
    if (state === "checking")
      return (
        <small className="rc-invoice-note" title="Checking invoiced dues…">
          Checking invoiced dues…
        </small>
      );
    if (state === "error")
      return (
        <small className="rc-invoice-note" title="SAP will check the invoiced dues when you submit.">
          Could not check invoiced dues
        </small>
      );
    // No invoiced due: said in a pop-up (above), with Submit for Approval disabled.
    return null;
  };
  // A dependent list's placeholder: its parent first, then its own prompt, or nothing to offer.
  const hint = (parent, parentName, list, self) =>
    !parent
      ? `Select ${parentName} first`
      : list.length
        ? `Select ${self}`
        : "None eligible";
  const total = rows.reduce(
    (t, r) => t + (amountOf(r.amount) > 0 ? amountOf(r.amount) : 0),
    0,
  );

  return (
    <>
      {prefill && (
        <p className="notice info rc-handoff" role="status">
          Opened from the Limit Monitoring Report for Facility {prefill.sanctionNo}
          {prefill.customerName ? ` (${prefill.customerName})` : ""}: no approved receipt with a balance can fund
          a prepayment yet. Record the customer's payment here (the amount suggested is the facility's
          shortfall: sanctioned amount − updated max loan amount); once the checker approves it, make the
          prepayment on Prepayment.
        </p>
      )}
      <Panel
        className="rc-card"
        title={
          <>
            {editing
              ? `Correct Receipt ${editing.srNo || editing.id}`
              : "Create Receipts"}
            <span className="rc-pill">
              {rows.length} row{rows.length === 1 ? "" : "s"} • {marked.length}{" "}
              marked
            </span>
          </>
        }
      >
        {lookups.loading ? (
          <small className="rc-busy">
            <Loader label="Loading lists" /> Loading company codes, customers,
            sanctions and disbursements…
          </small>
        ) : lookups.error ? (
          <p className="rc-err rc-load-error" role="alert">
            {lookups.error}{" "}
            <button type="button" className="text-button" onClick={load}>
              Retry
            </button>
          </p>
        ) : (
          <div className="rc-entry">
            <div className="rc-entry-top">
              <label className="field rc-company">
                <span>
                  Company code<em> *</em>
                </span>
                <Combo
                  label="Company code"
                  options={companies}
                  value={companyCode}
                  onChange={pickCompany}
                  disabled={!!editing}
                  invalid={!!errors.company}
                />
                <Msg>
                  {errors.company && (
                    <small className="rc-err" role="alert" title={errors.company}>
                      {errors.company}
                    </small>
                  )}
                </Msg>
              </label>
              <div className="rc-entry-actions">
                <Button
                  type="button"
                  secondary
                  onClick={addRow}
                  disabled={busy || !!editing}
                >
                  <Plus size={16} />
                  Add Row
                </Button>
                <Button
                  type="button"
                  secondary
                  danger
                  onClick={deleteMarked}
                  disabled={busy || !!editing || !marked.length}
                >
                  <Trash2 size={15} />
                  Delete Marked
                </Button>
              </div>
            </div>

            <div className="rc-grid-wrap">
              <table className="rc-rows">
                <thead>
                  <tr>
                    <th className="rc-tick">
                      <input
                        type="checkbox"
                        aria-label="Mark all rows"
                        checked={allMarked}
                        onChange={markAll}
                        disabled={!rows.length}
                      />
                    </th>
                    {COLUMNS.map((c, i) => (
                      <th
                        key={c}
                        className={
                          COLUMN_CLASS[i] +
                          (c.includes("(₹)") ? " numeric" : "")
                        }
                      >
                        {c}
                        {!OPTIONAL.includes(c) && <em> *</em>}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const n = i + 1;
                    const sanctions = sanctionOptions(
                      pools.sanctions,
                      companyCode,
                      r.customer,
                    );
                    const disbursements = disbursementOptions(
                      pools.disbursements,
                      companyCode,
                      r.sanctionNo,
                    );
                    return (
                      <React.Fragment key={r.key}>
                        <tr
                          className={
                            marked.includes(r.key) ? "marked" : undefined
                          }
                        >
                        <td className="rc-tick">
                          {/* As tall as a field, with the same space under it, so the tick stays
                              level with the fields when a message opens in the row. */}
                          <div className="rc-tick-box">
                            <input
                              type="checkbox"
                              aria-label={`Mark row ${n}`}
                              checked={marked.includes(r.key)}
                              onChange={() => toggle(r.key)}
                              disabled={!!editing}
                            />
                          </div>
                          <Msg />
                        </td>
                        <td className="rc-c-customer">
                          <Combo
                            label={`Customer, row ${n}`}
                            options={customers}
                            value={r.customer}
                            onChange={set(r.key, "customer")}
                            disabled={!!editing || !customers.length}
                            invalid={!!errors[r.key]?.customer}
                            placeholder={hint(
                              companyCode,
                              "Company code",
                              customers,
                              "Customer",
                            )}
                          />
                          <Msg>{err(r.key, "customer")}</Msg>
                        </td>
                        <td className="rc-c-sanction">
                          <Combo
                            label={`Sanction, row ${n}`}
                            options={sanctions}
                            value={r.sanctionNo}
                            onChange={set(r.key, "sanctionNo")}
                            disabled={!!editing || !sanctions.length}
                            invalid={!!errors[r.key]?.sanctionNo}
                            placeholder={hint(
                              r.customer,
                              "Customer",
                              sanctions,
                              "Sanction",
                            )}
                          />
                          <Msg>{err(r.key, "sanctionNo") || invoiceNote(r)}</Msg>
                        </td>
                        <td className="rc-c-disb">
                          <Combo
                            label={`Disbursement No., row ${n}`}
                            options={disbursements}
                            value={r.disbursement}
                            onChange={set(r.key, "disbursement")}
                            disabled={!!editing || !disbursements.length}
                            invalid={!!errors[r.key]?.disbursement}
                            placeholder={hint(
                              r.sanctionNo,
                              "Sanction",
                              disbursements,
                              "Disbursement",
                            )}
                          />
                          <Msg>{err(r.key, "disbursement")}</Msg>
                        </td>
                        <td className="rc-c-purpose">
                          <Combo
                            label={`Purpose of Collection, row ${n}`}
                            options={PURPOSE_OPTIONS}
                            value={r.purpose}
                            onChange={set(r.key, "purpose")}
                            invalid={!!errors[r.key]?.purpose}
                            placeholder="Select Purpose"
                          />
                          <Msg>{err(r.key, "purpose")}</Msg>
                        </td>
                        <td className="rc-c-utrtype">
                          <Combo
                            label={`UTR Type, row ${n}`}
                            options={UTR_TYPES}
                            value={r.utrType}
                            onChange={set(r.key, "utrType")}
                            invalid={!!errors[r.key]?.utrType}
                          />
                          <Msg>{err(r.key, "utrType")}</Msg>
                        </td>
                        <td className="rc-c-utr">
                          <input
                            aria-label={`UTR No., row ${n}`}
                            placeholder="Reference no."
                            // The format its UTR Type takes (utr-rules.mjs); typed in capitals.
                            // No maxLength: a pasted UTR with spaces around it would be cut
                            // short silently; the check says when it is too long.
                            data-tip={UTR_RULES[r.utrType]?.rule || "6 to 22 letters or digits"}
                            style={{ textTransform: "uppercase" }}
                            value={r.utrNo}
                            onChange={typedUtr(r.key)}
                            onBlur={tidyUtr(r.key)}
                            autoComplete="off"
                            aria-invalid={!!errors[r.key]?.utrNo || !!utrCheck(r)?.bad}
                            aria-describedby={`utr-check-${r.key}`}
                          />
                          <Msg>
                            {err(r.key, "utrNo") || (
                              <UtrNote id={`utr-check-${r.key}`} check={utrCheck(r)} />
                            )}
                          </Msg>
                        </td>
                        <td className="rc-c-date">
                          <input
                            aria-label={`Receipt Date, row ${n}`}
                            type="date"
                            value={r.date}
                            onChange={typed(r.key, "date")}
                            disabled={!!editing}
                            aria-invalid={!!errors[r.key]?.date}
                          />
                          <Msg>{err(r.key, "date")}</Msg>
                        </td>
                        <td className="rc-c-amount">
                          <input
                            aria-label={`Receipt Amount, row ${n}`}
                            className="amount"
                            type="text"
                            inputMode="decimal"
                            placeholder="e.g. 10,00,000 or 2k"
                            autoComplete="off"
                            value={r.amount}
                            onChange={(e) => onAmountInput(e, set(r.key, "amount"))}
                            // "2k" → "2,000" once the field is left; what cannot be read stays as typed.
                            onBlur={(e) => {
                              const a = parseAmount(e.target.value);
                              if (hasUnit(e.target.value) && !a.error && a.value != null) set(r.key, "amount")(indian(a.value));
                            }}
                            aria-invalid={!!errors[r.key]?.amount}
                          />
                          <Msg>{err(r.key, "amount")}</Msg>
                        </td>
                        </tr>
                      </React.Fragment>
                    );
                  })}
                </tbody>
                <TableTotals
                  highlight
                  rows={rows.map((r) => ({ amount: amountOf(r.amount) || 0 }))}
                  columns={[
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    null,
                    { key: "amount" },
                  ]}
                />
              </table>
              {rows.length === 0 && (
                <p className="rc-grid-empty">
                  No rows. Choose + Add Row to enter a receipt.
                </p>
              )}
            </div>

            {problems.length > 0 && (
              <div className="rc-problems" role="alert">
                <b>
                  {editing
                    ? "The receipt was not resubmitted. Fix these and try again:"
                    : "Nothing was submitted. Fix these and submit again:"}
                </b>
                <ul>
                  {problems.map((p, i) => (
                    <li key={i}>{p}</li>
                  ))}
                </ul>
              </div>
            )}

            <footer className="rc-entry-foot">
              <small>
                {editing
                  ? `Correct the returned receipt. Its SAP key fields stay unchanged. Checker remarks: ${editing.reason || "—"}`
                  : `${rows.length} receipt${rows.length === 1 ? "" : "s"} · total ${num(total)} · all rows are submitted together for the checker's approval`}
              </small>
              {editing && (
                <Button
                  type="button"
                  secondary
                  onClick={cancelEdit}
                  disabled={busy}
                >
                  Cancel Edit
                </Button>
              )}
              <Button
                type="button"
                secondary
                onClick={openCashflow}
                disabled={!flowRow}
                tip={
                  flowRow
                    ? flowRow.disbursement
                      ? "The chosen disbursement's cashflow"
                      : flowRow.sanctionNo
                        ? "The chosen sanction's cashflow, all its drawdowns"
                        : "The customer's cashflow, sanction by sanction"
                    : "Choose a customer in a row first"
                }
              >
                <Table2 size={16} /> View Cashflow
              </Button>
              <Button
                onClick={submit}
                loading={busy}
                disabled={!rows.length || invoiceBlocked}
                title={invoiceBlocked ? "A row's purpose needs an invoiced due that is not there yet" : undefined}
              >
                {!busy && <Send size={16} />}
                {busy
                  ? editing
                    ? "Resubmitting…"
                    : "Submitting…"
                  : editing
                    ? "Resubmit for Approval"
                    : "Submit for Approval"}
              </Button>
            </footer>
          </div>
        )}
      </Panel>

      <ExistingReceipts onEdit={editReturned} />
      {cashflow && (
        <CashflowDrawer
          scope={cashflow}
          pools={pools}
          customers={customers}
          onClose={() => setCashflow(null)}
        />
      )}
    </>
  );
}

/*
 * The cashflow beside Submit: SAP's TRM flows (getTreasuryFlows) as a table, at the level the
 * row picks out. A customer lists its sanctions; a sanction shows all its drawdowns' flows
 * together, one drawdown at a time if chosen; a disbursement shows its own deal's flows.
 * The trail at the top moves between the levels.
 */
const ALL = "*";

export function CashflowDrawer({ scope, pools, customers, onClose }) {
  const { companyCode, customer } = scope;
  const [at, setAt] = useState({ sanctionNo: scope.sanctionNo, disbursement: scope.disbursement });
  // TRM deal → { loading } | { flows } | { error }
  const [byDeal, setByDeal] = useState({});
  const sanctions = useMemo(
    () => sanctionOptions(pools.sanctions, companyCode, customer),
    [pools, companyCode, customer],
  );
  const deals = useMemo(
    () => customerDisbursementOptions(pools.disbursements, companyCode, customer),
    [pools, companyCode, customer],
  );
  useEffect(() => {
    const close = (event) => event.key === "Escape" && onClose();
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [onClose]);
  useEffect(() => {
    let live = true;
    const numbers = [...new Set(deals.map((d) => d.transactionNo).filter(Boolean))];
    setByDeal(Object.fromEntries(numbers.map((n) => [n, { loading: true }])));
    numbers.forEach((deal) =>
      getTreasuryFlows({ companyCode, deal }).then(
        ({ flows }) => live && setByDeal((m) => ({ ...m, [deal]: { flows: Array.isArray(flows) ? flows : [] } })),
        (e) => live && setByDeal((m) => ({ ...m, [deal]: { error: e.message } })),
      ),
    );
    return () => {
      live = false;
    };
  }, [deals, companyCode]);

  const sanctionDeals = (no) => deals.filter((d) => d.sanctionNo === no);
  const flowsOf = (list) =>
    list.flatMap((d) =>
      (byDeal[d.transactionNo]?.flows || [])
        // Invoiced or not (human, 2026-11-06): one not yet invoiced is tagged Not invoiced (FlowTable).
        .filter(shownFlow)
        .map((f) => ({ ...f, drawdown: d.transactionNo || d.label })),
    );
  const loadingOf = (list) => list.some((d) => d.transactionNo && byDeal[d.transactionNo]?.loading);
  const errorsOf = (list) =>
    list.filter((d) => byDeal[d.transactionNo]?.error).map((d) => `${d.label}: ${byDeal[d.transactionNo].error}`);
  const net = (list) => flowsOf(list).reduce((a, f) => a + signed(f), 0);

  const customerLabel = customers.find((c) => sameNumber(c.value, customer))?.label || customer;
  const sanction = sanctions.find((x) => x.value === at.sanctionNo);
  const inSanction = at.sanctionNo ? sanctionDeals(at.sanctionNo) : [];
  // A sanction first asks which drawdown; ALL is the one extra choice, every drawdown together.
  const all = at.disbursement === ALL;
  const deal = inSanction.find((d) => d.value === at.disbursement);
  const level = deal ? "Disbursement" : at.sanctionNo ? "Sanction" : "Customer";
  const shown = deal ? [deal] : all ? inSanction : [];
  const open = setAt;

  return createPortal(
    <div className="rc-drawer-layer" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className="rc-drawer" role="dialog" aria-modal="true" aria-labelledby="cashflow-title">
        <header className="rc-drawer-head">
          <div>
            <span className="rc-drawer-eyebrow">{level} cashflow</span>
            <h2 id="cashflow-title">{deal ? deal.label : sanction ? sanction.label : customerLabel}</h2>
            <p>
              {deal
                ? deal.transactionNo
                  ? `TRM deal ${deal.transactionNo}`
                  : "No SAP deal number yet"
                : all
                  ? "All drawdowns together"
                  : `Company code ${companyCode}`}
            </p>
          </div>
          <button type="button" className="icon-button" aria-label="Close cashflow" onClick={onClose}>
            <X size={20} />
          </button>
        </header>
        <div className="rc-drawer-body">
          <nav className="rc-flow-trail" aria-label="Cashflow level">
            <button type="button" disabled={!at.sanctionNo} onClick={() => open({ sanctionNo: "", disbursement: "" })}>
              {customerLabel}
            </button>
            {at.sanctionNo && (
              <>
                <ChevronRight size={13} />
                <button
                  type="button"
                  disabled={!at.disbursement}
                  onClick={() => open({ sanctionNo: at.sanctionNo, disbursement: "" })}
                >
                  Sanction {at.sanctionNo}
                </button>
              </>
            )}
            {(deal || all) && (
              <>
                <ChevronRight size={13} />
                <span>{deal ? `Drawdown ${deal.label}` : "All drawdowns"}</span>
              </>
            )}
          </nav>

          {!at.sanctionNo ? (
            <PickTable
              head="Sanction"
              count="Drawdowns"
              empty={`This customer has no approved sanction in ${companyCode}.`}
              rows={sanctions.map((x) => {
                const list = sanctionDeals(x.value);
                return {
                  key: x.value,
                  label: x.label,
                  count: list.length,
                  lines: loadingOf(list) ? "…" : flowsOf(list).length,
                  net: loadingOf(list) ? "…" : amountText(net(list)),
                  pick: () => open({ sanctionNo: x.value, disbursement: "" }),
                };
              })}
            />
          ) : !deal && !all ? (
            <>
              <p className="rc-flow-ask">Choose a drawdown, or see all of them together.</p>
              <PickTable
                head="Drawdown"
                count="TRM deal"
                empty="This sanction has no approved drawdown yet."
                rows={[
                  ...inSanction.map((d) => ({
                    key: d.value,
                    label: d.label,
                    count: d.transactionNo || "",
                    lines: loadingOf([d]) ? "…" : flowsOf([d]).length,
                    net: loadingOf([d]) ? "…" : amountText(net([d])),
                    pick: () => open({ ...at, disbursement: d.value }),
                  })),
                  ...(inSanction.length > 1
                    ? [
                        {
                          key: ALL,
                          label: "All drawdowns together",
                          count: `${inSanction.length} deals`,
                          lines: loadingOf(inSanction) ? "…" : flowsOf(inSanction).length,
                          net: loadingOf(inSanction) ? "…" : amountText(net(inSanction)),
                          pick: () => open({ ...at, disbursement: ALL }),
                          all: true,
                        },
                      ]
                    : []),
                ]}
              />
            </>
          ) : (
            <FlowTable
              flows={flowsOf(shown)}
              loading={loadingOf(shown)}
              errors={errorsOf(shown)}
              empty={
                shown.every((d) => !d.transactionNo)
                  ? "No SAP deal number yet, so SAP holds no cashflow for it."
                  : "SAP holds no cashflow for this yet."
              }
            />
          )}
        </div>
      </aside>
    </div>,
    document.body,
  );
}

/* Each UTR Type's format in a few words, for the narrow UTR No. cell (utr-rules.mjs has it in full). */
const UTR_SHORT = {
  R: "RTGS: 22 letters/digits, bank code first",
  N: "NEFT: 16 letters/digits",
  I: "IMPS: 12 digits",
  C: "Cheque: 6 digits",
  other: "6 to 22 letters/digits",
};

/* Under the UTR No.: what its live check says (utrCheck) while it is not a valid UTR, in red;
   nothing while unchecked, and nothing once it is valid (human, 2026-11-12: no message for a
   valid UTR; the field's own state is enough). */
function UtrNote({ id, check }) {
  if (!check) return <small id={id} className="rc-utr-check" aria-live="polite" />;
  if (!check.bad) return <small id={id} className="rc-utr-check ok" aria-live="polite" />;
  return (
    <small id={id} className="rc-utr-check bad" aria-live="polite" title={check.full || check.bad}>
      {check.bad}
    </small>
  );
}

/* The fixed space under every field of the Create Receipts form (human, 2026-11-12): it is
   always there, empty or holding the field's error, warning or note, so a message appearing or
   going never moves a field or changes a row's height. A message longer than the space
   (collections.css .rc-msg, two lines) is cut short and read in full on hover. */
function Msg({ children }) {
  return <div className="rc-msg">{children}</div>;
}

/* The drawer's "which one?" step: a row per sanction or drawdown, each opening the next level. */
function PickTable({ head, count, rows, empty }) {
  return (
    <div className="rc-flow-scroll">
      <table className="rc-flow-table">
        <thead>
          <tr>
            <th>{head}</th>
            <th className="num">{count}</th>
            <th className="num">Cashflow lines</th>
            <th className="num">Net amount</th>
            <th aria-label="Open" />
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.key}
              className={r.all ? "rc-flow-link rc-flow-all" : "rc-flow-link"}
              tabIndex={0}
              onClick={r.pick}
              onKeyDown={(e) => e.key === "Enter" && r.pick()}
            >
              <td>{r.label}</td>
              <td className="num">{r.count}</td>
              <td className="num">{r.lines}</td>
              <td className="num">{r.net}</td>
              <td className="rc-flow-go">
                <ChevronRight size={15} />
              </td>
            </tr>
          ))}
          {!rows.length && (
            <tr>
              <td colSpan={5} className="rc-flow-empty">
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/* Every receipt in LAS, newest first, with the reference's filters: purpose, status, a
   search, and the amounts in actual rupees or in crores. */
function ExistingReceipts({ onEdit }) {
  const { customerName, data, setModal, user } = useWorkspace();
  const [unit, setUnit] = useState("actual");
  const lan = (pid) => data.proposals.find((p) => p.id === pid)?.lan || "";
  const amount = (n) =>
    unit === "crores"
      ? (Number(n || 0) / 1e7).toLocaleString("en-IN", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 4,
        })
      : num(n);
  const rows = data.receipts.map((r) => ({
    ...r,
    lan: lan(r.proposalId),
    customer: r.customerName || customerName(r.proposalId),
    purposeText: r.purpose ? purposeLabel(r.purpose) : "",
    utrTypeText: r.utrType ? utrTypeLabel(r.utrType) : "",
    statusText: statusLabel(r.status),
    allocated: allocatedOf(r),
    balanceLeft: Math.round((r.amount - allocatedOf(r)) * 100) / 100,
  }));
  const allocatable = (r) => [RECEIPT_STATUS.approved, RECEIPT_STATUS.allocated].includes(r.status);
  return (
    <Panel
      className="rc-card"
      title="Existing Receipts"
      action={
        <div className="rc-unit" role="group" aria-label="Amounts in">
          <span>Amt:</span>
          <button
            type="button"
            className={unit === "actual" ? "active" : ""}
            aria-pressed={unit === "actual"}
            onClick={() => setUnit("actual")}
          >
            Actual
          </button>
          <button
            type="button"
            className={unit === "crores" ? "active" : ""}
            aria-pressed={unit === "crores"}
            onClick={() => setUnit("crores")}
          >
            Crores
          </button>
        </div>
      }
    >
      <Table
        cols={[
          {
            key: "sanctionNo",
            label: "Sanction No.",
            render: (r) => r.sanctionNo || "—",
          },
          {
            key: "lan",
            label: "Loan Account No.",
            render: (r) => r.lan || "—",
          },
          {
            key: "statusText",
            label: "Status",
            render: (r) => <Badge>{r.statusText}</Badge>,
          },
          // The receipt's own number opens it (not the Sanction No in the first column).
          {
            key: "srNo",
            label: "Receipt No.",
            link: true,
            render: (r) => r.srNo || r.id,
          },
          {
            key: "customer",
            label: "Customer Name",
            render: (r) => (
              <span className="rc-clip" title={r.customer}>
                {r.customer}
              </span>
            ),
          },
          {
            key: "purposeText",
            label: "Purpose",
            render: (r) =>
              r.purposeText ? (
                <span className="rc-clip rc-clip-s" title={r.purposeText}>
                  {r.purposeText}
                </span>
              ) : (
                "—"
              ),
          },
          {
            key: "utrTypeText",
            label: "UTR Type",
            render: (r) =>
              r.utrTypeText ? (
                <span className="rc-clip rc-clip-s" title={r.utrTypeText}>
                  {r.utrTypeText}
                </span>
              ) : (
                "—"
              ),
          },
          {
            key: "utrNo",
            label: "UTR Number",
            render: (r) => r.utrNo || r.reference || "—",
            export: (r) => r.utrNo || r.reference || "",
          },
          {
            key: "date",
            label: "Receipt Date",
            render: (r) => date(r.date),
            export: (r) => date(r.date),
          },
          {
            key: "amount",
            label: unit === "crores" ? "Amount (₹ Cr)" : "Amount (₹)",
            numeric: true,
            render: (r) => <ReceiptAmountLink receipt={r}>{amount(r.amount)}</ReceiptAmountLink>,
            export: (r) => r.amount,
          },
          // What the checker's allocation has used of the receipt and what is left, so the
          // maker can track it (human, 2026-10-30); nothing is allocated before approval.
          {
            key: "allocated",
            keep: true,
            label: unit === "crores" ? "Allocated (₹ Cr)" : "Allocated (₹)",
            numeric: true,
            render: (r) => (allocatable(r) ? amount(r.allocated) : "—"),
            export: (r) => (allocatable(r) ? r.allocated : ""),
          },
          {
            key: "balance",
            keep: true,
            label: unit === "crores" ? "Balance (₹ Cr)" : "Balance (₹)",
            numeric: true,
            render: (r) =>
              allocatable(r) ? (
                <span className={r.balanceLeft > 0 ? "rc-balance open" : "rc-balance"}>{amount(r.balanceLeft)}</span>
              ) : (
                "—"
              ),
            export: (r) => (allocatable(r) ? r.balanceLeft : ""),
          },
          {
            key: "editAction",
            label: "Action",
            render: (r) =>
              r.status === RECEIPT_STATUS.returned &&
              r.createdBy === user.username ? (
                <button
                  type="button"
                  className="table-link"
                  onClick={() => onEdit(r)}
                >
                  Edit &amp; Resubmit
                </button>
              ) : (
                "—"
              ),
          },
        ]}
        rows={rows}
        name="Existing receipts"
        filterColumns={["purposeText", "statusText"]}
        onRow={(r) => setModal({ type: "receipt", id: r.id })}
      />
    </Panel>
  );
}
