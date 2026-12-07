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
 *
 * Each fee is a flat amount or a percentage of the principal (human, 2026-11-04: "if he wants to go
 * with percent on principal he can do that too"): the principal is the form's (the Sanction Amount,
 * the drawdown amount: `principal`, or `principalOf(values)` on a Form), the amount is worked out
 * from the rate as either changes, and SAP's T005 keeps the amount, as for a flat fee (it has no
 * percentage field).
 *
 * The Date defaults to the start date of what the fee is on: the Sanction Start Date on the
 * sanction form, the Drawdown Start Date on the drawdown forms (`defaultDate`, or
 * `defaultDateOf(values)` on a Form). A row's date follows that start date until the maker types
 * a date of their own (`dateManual`); a saved fee keeps its saved date. An entry row holding only
 * the default date is still blank: the default alone is no fee.
 */
import React, { useEffect, useRef, useState } from "react";
import { TableTotals } from "../components/TableTotals.jsx";
import { Plus, Trash2 } from "lucide-react";
import { getFeeFlowTypes } from "../api/endpoints.js";
import { Button } from "../components/Button.jsx";
import { Combo, SearchSelect } from "../components/Combo.jsx";
import { indian, parseAmount } from "../utils/amount.js";
import { isZero } from "../utils/format.js";

const cell = { padding: "7px 8px", verticalAlign: "middle" };
const dmyOf = (iso) => String(iso).split("-").reverse().join("-");
let next = 0;
export const newFee = () => ({
  key: `fee-${++next}`,
  flowType: "",
  // "flat": the amount typed; "percent": rate % of the principal.
  basis: "flat",
  rate: "",
  amount: "",
  date: "",
  // true while `date` is the default (the start date), not one the maker chose.
  dateAuto: false,
  // true once the maker has edited the date: the default never replaces it after that.
  dateManual: false,
});
/* Whether a row's date still follows the default: never edited, and empty or the default. */
/* A saved date SAP holds as initial (0000-00-00) is no date: it follows the start date too. */
const followsDefault = (r) => !r.dateManual && (!r.date || r.dateAuto || /^0000/.test(r.date));
export const FEE_BASES = [
  { value: "flat", label: "Flat amount" },
  { value: "percent", label: "% of principal" },
];
const round2 = (v) => Math.round(v * 100) / 100;
/* A rate typed as "1.5" or "1.5%": the number, or null. */
const rateOf = (v) => {
  const n = Number(String(v ?? "").replace("%", "").trim());
  return String(v ?? "").trim() !== "" && Number.isFinite(n) ? n : null;
};
/* A percentage fee's amount: rate % of the principal, to the paisa; "" when either is missing. */
export const percentAmount = (rate, principal) => {
  const r = rateOf(rate),
    p = Number(principal);
  return r != null && r > 0 && Number.isFinite(p) && p > 0 ? indian(round2((p * r) / 100)) : "";
};
/* A flat fee as a percentage of the same principal a percentage fee is of (human, 2026-11-11:
   "when the user enters a Flat Value, also display the corresponding Percentage"): amount ÷
   principal × 100, up to 4 decimals ("1", "0.0333"); "" while either is missing or not above 0.
   Shown only: SAP's T005 keeps the amount, and the amount stays what was typed. */
export const flatPercent = (amount, principal) => {
  const a = parseAmount(amount ?? "").value,
    p = Number(principal);
  if (!(a > 0) || !Number.isFinite(p) || !(p > 0)) return "";
  return String(Math.round(((a * 100) / p) * 10000) / 10000);
};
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

/* A row nothing has been entered in: the default entry row, untouched. Its default date is not
   an entry: only a date the maker typed is. */
export const blankFee = (r) =>
  !r.flowType && String(r.amount ?? "").trim() === "" && String(r.rate ?? "").trim() === "" && (!r.date || (r.dateAuto && !r.dateManual));
/* A new fee table: one blank entry row. */
export const initialFees = () => [newFee()];

/* The rows as they are submitted: the flow type's code, a plain amount, the date. A wholly
   blank row is no fee and is left out. */
export const serializeFees = (rows) =>
  rows.filter((r) => !blankFee(r)).map((r) => ({
    flowType: r.flowType,
    amount: parseAmount(r.amount).value,
    date: r.date,
    // For the form's own check only: SAP keeps the amount (the server reads no rate).
    ...(r.basis === "percent" && { rate: rateOf(r.rate) }),
  }));

/* The first problem with the submitted rows (serializeFees), or "": the server's rules. */
export function feeProblem(fees, range = {}) {
  for (const [i, f] of fees.entries()) {
    const n = `Fee/Charges row ${i + 1}: `;
    if (!f.flowType) return n + "select a flow type.";
    if ("rate" in f && !(f.rate > 0)) return n + "enter the percentage, e.g. 1.5.";
    if ("rate" in f && !(f.amount > 0)) return n + "enter the principal first: the fee is its percentage.";
    if ("rate" in f && f.rate > 100) return n + "the percentage cannot be above 100.";
    if (!(f.amount > 0))
      return n + "enter an amount above zero, e.g. 10,000 or 10K.";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date || ""))
      return n + "enter a valid date.";
    // The date falls within the start and end date of what the fee is on (human, 2026-11-25).
    if (range.from && f.date < range.from) return n + `the date must be on or after the start date, ${dmyOf(range.from)}.`;
    if (range.to && f.date > range.to) return n + `the date must be on or before the end date, ${dmyOf(range.to)}.`;
  }
  return "";
}

export function FeeCharges({ value: rows, onChange, error, highlightTotals = false, principal, principalOf, defaultDate, defaultDateOf, rangeOf, values }) {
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
  /* The principal a percentage applies to; its fees' amounts follow it and their rates. */
  const base = principal ?? (principalOf ? principalOf(values || {}) : null);
  const principalValue = typeof base === "number" ? base : parseAmount(base ?? "").value;
  /* The start date a row's Date defaults to (ISO), or "" while there is none. */
  const startDate = String((defaultDate ?? (defaultDateOf ? defaultDateOf(values || {}) : "")) || "");
  const fallbackDate = /^\d{4}-\d{2}-\d{2}$/.test(startDate) ? startDate : "";
  // The dates a fee may fall on: the start and end date of what it is on (rangeOf(values)); the date inputs show them.
  const range = rangeOf ? rangeOf(values || {}) : {};
  /* What follows from the inputs: a percentage fee's amount from its rate and the principal, and
     a row's date from the start date while the maker has not chosen one. One change for both. */
  useEffect(() => {
    const next = latest.current.map((r) => {
      let row = r.basis === "percent" ? { ...r, amount: percentAmount(r.rate, principalValue) } : r;
      if (followsDefault(row) && row.date !== fallbackDate) row = { ...row, date: fallbackDate, dateAuto: !!fallbackDate };
      return row;
    });
    if (next.some((r, i) => r !== latest.current[i] && (r.amount !== latest.current[i].amount || r.date !== latest.current[i].date))) change(next);
  }, [principalValue, fallbackDate, rows.map((r) => `${r.key}:${r.basis}:${r.rate}:${r.date}:${r.dateManual ? 1 : 0}`).join("|")]);
  /* The Rate column is always there (human, 2026-11-11): typed for a percentage fee, worked out
     from the amount for a flat one. */
  const showRate = true;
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
        style={{ border: "1px solid var(--line)", borderRadius: 6, overflowX: "hidden" }}
      >
        {/* Never wider than its panel (human, 2026-11-04: "no horizontal scroll at all"): fixed
            layout, each column a share of the width, the flow type taking what is left. */}
        <table
          style={{ tableLayout: "fixed", width: "100%", minWidth: 0 }}
          aria-label="Fee/Charges"
        >
          <thead>
            <tr>
              <th style={{ ...cell, width: 34 }} />
              <th style={cell}>Flow Type *</th>
              <th style={{ ...cell, width: "19%" }}>Basis</th>
              {showRate && (
                <th style={{ ...cell, width: "11%" }} className="numeric" data-tip="The percentage of the principal: typed for a percentage fee, worked out from the amount for a flat one">
                  Rate (%)
                </th>
              )}
              <th
                style={{ ...cell, width: "20%" }}
                className="numeric"
                data-tip="Type 10,000, 10K, 1L or 1Cr."
              >
                Amount (₹) *
              </th>
              <th style={{ ...cell, width: "18%" }}>Date *</th>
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
                    <SearchSelect
                      style={{ width: "100%", minWidth: 0 }}
                      aria-label={`Basis, fee ${i + 1}`}
                      value={r.basis || "flat"}
                      onChange={(e) =>
                        set(r.key, e.target.value === "percent" ? { basis: "percent", amount: percentAmount(r.rate, principalValue) } : { basis: "flat", rate: "" })
                      }
                    >
                      {FEE_BASES.map((b) => (
                        <option key={b.value} value={b.value}>
                          {b.label}
                        </option>
                      ))}
                    </SearchSelect>
                  </td>
                  {showRate && (
                    <td style={cell}>
                      {r.basis === "percent" ? (
                        <input
                          className="amount"
                          inputMode="decimal"
                          aria-label={`Rate (%), fee ${i + 1}`}
                          placeholder="e.g. 1.5"
                          value={r.rate}
                          onChange={(e) => set(r.key, { rate: e.target.value.replace(/[^\d.%]/g, "") })}
                          style={{ width: "100%", minWidth: 0 }}
                        />
                      ) : (
                        // A flat fee's percentage: worked out, never typed or saved.
                        <input
                          className="amount"
                          aria-label={`Calculated rate (%), fee ${i + 1}`}
                          readOnly
                          aria-readonly="true"
                          tabIndex={-1}
                          placeholder="—"
                          value={flatPercent(r.amount, principalValue) ? `${flatPercent(r.amount, principalValue)}%` : ""}
                          title={
                            principalValue > 0
                              ? `Amount ÷ ${indian(principalValue)} × 100`
                              : "Enter the principal first: the percentage is of it."
                          }
                          style={{ width: "100%", minWidth: 0 }}
                        />
                      )}
                    </td>
                  )}
                  <td style={cell}>
                    <input
                      className="amount"
                      inputMode="decimal"
                      aria-label={`Amount, fee ${i + 1}`}
                      placeholder={r.basis === "percent" ? "Rate × principal" : "e.g. 10,000 or 10K"}
                      value={r.amount}
                      readOnly={r.basis === "percent"}
                      style={{ width: "100%", minWidth: 0 }}
                      title={
                        r.basis === "percent"
                          ? principalValue > 0
                            ? `${r.rate || 0}% of ${indian(principalValue)}`
                            : "Enter the principal first"
                          : undefined
                      }
                      onChange={(e) => r.basis !== "percent" && set(r.key, { amount: e.target.value })}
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
                      style={{ width: "100%", minWidth: 0 }}
                      aria-label={`Date, fee ${i + 1}`}
                      min={range.from || undefined}
                      max={range.to || undefined}
                      value={r.date}
                      title={r.dateAuto && !r.dateManual ? "The start date, by default. Change it if the fee falls on another date." : undefined}
                      // The maker's own date: the start date no longer replaces it.
                      onChange={(e) => set(r.key, { date: e.target.value, dateAuto: false, dateManual: true })}
                    />
                  </td>
                </tr>
              ))
            ) : (
              <tr>
                <td style={cell} colSpan={showRate ? 6 : 5} className="muted">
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
              null,
              ...(showRate ? [null] : []),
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
/* `compact`: shorter rows, for a pop-up that shows the fees beside something else (the drawdown
   approval's remarks). */
/* `defaultDate`: the sanction's or drawdown's start date, shown for a fee saved without a date of
   its own (human, 2026-11-05: the fee date is the start date by default). */
export function FeeSummary({ fees, postedOn = "the deal", highlightTotals = false, compact = false, defaultDate = "" }) {
  const cell = compact ? compactCell : baseCell;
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
      className={"table-wrap" + (compact ? " fee-summary-compact" : "")}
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
                {isZero(f.amount) ? "" : paisa(f.amount)}
              </td>
              <td style={cell}>{shownDate(validDate(f.date) ? f.date : validDate(defaultDate) ? defaultDate : f.date)}</td>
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
/* An amount to the paisa, as the Total under it is: 500.00, 15,000.00. */
const paisa = (n) => new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(n) || 0);
const baseCell = { padding: "7px 8px", verticalAlign: "middle" };
const compactCell = { padding: "4px 8px", verticalAlign: "middle", fontSize: 12.5 };
const validDate = (iso) => /^\d{4}-\d{2}-\d{2}/.test(iso || "") && !/^0000/.test(iso);
/* "2026-10-14" → "14-10-2026". */
const shownDate = (iso) =>
  /^\d{4}-\d{2}-\d{2}/.test(iso || "")
    ? iso.slice(0, 10).split("-").reverse().join("-")
    : iso || "—";
