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
import { Plus, Send, Trash2 } from "lucide-react";
import {
  getBusinessPartners,
  getCompanyCodes,
  getDrawdowns,
  getSanctions,
  runCommand,
} from "../../api/endpoints.js";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Combo } from "../../components/Combo.jsx";
import { Loader } from "../../components/Loader.jsx";
import { Panel } from "../../components/Panel.jsx";
import { Table } from "../../components/Table.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { ReceiptAmountLink } from "./ReceiptAmountLink.jsx";
import { date, num } from "../../utils/format.js";
import {
  COLLECTION_PURPOSES,
  RECEIPT_STATUS,
  UTR_TYPES,
  purposeLabel,
  statusLabel,
  utrTypeLabel,
} from "./receiptCodes.js";
import {
  companyOptions,
  customerOptions,
  disbursementOptions,
  eligibleDisbursements,
  eligibleSanctions,
  reconcile,
  sanctionOptions,
} from "./receiptOptions.js";
import { defaultCompanyCode } from "../../utils/companyCode.js";
import { indian } from "../../utils/amount.js";
import "./collections.css";

/* The Receipt Amount as typed: digits and one decimal point only, grouped the Indian way
   as it is typed ("1000000" shows as "10,00,000"), like the app's other amount inputs.
   The row keeps the grouped text; `amountOf` turns it back into the plain number sent. */
const groupAmount = (text) => {
  const clean = String(text ?? "").replace(/[^\d.]/g, "");
  const dot = clean.indexOf(".");
  const whole = (dot < 0 ? clean : clean.slice(0, dot)).replace(/^0+(?=\d)/, "");
  const paise = dot < 0 ? null : clean.slice(dot + 1).replace(/\./g, "").slice(0, 2);
  const grouped = whole ? indian(Number(whole)) : dot < 0 ? "" : "0";
  return paise == null ? grouped : `${grouped}.${paise}`;
};
const amountOf = (text) => {
  const raw = String(text ?? "").replace(/,/g, "");
  return raw === "" ? NaN : Number(raw);
};
/* Regroups the field and keeps the caret after the same digit it followed. */
function onAmountInput(e, setAmount) {
  const el = e.target;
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

/* The grid's columns, in the reference's order; all but Sanction and Disbursement No. are
   required (human, 2026-10-12). */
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
const OPTIONAL = ["Sanction", "Disbursement No."];

export function CreateReceiptTab() {
  const { data, reload, setNotice, user } = useWorkspace();
  // { loading } → { companies, partners, sanctions, disbursements } or { error }.
  const [lookups, setLookups] = useState({ loading: true });
  const [companyCode, setCompanyCode] = useState(""),
    [rows, setRows] = useState(() => [newRow()]),
    [marked, setMarked] = useState([]),
    [editing, setEditing] = useState(null),
    // { company: message, [row key]: { field: message } }
    [errors, setErrors] = useState({}),
    [busy, setBusy] = useState(false),
    [problems, setProblems] = useState([]);
  // Set at once on submit: a double click lands two submits before `busy` renders.
  const sending = useRef(false);

  function load() {
    setLookups({ loading: true });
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
  const customers = useMemo(
    () => customerOptions(pools.partners, pools.sanctions, companyCode),
    [pools, companyCode],
  );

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
    setErrors((e) =>
      e[key]?.[field] ? { ...e, [key]: { ...e[key], [field]: undefined } } : e,
    );
  };
  const typed = (key, field) => (e) => set(key, field)(e.target.value);

  const toggle = (key) =>
    setMarked((m) =>
      m.includes(key) ? m.filter((k) => k !== key) : [...m, key],
    );
  const allMarked =
    rows.length > 0 && rows.every((r) => marked.includes(r.key));
  const markAll = () => setMarked(allMarked ? [] : rows.map((r) => r.key));
  const addRow = () => setRows((list) => [...list, newRow()]);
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
        purpose: receipt.purpose,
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
    const seen = new Map();
    for (const r of rows) {
      const f = {};
      if (!r.customer) f.customer = "Select Customer";
      if (!r.purpose) f.purpose = "Select Purpose";
      if (!r.utrType) f.utrType = "Select UTR Type";
      const utr = r.utrNo.trim().toUpperCase();
      if (!utr) f.utrNo = "Required";
      else if (seen.has(utr)) f.utrNo = `Same as row ${seen.get(utr)}`;
      else seen.set(utr, rows.indexOf(r) + 1);
      // Any date, past or future (human, 2026-10-13).
      if (!r.date) f.date = "Required";
      const amount = amountOf(r.amount);
      if (r.amount === "" || !Number.isFinite(amount)) f.amount = "Required";
      else if (!(amount > 0)) f.amount = "Must be above 0";
      if (Object.keys(f).length) e[r.key] = f;
    }
    return e;
  }

  async function submit() {
    if (sending.current || !rows.length) return;
    const e = validate();
    setErrors(e);
    setProblems([]);
    if (Object.keys(e).length) return;
    sending.current = true;
    setBusy(true);
    try {
      const r = editing
        ? await runCommand("receiptResubmit", {
            id: editing.id,
            purpose: rows[0].purpose,
            utrType: rows[0].utrType,
            utrNo: rows[0].utrNo.trim(),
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
              utrNo: x.utrNo.trim(),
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
      <small className="rc-err" role="alert">
        {errors[key][field]}
      </small>
    );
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
                {errors.company && (
                  <small className="rc-err" role="alert">
                    {errors.company}
                  </small>
                )}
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
                      <tr
                        key={r.key}
                        className={
                          marked.includes(r.key) ? "marked" : undefined
                        }
                      >
                        <td className="rc-tick">
                          <input
                            type="checkbox"
                            aria-label={`Mark row ${n}`}
                            checked={marked.includes(r.key)}
                            onChange={() => toggle(r.key)}
                            disabled={!!editing}
                          />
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
                          {err(r.key, "customer")}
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
                          {err(r.key, "sanctionNo")}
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
                          {err(r.key, "disbursement")}
                        </td>
                        <td className="rc-c-purpose">
                          <Combo
                            label={`Purpose of Collection, row ${n}`}
                            options={COLLECTION_PURPOSES}
                            value={r.purpose}
                            onChange={set(r.key, "purpose")}
                            invalid={!!errors[r.key]?.purpose}
                            placeholder="Select Purpose"
                          />
                          {err(r.key, "purpose")}
                        </td>
                        <td className="rc-c-utrtype">
                          <Combo
                            label={`UTR Type, row ${n}`}
                            options={UTR_TYPES}
                            value={r.utrType}
                            onChange={set(r.key, "utrType")}
                            invalid={!!errors[r.key]?.utrType}
                          />
                          {err(r.key, "utrType")}
                        </td>
                        <td className="rc-c-utr">
                          <input
                            aria-label={`UTR No., row ${n}`}
                            placeholder="Reference no."
                            value={r.utrNo}
                            onChange={typed(r.key, "utrNo")}
                            autoComplete="off"
                            aria-invalid={!!errors[r.key]?.utrNo}
                          />
                          {err(r.key, "utrNo")}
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
                          {err(r.key, "date")}
                        </td>
                        <td className="rc-c-amount">
                          <input
                            aria-label={`Receipt Amount, row ${n}`}
                            className="amount"
                            type="text"
                            inputMode="decimal"
                            placeholder="e.g. 10,00,000"
                            autoComplete="off"
                            value={r.amount}
                            onChange={(e) => onAmountInput(e, set(r.key, "amount"))}
                            aria-invalid={!!errors[r.key]?.amount}
                          />
                          {err(r.key, "amount")}
                        </td>
                      </tr>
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
                  : `${rows.length} receipt${rows.length === 1 ? "" : "s"} · total ₹${num(total)} · all rows are submitted together for the checker's approval`}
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
              <Button onClick={submit} loading={busy} disabled={!rows.length}>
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
    </>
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
  }));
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
