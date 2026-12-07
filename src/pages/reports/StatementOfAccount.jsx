/*
 * Statement of Account (Reports & audit, human 2026-11-19), after the reference statement:
 *
 *   Selection     the facility (its customer narrows the list) and the period
 *   Banner        the report, the facility and its customer, the period
 *   Base figures  sanctioned, disbursed, interest rate, tenure, repayment frequency (KPI strip)
 *   Transactions  every dated entry of the period: disbursement, dues, interest, charges, penal
 *                 interest, receipts. Each shows what it did to principal, interest, penal and
 *                 other charges, the total outstanding after it and how far that moved
 *                 (▲ the customer owes more, ▼ less), from the opening balance to the closing one
 *   Summaries     what is outstanding, what has been recovered, the key UTR / deal references
 *
 * The figures are services/account-statement.mjs's (GET /api/reports/statement); this file only
 * draws them. Amounts show in rupees, or in crores with the toggle; the CSV export is the table
 * as it stands in rupees.
 */
import React, { useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, CalendarDays, Clock, Coins, Download, FileText, Percent, Repeat, TrendingUp } from "lucide-react";
import { getAccountStatement } from "../../api/endpoints.js";
import { Button } from "../../components/Button.jsx";
import { Combo } from "../../components/Combo.jsx";
import { Panel } from "../../components/Panel.jsx";
import { Skeleton } from "../../components/Skeleton.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { download } from "../../utils/export.js";
import { statementFileName, statementPdf, tenureText } from "./statementPdf.js";
import { compact, date, localDay } from "../../utils/format.js";
import "../../styles/statement.css";

const unpadded = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");
/* Indian financial year start of a day: 1 April on or before it. */
const fyStart = (iso) => {
  const y = Number(iso.slice(0, 4)),
    m = Number(iso.slice(5, 7));
  return `${m >= 4 ? y : y - 1}-04-01`;
};
const initial = () => {
  const today = localDay();
  return { customer: "", sanction: "", from: fyStart(today), to: today };
};
const problemsOf = (f) => {
  const p = [];
  if (!f.sanction) p.push("Select the facility.");
  if (!f.from) p.push("From date is mandatory.");
  if (!f.to) p.push("To date is mandatory.");
  if (f.from && f.to && f.from > f.to) p.push("From date is after the To date.");
  return p;
};
const initialsOf = (name) =>
  String(name || "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");
/* Days in a period, both ends counted. */
const daysIn = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / 86400000) + 1;
const plural = (n, word) => `${n.toLocaleString("en-IN")} ${word}${n === 1 ? "" : "s"}`;
// compact() reads a zero as blank (utils/format.js); a statement says 0.00.
const rupee = (v) => `₹ ${v ? compact(v) : "0.00"}`;

/* The table's columns, in order; `group` heads those that share one. */
const COLUMNS = [
  ["due", "Due"],
  ["principalOpening", "Opening", "Principal"],
  ["disbursed", "Disbursed", "Principal"],
  ["principalRepaid", "Repaid", "Principal"],
  ["principal", "Closing", "Principal"],
  ["interestCharged", "Charged", "Interest"],
  ["interestRepaid", "Repaid", "Interest"],
  ["penalCharged", "Charged", "Penal interest"],
  ["penalRepaid", "Repaid", "Penal interest"],
  ["chargesCharged", "Charged", "Other charges"],
  ["chargesRepaid", "Repaid", "Other charges"],
];
const GROUPS = ["Principal", "Interest", "Penal interest", "Other charges"];
const KIND_LABEL = { disbursement: "Disbursement", principal: "Due", interest: "Interest", charge: "Charge", penal: "Penal", repayment: "Receipt" };

export function StatementOfAccount() {
  const { data } = useWorkspace();
  const [f, setF] = useState(initial);
  const [problems, setProblems] = useState([]);
  const [run, setRun] = useState({ loading: false, error: "", report: null });
  const [unit, setUnit] = useState("actual");
  const ticket = useRef(0);

  /* The facilities LAS holds that are sanctioned, with their customers. */
  const facilities = useMemo(
    () =>
      data.proposals
        .filter((p) => p.agreement && p.sanctionNo)
        .map((p) => {
          const partner = unpadded(p.partner);
          return {
            no: unpadded(p.sanctionNo),
            partner,
            name: data.customers.find((c) => unpadded(c.sapCustomer) === partner)?.name || p.partnerDesc || partner,
            // The day the facility starts: where its statement begins.
            start: /^\d{4}-\d{2}-\d{2}$/.test(p.startDate || "") ? p.startDate : "",
          };
        })
        .sort((a, b) => Number(a.no) - Number(b.no) || a.no.localeCompare(b.no)),
    [data.proposals, data.customers],
  );
  const customers = useMemo(() => [...new Map(facilities.map((x) => [x.partner, x.name]))].map(([no, name]) => ({ no, name })).sort((a, b) => a.name.localeCompare(b.name)), [facilities]);
  const choices = f.customer ? facilities.filter((x) => x.partner === f.customer) : facilities;
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const pickCustomer = (e) => {
    const customer = e.target.value;
    setF((x) => ({ ...x, customer, sanction: !customer || facilities.some((y) => y.no === x.sanction && y.partner === customer) ? x.sanction : "" }));
  };
  const pickFacility = (e) => {
    const sanction = e.target.value;
    const picked = facilities.find((y) => y.no === sanction);
    // The statement starts on the facility's start date (human, 2026-11-19); the date stays editable.
    setF((x) => ({ ...x, sanction, customer: picked?.partner || x.customer, from: picked?.start && (!x.to || picked.start <= x.to) ? picked.start : x.from }));
  };

  async function generate(e) {
    e.preventDefault();
    if (run.loading) return;
    const found = problemsOf(f);
    setProblems(found);
    if (found.length) return;
    const mine = ++ticket.current;
    setRun({ loading: true, error: "", report: null });
    try {
      const report = await getAccountStatement({ sanction: f.sanction, from: f.from, to: f.to });
      if (mine === ticket.current) setRun({ loading: false, error: "", report });
    } catch (err) {
      if (mine === ticket.current) setRun({ loading: false, error: err?.message || "The statement could not be read from SAP.", report: null });
    }
  }
  const reset = () => {
    ticket.current++;
    setF(initial());
    setProblems([]);
    setRun({ loading: false, error: "", report: null });
  };

  const r = run.report;
  /* Amounts: blank-dash for nothing, rupees with Indian grouping, or crores. */
  const amt = (v) =>
    !v
      ? "–"
      : unit === "crores"
        ? (v / 1e7).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 4 })
        : v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  /* The statement as a PDF, in the unit the table is showing. */
  const exportPdf = () => download(statementFileName(r), statementPdf(r, { unit }), "application/pdf");

  return (
    <div className="sa">
      <Panel title="Statement of Account" subtitle="Every due, receipt, charge and penal entry of a facility over a period, with the balance after each">
        <div className="dpd-body">
          <form className="dpd-criteria" onSubmit={generate} aria-label="Statement selection" noValidate>
            <label className="field" data-size="md">
              <span>Customer</span>
              <Combo
                label="Customer"
                value={f.customer}
                onChange={(v) => pickCustomer({ target: { value: v } })}
                options={[{ value: "", label: "All customers" }, ...customers.map((c) => ({ value: c.no, label: c.name }))]}
              />
            </label>
            <label className="field" data-size="md">
              <span>
                Facility<em> *</em>
              </span>
              <Combo
                label="Facility"
                value={f.sanction}
                onChange={(v) => pickFacility({ target: { value: v } })}
                invalid={problems.some((p) => /facility/i.test(p)) || undefined}
                placeholder="Select the facility"
                options={[{ value: "", label: "Select the facility" }, ...choices.map((x) => ({ value: x.no, label: `${x.no} – ${x.name}` }))]}
              />
            </label>
            <label className="field" data-size="sm">
              <span>
                From<em> *</em>
              </span>
              <input type="date" aria-label="From" value={f.from} onChange={set("from")} />
            </label>
            <label className="field" data-size="sm">
              <span>
                To<em> *</em>
              </span>
              <input type="date" aria-label="To" value={f.to} onChange={set("to")} />
            </label>
            <div className="dpd-run">
              <Button type="submit" small disabled={run.loading}>
                {run.loading ? "Generating…" : "Generate Statement"}
              </Button>
              <Button type="button" secondary small onClick={reset}>
                Reset
              </Button>
            </div>
          </form>
          {problems.length > 0 && (
            <ul className="dpd-problems" role="alert">
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </div>
      </Panel>

      {run.loading && (
        <Panel title="Statement">
          <Skeleton variant="table" rows={6} cols={8} label="Reading the facility's dues, charges and receipts from SAP" />
        </Panel>
      )}
      {run.error && (
        <p className="error" role="alert">
          {run.error}
        </p>
      )}
      {!r && !run.loading && !run.error && <p className="sa-hint">Select a facility and a period, then Generate Statement.</p>}

      {r && (
        <article className="sa-statement" aria-label="Statement of Account">
          <section className="sa-account" aria-label="Account">
            <div className="sa-who">
              <span className="sa-avatar" aria-hidden="true">
                {initialsOf(r.account.customerName)}
              </span>
              <div>
                <small>Customer</small>
                <strong>{r.account.customerName || "—"}</strong>
                {r.account.customerNo && <em>Customer No. {r.account.customerNo}</em>}
              </div>
            </div>
            <div className="sa-acct">
              <small>Loan Account No.</small>
              <strong className="sa-chip">{r.account.sanctionNo}</strong>
              <em>
                {r.account.drawdowns} {r.account.drawdowns === 1 ? "drawdown" : "drawdowns"} · {r.account.currency}
              </em>
            </div>
            <div className="sa-period">
              <small>Statement Period</small>
              <div className="sa-span">
                <span>{date(r.period.from)}</span>
                <i aria-hidden="true">
                  <b>{plural(daysIn(r.period.from, r.period.to), "day")}</b>
                </i>
                <span>{date(r.period.to)}</span>
              </div>
            </div>
          </section>

          <section className="sa-kpis" aria-label="Facility base figures">
            <Kpi icon={Coins} label="Sanctioned Amount" value={rupee(r.account.sanctioned)} />
            <Kpi icon={CalendarDays} label="Disbursed Amount" value={rupee(r.account.disbursed)} note={`${r.account.drawdowns} ${r.account.drawdowns === 1 ? "drawdown" : "drawdowns"}`} />
            <Kpi
              icon={Percent}
              label="Interest Rate (p.a.)"
              value={r.account.rate === null ? "—" : `${r.account.rate.toFixed(2)}%`}
              note={r.account.rateType ? `(${r.account.rateType}${r.account.rateMixed ? ", weighted average" : ""})` : ""}
              tone="blue"
            />
            <Kpi icon={Clock} label="Tenure" value={tenureText(r.account.tenureMonths)} note={r.account.endDate ? `Ends ${date(r.account.endDate)}` : ""} />
            <Kpi icon={Repeat} label="Repayment Frequency" value={r.account.repaymentFrequency || "—"} tone="green" />
          </section>

          <section className="sa-section" aria-labelledby="sa-tx">
            <div className="sa-section-head">
              <h3 id="sa-tx">
                <FileText size={18} aria-hidden="true" /> Transaction Summary
              </h3>
              <div className="sa-tools">
                <span className="ra-unit" role="group" aria-label="Amounts in">
                  <span>Amt:</span>
                  <button type="button" aria-pressed={unit === "actual"} className={unit === "actual" ? "active" : ""} onClick={() => setUnit("actual")}>
                    Actual
                  </button>
                  <button type="button" aria-pressed={unit === "crores"} className={unit === "crores" ? "active" : ""} onClick={() => setUnit("crores")}>
                    Crores
                  </button>
                </span>
                <Button type="button" secondary small onClick={exportPdf}>
                  <Download size={14} aria-hidden="true" /> Export PDF
                </Button>
              </div>
            </div>
            <div className="sa-scroll">
              <table className="sa-table">
                <thead>
                  <tr>
                    <th rowSpan={2}>Date</th>
                    <th rowSpan={2}>Particulars</th>
                    <th rowSpan={2}>Reference</th>
                    <th rowSpan={2} className="n">
                      Due
                    </th>
                    {GROUPS.map((g) => (
                      <th key={g} colSpan={COLUMNS.filter((c) => c[2] === g).length} className="grp">
                        {g} (₹{unit === "crores" ? " Cr" : ""})
                      </th>
                    ))}
                    <th rowSpan={2} className="n">
                      Total outstanding
                    </th>
                    <th rowSpan={2} className="n">
                      Movement
                    </th>
                  </tr>
                  <tr>
                    {COLUMNS.filter((c) => c[2]).map(([k, label]) => (
                      <th key={k} className="n sub">
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr className="open">
                    <td>{date(r.period.from)}</td>
                    <td>Opening balance</td>
                    <td />
                    {COLUMNS.map(([k]) => (
                      <td key={k} className="n">
                        {k === "principal" ? amt(r.opening.principal) : "–"}
                      </td>
                    ))}
                    <td className="n">{amt(r.opening.total)}</td>
                    <td className="n">–</td>
                  </tr>
                  {r.rows.map((x, i) => (
                    <tr key={i} className={`k-${x.kind}`}>
                      <td>{date(x.date)}</td>
                      <td>
                        <span className={`sa-kind k-${x.kind}`}>{KIND_LABEL[x.kind]}</span> {x.particulars}
                        {x.approximate && <abbr title="From SAP's allocation record: the date and receipt may be the latest one"> ~</abbr>}
                      </td>
                      <td className="ref">{x.reference}</td>
                      {COLUMNS.map(([k]) => (
                        <td key={k} className="n">
                          {amt(k === "principal" ? x.balance.principal : x[k])}
                        </td>
                      ))}
                      <td className="n strong">{amt(x.balance.total)}</td>
                      <td className={`n mv ${x.movement > 0 ? "up" : x.movement < 0 ? "down" : ""}`}>
                        {x.movement > 0 && <ArrowUp size={12} aria-label="up" />}
                        {x.movement < 0 && <ArrowDown size={12} aria-label="down" />}
                        {x.movement ? amt(Math.abs(x.movement)) : "–"}
                      </td>
                    </tr>
                  ))}
                  {!r.rows.length && (
                    <tr>
                      <td colSpan={COLUMNS.length + 5} className="empty">
                        No entries between {date(r.period.from)} and {date(r.period.to)}; the balance stayed at {amt(r.opening.total)}.
                      </td>
                    </tr>
                  )}
                  <tr className="close">
                    <td>{date(r.period.to)}</td>
                    <td>Closing balance</td>
                    <td />
                    {COLUMNS.map(([k]) => (
                      <td key={k} className="n">
                        {amt(k === "principal" ? r.closing.principal : k === "principalOpening" ? r.rows[0]?.principalOpening ?? r.opening.principal : r.totals[k])}
                      </td>
                    ))}
                    <td className="n">{amt(r.closing.total)}</td>
                    <td className={`n mv ${r.totals.movement > 0 ? "up" : r.totals.movement < 0 ? "down" : ""}`}>{r.totals.movement ? `${r.totals.movement > 0 ? "+" : "−"}${amt(Math.abs(r.totals.movement))}` : "–"}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <Notes notes={r.notes} />
          </section>

          <section className="sa-summaries" aria-label="Summaries">
            <SummaryCard title="Outstanding Summary" icon={TrendingUp}>
              <Line label="Closing Principal" value={r.summary.outstanding.principal} />
              <Line label="Normal Interest Outstanding" value={r.summary.outstanding.interest} />
              <Line label="Penal Interest Outstanding" value={r.summary.outstanding.penal} />
              <Line label="Other Charges Outstanding" value={r.summary.outstanding.charges} />
              <Line label="Total Outstanding" value={r.summary.outstanding.total} total="blue" />
            </SummaryCard>
            <SummaryCard title="Repayment Summary" icon={Repeat}>
              <Line label="Principal Repaid Till Date" value={r.summary.recovered.principal} />
              <Line label="Interest Recovered Till Date" value={r.summary.recovered.interest} />
              <Line label="Penal Interest Recovered Till Date" value={r.summary.recovered.penal} />
              <Line label="Other Charges Recovered Till Date" value={r.summary.recovered.charges} />
              <Line label="Total Recovered" value={r.summary.recovered.total} total="green" />
            </SummaryCard>
            <SummaryCard title="Key UTR / Invoice References" icon={FileText}>
              {r.references.length ? (
                <table className="sa-refs">
                  <thead>
                    <tr>
                      <th>Type</th>
                      <th>Reference No.</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.references.slice(0, 12).map((x) => (
                      <tr key={x.type + x.reference}>
                        <td>{x.type}</td>
                        <td>{x.reference}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="muted">No references in this period.</p>
              )}
            </SummaryCard>
          </section>
          <footer className="sa-foot">
            This statement is for information purposes only. Amounts are in Indian Rupees (₹), read from SAP{r.generatedAt ? ` at ${new Date(r.generatedAt).toLocaleTimeString("en-IN")}` : ""}. In case of any discrepancy, please contact your Relationship Manager.
          </footer>
        </article>
      )}
    </div>
  );

}

function Line({ label, value, total }) {
  return (
    <div className={`sa-line${total ? ` total ${total}` : ""}`}>
      <span>{label}</span>
      <b>{rupee(value)}</b>
    </div>
  );
}

function Kpi({ icon: Icon, label, value, note, tone = "" }) {
  return (
    <div className={`sa-kpi ${tone}`}>
      <i aria-hidden="true">
        <Icon size={22} />
      </i>
      <div>
        <small>{label}</small>
        <strong>{value}</strong>
        {note && <em>{note}</em>}
      </div>
    </div>
  );
}

function SummaryCard({ title, icon: Icon, children }) {
  return (
    <section className="sa-card">
      <h4>
        <Icon size={18} aria-hidden="true" /> {title}
      </h4>
      {children}
    </section>
  );
}

function Notes({ notes }) {
  const list = [notes.penal && `Penal interest: ${notes.penal}`, notes.approximate, notes.history].filter(Boolean);
  if (!list.length) return null;
  return (
    <ul className="sa-notes">
      {list.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
}
