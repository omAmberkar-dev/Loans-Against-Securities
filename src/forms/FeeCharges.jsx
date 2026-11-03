/*
 * Fee/Charges rows, for the loan application form and the Drawdown Management popup:
 * per row a flow type, an amount and a date — nothing else is typed. Direction ("-") and
 * currency ("INR") are the server's, never shown. Flow types are SAP's own
 * (GET /api/sap/fee-flow-types: the configured codes, shown "1901 - Loan: Processing Fees",
 * only the code sent). One fee per sanction or drawdown: SAP's fee table, T005, is keyed by
 * the request's number alone (server/integrations/sap/fee-register.mjs). Rows are marked by their tick box: + Row, Delete Marked, Mark All and
 * Demark All. The fees are posted to SAP when the checker's Approve generates the deal.
 *
 * The table always has an entry row (human, 2026-10-29): it opens with one blank row, and
 * deleting every row leaves one blank row rather than none. A row left wholly blank is not
 * a fee: it is not submitted (serializeFees) and does not block the save; a row partly
 * filled must be completed (feeProblem). + Row adds rows up to what SAP can keep (MAX_FEES).
 */
import React, { useEffect, useRef, useState } from "react";
import { TableTotals } from "../components/TableTotals.jsx";
import { Plus, Trash2 } from "lucide-react";
import { getFeeFlowTypes } from "../api/endpoints.js";
import { Button } from "../components/Button.jsx";
import { Combo } from "../components/Combo.jsx";
import { indian, parseAmount } from "../utils/amount.js";
import { isZero } from "../utils/format.js";

const cell = { padding: "7px 8px", verticalAlign: "middle" };
let next = 0;
export const newFee = () => ({
  key: `fee-${++next}`,
  flowType: "",
  amount: "",
  date: "",
});
/* SAP's fee table (ZFS_LAS_WEB_T005) holds one fee per sanction or drawdown. */
export const MAX_FEES = 1;

/* SAP's fee flow types, fetched once and shared; a failure is retried next time. */
let flowTypes;
export const loadFeeFlowTypes = () =>
  (flowTypes ??= getFeeFlowTypes()
    .then((r) =>
      r.records.map((t) => ({
        value: t.code,
        label: t.name ? `${t.code} - ${t.name}` : t.code,
      })),
    )
    .catch((e) => {
      flowTypes = undefined;
      throw e;
    }));

/* A row nothing has been entered in: the default entry row, untouched. */
export const blankFee = (r) => !r.flowType && String(r.amount ?? "").trim() === "" && !r.date;
/* A new fee table: one blank entry row. */
export const initialFees = () => [newFee()];

/* The rows as they are submitted: the flow type's code, a plain amount, the date. A wholly
   blank row is no fee and is left out. */
export const serializeFees = (rows) =>
  rows.filter((r) => !blankFee(r)).map((r) => ({
    flowType: r.flowType,
    amount: parseAmount(r.amount).value,
    date: r.date,
  }));

/* The first problem with the submitted rows (serializeFees), or "": the server's rules. */
export function feeProblem(fees) {
  for (const [i, f] of fees.entries()) {
    const n = `Fee/Charges row ${i + 1}: `;
    if (!f.flowType) return n + "select a flow type.";
    if (!(f.amount > 0))
      return n + "enter an amount above zero, e.g. 10,000 or 10K.";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date || ""))
      return n + "enter a valid date.";
  }
  return "";
}

export function FeeCharges({ value: rows, onChange, error, highlightTotals = false }) {
  /* Every change builds on the latest rows, not those of the last render: two quick clicks
     on + Row add two rows. */
  const latest = useRef(rows);
  latest.current = rows;
  const change = (next) => {
    latest.current = next;
    onChange(next);
  };
  const [types, setTypes] = useState({ loading: true, list: [], error: "" });
  const [marked, setMarked] = useState([]);
  useEffect(() => {
    let open = true;
    loadFeeFlowTypes().then(
      (list) =>
        open &&
        setTypes({
          loading: false,
          list,
          error: list.length
            ? ""
            : "No fee flow types are configured yet (trmDealItem.defaults.FeeFlowTypes).",
        }),
      (e) => open && setTypes({ loading: false, list: [], error: e.message }),
    );
    return () => {
      open = false;
    };
  }, []);
  const set = (key, patch) =>
    change(latest.current.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const toggle = (key) =>
    setMarked((m) =>
      m.includes(key) ? m.filter((k) => k !== key) : [...m, key],
    );
  return (
    <div style={{ gridColumn: "1 / -1" }}>
      {types.error && (
        <div className="error" role="alert" style={{ marginBottom: 10 }}>
          {types.error}
        </div>
      )}
      <div
        className="table-wrap"
        style={{ border: "1px solid var(--line)", borderRadius: 6 }}
      >
        <table
          style={{ tableLayout: "fixed", minWidth: 560 }}
          aria-label="Fee/Charges"
        >
          <thead>
            <tr>
              <th style={{ ...cell, width: 34 }} />
              <th style={cell}>Flow Type *</th>
              <th
                style={{ ...cell, width: 170 }}
                className="numeric"
                data-tip="Type 10,000, 10K, 1L or 1Cr."
              >
                Amount (₹) *
              </th>
              <th style={{ ...cell, width: 160 }}>Date *</th>
            </tr>
          </thead>
          <tbody>
            {rows.length ? (
              rows.map((r, i) => (
                <tr key={r.key}>
                  <td style={cell}>
                    <input
                      type="checkbox"
                      aria-label={`Mark fee ${i + 1}`}
                      checked={marked.includes(r.key)}
                      onChange={() => toggle(r.key)}
                    />
                  </td>
                  <td style={cell}>
                    <Combo
                      label={`Flow Type, fee ${i + 1}`}
                      options={types.list}
                      value={r.flowType}
                      onChange={(v) => set(r.key, { flowType: v })}
                      disabled={types.loading || !types.list.length}
                      busy={types.loading}
                      placeholder={
                        types.loading
                          ? "Loading…"
                          : types.error
                            ? "Unavailable"
                            : "Select…"
                      }
                    />
                  </td>
                  <td style={cell}>
                    <input
                      className="amount"
                      inputMode="decimal"
                      aria-label={`Amount, fee ${i + 1}`}
                      placeholder="e.g. 10,000 or 10K"
                      value={r.amount}
                      onChange={(e) => set(r.key, { amount: e.target.value })}
                      // Leaving the field rewrites a readable amount as its figure.
                      onBlur={() => {
                        const a = parseAmount(r.amount);
                        if (!a.error && a.value != null)
                          set(r.key, { amount: indian(a.value) });
                      }}
                    />
                  </td>
                  <td style={cell}>
                    <input
                      type="date"
                      aria-label={`Date, fee ${i + 1}`}
                      value={r.date}
                      onChange={(e) => set(r.key, { date: e.target.value })}
                    />
                  </td>
                </tr>
              ))
            ) : (
              <tr>
                <td style={cell} colSpan={4} className="muted">
                  No fees or charges. Use + Row to add one.
                </td>
              </tr>
            )}
          </tbody>
          <TableTotals
            highlight={highlightTotals}
            rows={rows}
            columns={[
              null,
              null,
              { key: "amount", export: (r) => parseAmount(r.amount).value },
              null,
            ]}
          />
        </table>
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
        <Button
          type="button"
          secondary
          small
          disabled={rows.length >= MAX_FEES}
          tip={
            rows.length >= MAX_FEES
              ? "SAP's fee table (ZFS_LAS_WEB_T005) keeps one Fee/Charge per sanction or drawdown until SAP adds a line number to its key."
              : "Add a Fee/Charge row"
          }
          onClick={() =>
            latest.current.length < MAX_FEES &&
            change([...latest.current, newFee()])
          }
        >
          <Plus size={15} />
          Row
        </Button>
        <Button
          type="button"
          secondary
          small
          disabled={!marked.length}
          onClick={() => {
            // Never no entry row: deleting every row leaves one blank row.
            const left = latest.current.filter((r) => !marked.includes(r.key));
            change(left.length ? left : initialFees());
            setMarked([]);
          }}
        >
          <Trash2 size={15} />
          Delete Marked
        </Button>
        <Button
          type="button"
          secondary
          small
          disabled={!rows.length}
          onClick={() => setMarked(rows.map((r) => r.key))}
        >
          Mark All
        </Button>
        <Button
          type="button"
          secondary
          small
          disabled={!marked.length}
          onClick={() => setMarked([])}
        >
          Demark All
        </Button>
      </div>
      {error && (
        <small role="alert" style={{ display: "block", marginTop: 8 }}>
          <em style={{ fontStyle: "normal" }}>{error}</em>
        </small>
      )}
    </div>
  );
}

/*
 * The maker's Fee/Charges as the checker reviews them (the application and drawdown
 * approval pop-ups): flow type with SAP's description, amount, date, and whether the
 * checker's Approve has posted it yet (ZFS_LAS_WEB_T005 names the deal once it has).
 */
export function FeeSummary({ fees, postedOn = "the deal", highlightTotals = false }) {
  const [names, setNames] = useState(new Map());
  useEffect(() => {
    let open = true;
    loadFeeFlowTypes().then(
      (list) => open && setNames(new Map(list.map((t) => [t.value, t.label]))),
      () => {},
    );
    return () => {
      open = false;
    };
  }, []);
  if (!fees?.length) return <p className="muted">No fees or charges.</p>;
  return (
    <div
      className="table-wrap"
      style={{ border: "1px solid var(--line)", borderRadius: 6 }}
    >
      <table aria-label="Fees and charges" style={{ minWidth: 0 }}>
        <thead>
          <tr>
            <th style={cell}>Flow Type</th>
            <th style={cell} className="numeric">
              Amount (₹)
            </th>
            <th style={cell}>Date</th>
            <th style={cell}>Status</th>
          </tr>
        </thead>
        <tbody>
          {fees.map((f, i) => (
            <tr key={f.srNo ? `${f.srNo}-${i}` : i}>
              <td style={cell}>{names.get(f.flowType) || f.flowType}</td>
              <td style={cell} className="numeric">
                {isZero(f.amount) ? "" : indian(f.amount)}
              </td>
              <td style={cell}>{shownDate(f.date)}</td>
              <td style={cell}>
                {f.posted
                  ? `Posted on ${f.transactionNo || postedOn}`
                  : "Posted on approval"}
              </td>
            </tr>
          ))}
        </tbody>
        <TableTotals
          highlight={highlightTotals}
          rows={fees}
          columns={[null, { key: "amount" }, null, null]}
        />
      </table>
    </div>
  );
}
/* "2026-10-14" → "14-10-2026". */
const shownDate = (iso) =>
  /^\d{4}-\d{2}-\d{2}/.test(iso || "")
    ? iso.slice(0, 10).split("-").reverse().join("-")
    : iso || "—";
