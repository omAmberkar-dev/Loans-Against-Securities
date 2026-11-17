/*
 * The drawdown's Repayment Schedule tab (human, 2026-11-06; R004 ZFS_LMSDEMO_R004 is the
 * reference), worked out by src/utils/repaymentSchedule.js exactly as the server checks it:
 *
 *   Bullet        a line: the whole principal on the end date.
 *   Installment,  the schedule SAP will build (instalment, first due date, every row), read-only.
 *   EMI           EMI rows carry the interest estimate; SAP charges interest on its own day count.
 *   User Defined  the maker's own rows: Download Sample (R004's two columns), Upload (.xlsx or
 *                 .csv), then an editable grid (+ Row, Delete Marked) whose total must be the
 *                 drawdown amount; saved to ZFS_LAS_WEB_T018 with the drawdown.
 *
 * `ScheduleTable` is the read-only table, also used by the checker's view (DrawdownApproval.jsx).
 *
 * Above the principal, the interest the drawdown carries (human, 2026-11-11: "display the interest
 * details alongside the principal repayment structure"): rate, frequency, day count and the
 * interest due dates the frequency gives. No interest amount is worked out here: SAP charges it
 * on the deal (View Cashflow shows it once approved); only EMI's own estimate stays in its table.
 */
import React, { useRef, useState } from "react";
import { Plus, Trash2, Upload, Download } from "lucide-react";
import { Button } from "../../components/Button.jsx";
import { indian, parseAmount } from "../../utils/amount.js";
import { download } from "../../utils/export.js";
import { date, num } from "../../utils/format.js";
import { REPAYMENT, REPAY_FREQUENCY_MONTHS, checkSchedule, dueDates, plannedSchedule } from "../../utils/repaymentSchedule.js";
import { SAMPLE_SCHEDULE_FILE, readSheet, sampleScheduleXlsx, scheduleFromSheet } from "../../utils/xlsx.js";

const cell = { padding: "7px 8px", verticalAlign: "middle" };
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
let nextKey = 1;
const newEntry = (e = {}) => ({ key: `rs${nextKey++}`, dueDate: e.dueDate || "", principal: e.principal == null ? "" : String(e.principal), ...(e.dueDateText ? { dueDateText: e.dueDateText } : {}) });

/* A saved schedule ([{ dueDate, principal }]) → the grid's rows. */
export const scheduleEntries = (schedule) => (schedule || []).map((x) => newEntry({ dueDate: x.dueDate, principal: x.principal == null ? "" : indian(x.principal) }));
/* The grid's rows → what is sent: plain figures ("1,00,000" and "1L" become 100000). */
export const serializeSchedule = (entries) =>
  (entries || [])
    .filter((e) => e.dueDate || String(e.principal).trim())
    .map((e) => {
      const a = parseAmount(e.principal);
      return { dueDate: e.dueDate, principal: !a.error && a.value != null ? a.value : String(e.principal).trim() };
    });

/* What stops the drawdown being saved, for the popup's checks: "" when nothing does. */
export function scheduleProblem({ type, frequency, amount, rate, startDate, endDate, entries }) {
  if (type === REPAYMENT.userDefined) return checkSchedule(serializeSchedule(entries), { amount, startDate, endDate }).error || "";
  if (type === REPAYMENT.installment || type === REPAYMENT.emi)
    return frequency ? plannedSchedule({ type, frequency, amount, rate, startDate, endDate }).error || "" : "";
  return "";
}

/* The schedule's rows, read-only; `interest` adds the EMI's estimated interest column. */
export function ScheduleTable({ rows, interest = false, label = "Repayment schedule" }) {
  const total = rows.reduce((a, r) => a + Math.round((Number(r.principal) || 0) * 100), 0) / 100;
  const interestTotal = interest ? rows.reduce((a, r) => a + Math.round((Number(r.interest) || 0) * 100), 0) / 100 : 0;
  return (
    <div className="table-wrap" style={{ border: "1px solid var(--line)", borderRadius: 6, maxHeight: 320, overflowY: "auto" }}>
      <table style={{ width: "100%" }} aria-label={label}>
        <thead>
          <tr>
            <th style={{ ...cell, width: 48 }} className="numeric">#</th>
            <th style={cell}>Due Date</th>
            <th style={cell} className="numeric">Outstanding Before (₹)</th>
            <th style={cell} className="numeric">Principal (₹)</th>
            {interest && <th style={cell} className="numeric" data-tip="An estimate: SAP charges interest on its own day count">Interest, est. (₹)</th>}
            {interest && <th style={cell} className="numeric">Instalment (₹)</th>}
            <th style={cell} className="numeric">Outstanding After (₹)</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.seq}>
              <td style={cell} className="numeric">{r.seq}</td>
              <td style={cell}>{date(r.dueDate)}</td>
              <td style={cell} className="numeric">{num(r.outBefore)}</td>
              <td style={cell} className="numeric">{num(r.principal)}</td>
              {interest && <td style={cell} className="numeric">{num(r.interest)}</td>}
              {interest && <td style={cell} className="numeric">{num((Number(r.principal) || 0) + (Number(r.interest) || 0))}</td>}
              <td style={cell} className="numeric">{num(r.outAfter)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td style={cell} colSpan={3}>
              <b>{rows.length} instalment{rows.length === 1 ? "" : "s"}</b>
            </td>
            <td style={cell} className="numeric"><b>{num(total)}</b></td>
            {interest && <td style={cell} className="numeric"><b>{num(interestTotal)}</b></td>}
            {interest && <td style={cell} className="numeric"><b>{num(total + interestTotal)}</b></td>}
            <td style={cell} />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/* The interest due dates an interest frequency gives between the start and end dates: every
   `months` from the start, the end date last; "End of Term" the end date alone. [] without dates
   or a frequency LAS has no months for. */
export function interestDueDates(frequency, startDate, endDate) {
  const iso = /^\d{4}-\d{2}-\d{2}$/;
  if (!iso.test(startDate || "") || !iso.test(endDate || "") || endDate <= startDate) return [];
  if (frequency === "End of Term") return [endDate];
  const months = REPAY_FREQUENCY_MONTHS[frequency];
  return months ? dueDates(startDate, endDate, months) : [];
}

/* The interest the drawdown carries, shown with its principal structure. `interest`: { rate (a
   year, %), frequency ("Monthly"), calcMethod ("ACT/365"), category ("Fixed") }. */
export function InterestDetails({ interest, startDate, endDate, emi = false }) {
  if (!interest) return null;
  const { rate, frequency, calcMethod, category } = interest;
  const dates = interestDueDates(frequency, startDate, endDate);
  const shown = (v) => (v === "" || v == null ? "—" : v);
  return (
    <section className="interest-details" aria-label="Interest details">
      <h4>Interest</h4>
      <dl>
        <div>
          <dt>Interest Rate</dt>
          <dd>{rate > 0 ? `${rate}% a year` : "—"}</dd>
        </div>
        <div>
          <dt>Interest Frequency</dt>
          <dd>{shown(frequency)}</dd>
        </div>
        {category && (
          <div>
            <dt>Interest Category</dt>
            <dd>{category}</dd>
          </div>
        )}
        <div>
          <dt>Calc. Method</dt>
          <dd>{shown(calcMethod)}</dd>
        </div>
        <div className="interest-wide">
          <dt>Interest Due Dates</dt>
          <dd>
            {dates.length
              ? `${dates.length} · first ${date(dates[0])}${dates.length > 1 ? ` · last ${date(dates.at(-1))}` : ""}`
              : "—"}
          </dd>
        </div>
        <div className="interest-wide">
          <dt>Interest Amount</dt>
          <dd>{emi ? "In each EMI below (an estimate); SAP charges the exact interest" : "Charged by SAP on the deal; shown in View Cashflow once approved"}</dd>
        </div>
      </dl>
      {dates.length > 1 && (
        <details>
          <summary>Interest due dates ({dates.length})</summary>
          <ol className="interest-dates">
            {dates.map((d) => (
              <li key={d}>{date(d)}</li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );
}

/* The tab's content for the type chosen, under the drawdown's interest details (`interest`, see
   InterestDetails). `entries`/`onChange`: the User Defined grid's rows. */
export function RepaymentScheduleEditor(props) {
  const { interest, startDate, endDate, type } = props;
  return (
    <>
      <InterestDetails interest={interest} startDate={startDate} endDate={endDate} emi={type === REPAYMENT.emi} />
      {interest && <h4 className="principal-heading">Principal</h4>}
      <PrincipalSchedule {...props} />
    </>
  );
}

function PrincipalSchedule({ type, frequency, amount, rate, startDate, endDate, entries, onChange, error, readOnly = false }) {
  const latest = useRef(entries);
  latest.current = entries;
  const change = (next) => {
    latest.current = next;
    onChange(next);
  };
  const [marked, setMarked] = useState([]);
  const [upload, setUpload] = useState({ busy: false, note: "", error: "" });
  const fileInput = useRef(null);

  if (!type) return <p className="muted">Choose the Principal Repayment Type on Basic Details first.</p>;
  if (type === REPAYMENT.bullet)
    return <p className="muted">Bullet: the whole principal{amount > 0 ? ` of ${indian(amount)}` : ""} is repaid on the end date{endDate ? `, ${date(endDate)}` : ""}. There is no instalment schedule.</p>;

  if (type === REPAYMENT.installment || type === REPAYMENT.emi) {
    if (!frequency) return <p className="muted">Choose the Principal Repayment Frequency on Basic Details to see the schedule.</p>;
    const plan = plannedSchedule({ type, frequency, amount, rate, startDate, endDate });
    if (plan.error) return <p className="ld-err" role="alert">{plan.error}</p>;
    return (
      <>
        <p className="muted" style={{ marginTop: 0 }}>
          {type === REPAYMENT.emi ? "EMI" : "Instalment of principal"} <b>{indian(plan.instalment)}</b>, {frequency.toLowerCase()}, first due{" "}
          <b>{date(plan.firstDueDate)}</b>, {plan.rows.length} instalments; the last one takes the rounding. SAP builds this schedule on the deal
          {type === REPAYMENT.emi ? ", and charges interest on its own day count" : ""}.
        </p>
        <ScheduleTable rows={plan.rows} interest={type === REPAYMENT.emi} />
      </>
    );
  }

  // User Defined.
  if (readOnly) {
    // The rows as SAP holds them, balances worked out, never hidden for not matching a rule.
    const saved = checkSchedule(serializeSchedule(entries), {});
    if (!entries.length) return <p className="muted">No schedule is saved for this drawdown in SAP (ZFS_LAS_WEB_T018).</p>;
    const total = serializeSchedule(entries).reduce((a, e) => a + Math.round((Number(e.principal) || 0) * 100), 0) / 100;
    return (
      <>
        {amount > 0 && Math.round(total * 100) !== Math.round(amount * 100) && (
          <p className="ld-err" role="alert">The schedule totals {indian(total)}, not the drawdown amount {indian(amount)}: SAP will refuse the deal.</p>
        )}
        {saved.rows ? <ScheduleTable rows={saved.rows} /> : <p className="ld-err">{saved.error}</p>}
      </>
    );
  }
  const checked = checkSchedule(serializeSchedule(entries), { amount, startDate, endDate });
  const entered = serializeSchedule(entries).reduce((a, e) => a + Math.round((Number(e.principal) || 0) * 100), 0) / 100;

  async function pickFile(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUpload({ busy: true, note: "", error: "" });
    try {
      const { entries: read, unreadable } = scheduleFromSheet(await readSheet(file));
      if (!read.length) throw new Error("The file has no rows under its Due Date and Principal Amount columns.");
      change(read.map(newEntry));
      setMarked([]);
      setUpload({
        busy: false,
        note: `${read.length} row${read.length === 1 ? "" : "s"} read from ${file.name}.${unreadable ? ` ${unreadable} due date${unreadable === 1 ? "" : "s"} could not be read: correct them below.` : ""}`,
        error: "",
      });
    } catch (x) {
      setUpload({ busy: false, note: "", error: `${file.name} could not be read: ${x.message}` });
    }
  }
  const set = (key, patch) => change(latest.current.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const toggle = (key) => setMarked((m) => (m.includes(key) ? m.filter((k) => k !== key) : [...m, key]));

  return (
    <div>
      <div style={{ display: "flex", gap: 8, marginBottom: 10, flexWrap: "wrap", alignItems: "center" }}>
        <Button type="button" secondary small tip="R004's format: Due Date (dd-mm-yyyy) and Principal Amount" onClick={() => download(SAMPLE_SCHEDULE_FILE, sampleScheduleXlsx(), XLSX_TYPE)}>
          <Download size={15} />
          Download Sample
        </Button>
        <Button type="button" secondary small disabled={upload.busy} aria-busy={upload.busy || undefined} onClick={() => fileInput.current?.click()}>
          <Upload size={15} />
          {upload.busy ? "Reading…" : "Upload Schedule"}
        </Button>
        <input ref={fileInput} type="file" accept=".xlsx,.csv" hidden aria-label="Upload repayment schedule file" onChange={pickFile} />
        <span className="muted">Upload an .xlsx or .csv, or enter the rows below.</span>
      </div>
      {upload.note && <p className="muted" role="status">{upload.note}</p>}
      {upload.error && <p className="ld-err" role="alert">{upload.error}</p>}
      <div className="table-wrap" style={{ border: "1px solid var(--line)", borderRadius: 6, overflowX: "hidden", maxHeight: 320, overflowY: "auto" }}>
        <table style={{ tableLayout: "fixed", width: "100%", minWidth: 0 }} aria-label="User Defined repayment schedule">
          <thead>
            <tr>
              <th style={{ ...cell, width: 34 }} />
              <th style={{ ...cell, width: 48 }} className="numeric">#</th>
              <th style={cell}>Due Date *</th>
              <th style={cell} className="numeric" data-tip="Type 1,00,000, 1L or 1Cr.">Principal Amount (₹) *</th>
            </tr>
          </thead>
          <tbody>
            {entries.length ? (
              entries.map((r, i) => (
                <tr key={r.key}>
                  <td style={cell}>
                    <input type="checkbox" aria-label={`Mark instalment ${i + 1}`} checked={marked.includes(r.key)} onChange={() => toggle(r.key)} />
                  </td>
                  <td style={cell} className="numeric">{i + 1}</td>
                  <td style={cell}>
                    <input
                      type="date"
                      style={{ width: "100%", minWidth: 0 }}
                      aria-label={`Due date, instalment ${i + 1}`}
                      value={r.dueDate}
                      min={startDate || undefined}
                      max={endDate || undefined}
                      title={r.dueDateText && !r.dueDate ? `The file had "${r.dueDateText}"` : undefined}
                      onChange={(e) => set(r.key, { dueDate: e.target.value, dueDateText: "" })}
                    />
                  </td>
                  <td style={cell}>
                    <input
                      className="amount"
                      inputMode="decimal"
                      style={{ width: "100%", minWidth: 0 }}
                      aria-label={`Principal amount, instalment ${i + 1}`}
                      placeholder="e.g. 1,00,000 or 1L"
                      value={r.principal}
                      onChange={(e) => set(r.key, { principal: e.target.value })}
                      onBlur={() => {
                        const a = parseAmount(r.principal);
                        if (!a.error && a.value != null) set(r.key, { principal: indian(a.value) });
                      }}
                    />
                  </td>
                </tr>
              ))
            ) : (
              <tr>
                <td style={cell} colSpan={4} className="muted">
                  No instalments yet. Upload a file or use + Row.
                </td>
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr>
              <td style={cell} colSpan={3}>
                <b>Total</b> {amount > 0 && <span className="muted">of {indian(amount)}</span>}
              </td>
              <td style={cell} className="numeric">
                <b>{indian(entered)}</b>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 10, flexWrap: "wrap" }}>
        <Button type="button" secondary small onClick={() => change([...latest.current, newEntry()])}>
          <Plus size={15} />
          Row
        </Button>
        <Button
          type="button"
          secondary
          small
          disabled={!marked.length}
          onClick={() => {
            change(latest.current.filter((r) => !marked.includes(r.key)));
            setMarked([]);
          }}
        >
          <Trash2 size={15} />
          Delete Marked
        </Button>
      </div>
      {(error || (entries.length > 0 && checked.error)) && (
        <p className="ld-err" role="alert" style={{ marginTop: 8 }}>
          {error || checked.error}
        </p>
      )}
      {checked.rows && (
        <>
          <h4 style={{ margin: "14px 0 6px" }}>Schedule as it will be saved</h4>
          <ScheduleTable rows={checked.rows} label="User Defined schedule preview" />
        </>
      )}
    </div>
  );
}
