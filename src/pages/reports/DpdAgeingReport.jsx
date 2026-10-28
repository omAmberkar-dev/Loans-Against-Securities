/*
 * DPD / Ageing Report (Reports & audit), human 2026-10-15: the SAP prototype ZFS_LMSDEMO_R009
 * and its screen ("DPD HTML", ZFS_DPDAGEINGREPORT) in LAS, on one screen, its sections one
 * under another (human, 2026-10-15: no tabs). Before a report there is only the selection and
 * a note under it; once one is generated, a dashboard in this order (human, 2026-10-16:
 * selection, KPI cards, the detailed table, then the charts):
 *
 *   Selection Criteria  Basic: Key Date (required; no later than today, as the reference's
 *                       date picker). Optional: Customer No. and Disbursement No., one each,
 *                       side by side, blank for all. Run Options: Generate Report and
 *                       Reset.
 *   Report Summary      the report's scope and the KPI cards in one compact row: the totals
 *                       of the server's analysis (disbursements, outstanding and overdue
 *                       amounts, the disbursements overdue and the highest DPD). The run's
 *                       messages and a checker's Update are here.
 *   Generated Report    GET /api/reports/dpd (server/services/dpd-report.mjs), the web
 *                       counterpart of the reference's sapevent dpd_generate: one row per
 *                       disbursement with DPD, asset classification, outstanding principal,
 *                       overdue principal and overdue interest, compact and scrolling in its
 *                       own box. Sortable columns (ascending, descending, off), the record
 *                       count, and the reference's hotspots: the Customer No. opens the
 *                       customer, the Disbursement No. its drawdown, where LAS holds them.
 *   Analysis            as of the key date, from the same rows (DpdCharts.jsx): the DPD bucket
 *                       comparison, the ageing distribution, the loan distribution by
 *                       customer, and the classification table with the exact figures. A
 *                       bucket or a customer filters the report table to it, as in the
 *                       reference; the chip above the table clears it.
 *   Overall Portfolio   the reference's all-time insights, from the results its final runs
 *   Insights            saved (ZFS_LMSDEMO_T012 / T013): LAS can neither read nor write those,
 *                       so the section says so and shows no figures.
 *
 * Every report is a test run: it reads SAP and saves nothing. The prototype's final run saves
 * the classification in SAP, which LAS cannot do, so the screen has no Test Run box (human,
 * 2026-10-26) and always asks for testRun=true, the only run the server accepts.
 * Update is a checker's refresh of the report on screen (Reports & audit is shared by makers
 * and checkers; only a checker sees it): the same request again, with the selection that
 * produced the report. Reset clears the selection to the prototype's (no key date), the
 * report and its messages.
 *
 * Amounts are shown as SAP holds them, in their currency (INR today, as SAP leaves Zcurr
 * blank and LAS posts in INR), with Indian grouping. A report holding more than one currency
 * lists each row's currency and shows no totals or charts: there is no approved conversion.
 */
import React, { useRef, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import { getDpdReport } from "../../api/endpoints.js";
import { Button } from "../../components/Button.jsx";
import { Loader } from "../../components/Loader.jsx";
import { Table } from "../../components/Table.jsx";
import { Panel } from "../../components/Panel.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { date, num } from "../../utils/format.js";
import {
  AgeingDonut,
  BucketChart,
  CustomerChart,
  UNCLASSIFIED,
} from "./DpdCharts.jsx";

/* The viewer's calendar date (not UTC's, which is still yesterday until 05:30 in India). */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
/* The prototype's starting selection: no key date. */
const initial = () => ({ keyDate: "", customer: "", disbursement: "" });
/* What the server is asked for: the selection, trimmed. The numbers are kept as typed, leading zeros and all. */
// Always a test run (see the header): GET /api/reports/dpd refuses any other.
const queryOf = (f) => ({
  keyDate: f.keyDate,
  customer: f.customer.trim(),
  disbursement: f.disbursement.trim(),
  testRun: true,
});
const sameQuery = (a, b) =>
  !!a && !!b && Object.keys(a).every((k) => a[k] === b[k]);
/* The time of day a report was read from SAP, as the operator reads it. */
const clock = (iso) =>
  iso
    ? new Date(iso).toLocaleTimeString("en-IN", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      })
    : "";
const tone = (c) =>
  /^Standard$/i.test(c)
    ? "green"
    : /^SMA/i.test(c)
      ? "amber"
      : /NPA|Sub|Doubt|Loss/i.test(c)
        ? "red"
        : "blue";
/* How a currency is named in headers: ₹ for INR, otherwise its code. */
const symbol = (c) => (c === "INR" ? "₹" : c);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const unpadded = (v) =>
  String(v ?? "")
    .trim()
    .replace(/^0+(?=\d)/, "");
const classOf = (row) => row.classification || UNCLASSIFIED;
/* The report's columns: key, header, how they sort (text, or as numbers). */
const COLUMNS = [
  ["customerNo", "Customer No.", "text"],
  ["customerName", "Customer Name", "text"],
  ["disbursementNo", "Disbursement No.", "text"],
  ["dpd", "DPD", "num"],
  ["classification", "Asset Classification", "text"],
  ["principal", "Outstanding Principal", "num"],
  ["overduePrincipal", "Overdue Principal", "num"],
  ["interest", "Overdue Interest", "num"],
];

/* What is wrong with the selection, or [] (the server checks the same). */
export function selectionProblems(f) {
  const problems = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.keyDate || ""))
    problems.push("Key Date is mandatory.");
  else if (f.keyDate > today())
    problems.push("Key Date cannot be later than today.");
  if (f.customer.trim() && !/^[A-Za-z0-9]{1,10}$/.test(f.customer.trim()))
    problems.push("Customer No. must be letters and digits only, at most 10.");
  if (
    f.disbursement.trim() &&
    !/^[A-Za-z0-9]{1,13}$/.test(f.disbursement.trim())
  )
    problems.push(
      "Disbursement No. must be letters and digits only, at most 13.",
    );
  return problems;
}

export function DpdAgeingReport() {
  const { checker, data, setModal } = useWorkspace();
  const [f, setF] = useState(initial);
  const [problems, setProblems] = useState([]);
  // `query`: the selection that produced `report`, which an Update asks for again.
  const [run, setRun] = useState({
    loading: false,
    error: "",
    report: null,
    query: null,
  });
  // An Update in flight, and what the last Generate or Update said ({ ok, text }).
  const [updating, setUpdating] = useState(false);
  const [notice, setNotice] = useState(null);
  // The report table's own state: its sort, and the chart filter (a classification, a customer).
  const [pick, setPick] = useState({ classification: "", customer: "" });
  // The request in flight: a second Generate or Update before it answers sends nothing; a Reset meanwhile drops its answer.
  const pending = useRef(0);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  async function generate(e) {
    e.preventDefault();
    if (run.loading || updating) return;
    const found = selectionProblems(f);
    setProblems(found);
    if (found.length) return;
    const ticket = ++pending.current;
    const query = queryOf(f);
    setNotice(null);
    setPick({ classification: "", customer: "" });
    setRun({ loading: true, error: "", report: null, query: null });
    try {
      const report = await getDpdReport(query);
      if (ticket !== pending.current) return;
      setRun({ loading: false, error: "", report, query });
      if (report.rows.length)
        setNotice({
          ok: true,
          text: `Test run successful: ${plural(report.rows.length, "record")} as of ${date(report.keyDate)}. Nothing was saved.`,
        });
    } catch (x) {
      if (ticket === pending.current)
        setRun({ loading: false, error: x.message, report: null, query: null });
    }
  }
  /* A checker's Update: the report on screen read again from SAP with its own selection.
     On failure the report already shown stays, and the message says it was not updated. */
  async function update() {
    if (run.loading || updating || !run.query) return;
    const ticket = ++pending.current;
    setUpdating(true);
    setNotice(null);
    try {
      const report = await getDpdReport(run.query);
      if (ticket !== pending.current) return;
      setRun((x) => ({ ...x, report }));
      setNotice({
        ok: true,
        text: `Report updated with the latest loan data from SAP${report.generatedAt ? ` at ${clock(report.generatedAt)}` : ""}.`,
      });
    } catch (x) {
      if (ticket === pending.current)
        setNotice({
          ok: false,
          text: `The report could not be updated: ${String(x.message).replace(/\.$/, "")}. The figures shown are from the previous run.`,
        });
    } finally {
      if (ticket === pending.current) setUpdating(false);
    }
  }
  function reset() {
    pending.current++;
    setF(initial());
    setProblems([]);
    setUpdating(false);
    setNotice(null);
    setPick({ classification: "", customer: "" });
    setRun({ loading: false, error: "", report: null, query: null });
  }
  /* A chart bar: filter the table to it, or clear that filter when it is the one in force. */
  const pickBy = (kind) => (id) =>
    setPick((p) => ({ ...p, [kind]: p[kind] === id ? "" : id }));
  /* The reference's hotspots: the customer and the drawdown, where LAS holds them. */
  const customerOf = (no) =>
    data.customers.find(
      (c) => c.sapCustomer && unpadded(c.sapCustomer) === unpadded(no),
    );
  const drawdownOf = (no) =>
    data.requests.find(
      (q) =>
        q.type === "Drawdown" &&
        q.sapInstrument?.number &&
        unpadded(q.sapInstrument.number) === unpadded(no),
    );

  const r = run.report;
  const currencies = r?.currencies?.length ? r.currencies : ["INR"];
  const mixed = currencies.length > 1;
  const unit = mixed ? "" : symbol(currencies[0]);
  const head = (label, kind) =>
    mixed || kind === "text" || label === "DPD" ? label : `${label} (${unit})`;
  // The selection was changed after the report was generated: say the report is of the old one.
  const stale = r && !sameQuery(queryOf(f), run.query);
  const t = r?.analysis.total;
  // The KPI cards: the server's totals of the report, never the filtered table's.
  const facts = t
    ? [
        ["Total Disbursements", t.accounts],
        [`Total Outstanding Principal (${unit})`, num(t.principal)],
        [`Total Overdue Principal (${unit})`, num(t.overduePrincipal)],
        [`Total Overdue Interest (${unit})`, num(t.interest)],
        [`Total Overdue Amount (${unit})`, num(t.overdueAmount)],
        t.overdueAccounts != null && [
          "Overdue Disbursements",
          t.overdueAccounts,
        ],
        t.maxDpd != null && ["Highest DPD", t.maxDpd],
      ].filter(Boolean)
    : [];
  const scope =
    run.query &&
    [
      run.query.customer && `Customer No. ${run.query.customer}`,
      run.query.disbursement && `Disbursement No. ${run.query.disbursement}`,
    ].filter(Boolean);
  const filtered = r
    ? r.rows.filter(
        (row) =>
          (!pick.classification || classOf(row) === pick.classification) &&
          (!pick.customer || row.customerNo === pick.customer),
      )
    : [];
  const picked = [
    pick.classification,
    pick.customer &&
      (r?.rows.find((row) => row.customerNo === pick.customer)?.customerName ||
        `Customer No. ${pick.customer}`),
  ].filter(Boolean);
  // Until there is a report, one panel under the selection says why there is none.
  const waiting = run.loading ? (
    <p className="panel-note dpd-body">
      <Loader label="Loading" /> Reading the disbursements' dues from SAP…
    </p>
  ) : run.error ? (
    <div className="dpd-body">
      <p className="error" role="alert">
        The report could not be generated: {run.error}
      </p>
    </div>
  ) : (
    <div className="dpd-body dpd-empty-state">
      <strong>No Report Generated</strong>
      <span>Select the Key Date above, then Generate Report.</span>
    </div>
  );

  return (
    <div className="dpd">
      <div>
        <Panel
          title="DPD / Ageing Report"
          subtitle="Days past due and asset classification of every disbursement as of the key date, from SAP"
        >
          <div className="dpd-body">
            <form
              className="dpd-criteria"
              onSubmit={generate}
              aria-label="DPD report selection"
              noValidate
            >
              <fieldset className="dpd-basic">
                <legend>Basic Selection</legend>
                <label className="field">
                  <span>
                    Key Date<em> *</em>
                  </span>
                  <input
                    type="date"
                    aria-label="Key Date"
                    max={today()}
                    value={f.keyDate}
                    onChange={set("keyDate")}
                    aria-invalid={
                      problems.some((p) => /^Key Date/.test(p)) || undefined
                    }
                  />
                </label>
              </fieldset>
              <fieldset className="dpd-optional">
                <legend>Optional Selection</legend>
                <div className="dpd-pair">
                  <label className="field">
                    <span>Customer No.</span>
                    <input
                      aria-label="Customer No."
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={10}
                      placeholder="All customers"
                      value={f.customer}
                      onChange={set("customer")}
                      aria-invalid={
                        problems.some((p) => /^Customer No\./.test(p)) ||
                        undefined
                      }
                    />
                  </label>
                  <label className="field">
                    <span>Disbursement No.</span>
                    <input
                      aria-label="Disbursement No."
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={13}
                      placeholder="All disbursements"
                      value={f.disbursement}
                      onChange={set("disbursement")}
                      aria-invalid={
                        problems.some((p) => /^Disbursement No\./.test(p)) ||
                        undefined
                      }
                    />
                  </label>
                </div>
              </fieldset>
              <fieldset className="dpd-run">
                <legend>Run Options</legend>
                <div className="dpd-actions">
                  <Button type="submit" disabled={run.loading || updating}>
                    {run.loading ? (
                      <>
                        <Loader label="Generating" /> Generating…
                      </>
                    ) : (
                      "Generate Report"
                    )}
                  </Button>
                  <Button type="button" secondary onClick={reset}>
                    Reset
                  </Button>
                </div>
              </fieldset>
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
      </div>

      {!r ? (
        <div className="dpd-results">
          <Panel title="Generated Report">{waiting}</Panel>
        </div>
      ) : (
        <>
          <div className="dpd-results" aria-busy={updating || undefined}>
            <Panel
              title="Report Summary"
              subtitle={`Key Date ${date(r.keyDate)} · ${scope.length ? scope.join(" · ") : "All customers and disbursements"} · ${r.testRun ? "Test run" : "Final run"}, nothing saved${mixed ? "" : ` · amounts in ${unit}`}${r.generatedAt ? ` · read from SAP at ${clock(r.generatedAt)}` : ""}`}
              action={
                checker && (
                  <Button
                    type="button"
                    className="button secondary small dpd-update"
                    onClick={update}
                    disabled={updating}
                    tip="Read this report again from SAP, with the same selection"
                  >
                    {updating ? (
                      <>
                        <Loader label="Updating" /> Updating…
                      </>
                    ) : (
                      <>
                        <RefreshCw size={14} aria-hidden="true" /> Update
                      </>
                    )}
                  </Button>
                )
              }
            >
              <div className="dpd-body">
                {stale && (
                  <p
                    className="notice amber dpd-notice dpd-stale"
                    role="status"
                  >
                    The selection has changed since this report was generated.
                    Generate Report above to see it for the new selection.
                  </p>
                )}
                {notice &&
                  (notice.ok ? (
                    <p className="notice info dpd-notice" role="status">
                      {notice.text}
                    </p>
                  ) : (
                    <p className="error dpd-notice" role="alert">
                      {notice.text}
                    </p>
                  ))}
                {mixed ? (
                  <p className="notice amber dpd-notice" role="status">
                    The report holds amounts in {currencies.join(", ")}. Table
                    totals are shown separately for each currency. Combined
                    summary figures and charts need an approved conversion.
                  </p>
                ) : (
                  <dl className="dpd-facts">
                    {facts.map(([label, value]) => (
                      <div key={label}>
                        <dt>{label}</dt>
                        <dd title={String(value)}>{value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
            </Panel>
          </div>

          <div className="dpd-results" aria-busy={updating || undefined}>
            <Panel
              title="Generated Report"
              subtitle={`Every disbursement in the report as of ${date(r.keyDate)}${mixed ? "" : ` · amounts in ${unit}`} · click a column header to sort`}
            >
              <div className="dpd-body">
                {r.rows.length ? (
                  <>
                    <div className="dpd-tablebar">
                      <span className="dpd-count">
                        {picked.length
                          ? `${filtered.length} of ${plural(r.rows.length, "record")}`
                          : plural(r.rows.length, "record")}
                      </span>
                      {picked.length > 0 && (
                        <span className="dpd-chip">
                          Filtered: {picked.join(", ")}
                          <button
                            type="button"
                            aria-label="Clear the chart filter"
                            onClick={() =>
                              setPick({ classification: "", customer: "" })
                            }
                          >
                            <X size={12} aria-hidden="true" />
                          </button>
                        </span>
                      )}
                    </div>
                    <Table
                      name="DPD report"
                      layoutId="dpd-ageing"
                      cycleSort
                      rows={filtered}
                      tableClassName="dpd-table"
                      initialPageSize={20}
                      cols={[
                        {
                          key: "customerNo",
                          label: "Customer No.",
                          keep: true,
                          render: (row) => {
                            const customer = customerOf(row.customerNo);
                            return customer ? (
                              <button
                                type="button"
                                className="dpd-hotspot"
                                title="Open the customer"
                                onClick={() =>
                                  setModal({
                                    type: "customer",
                                    id: customer.id,
                                  })
                                }
                              >
                                {row.customerNo}
                              </button>
                            ) : (
                              row.customerNo
                            );
                          },
                        },
                        {
                          key: "customerName",
                          label: "Customer Name",
                          render: (r) => r.customerName || "—",
                        },
                        {
                          key: "disbursementNo",
                          label: "Disbursement No.",
                          keep: true,
                          render: (row) => {
                            const drawdown = drawdownOf(row.disbursementNo);
                            return drawdown ? (
                              <button
                                type="button"
                                className="dpd-hotspot"
                                title="Open the drawdown"
                                onClick={() =>
                                  setModal({ type: "request", id: drawdown.id })
                                }
                              >
                                {row.disbursementNo}
                              </button>
                            ) : (
                              row.disbursementNo
                            );
                          },
                        },
                        {
                          key: "dpd",
                          label: "DPD",
                          numeric: true,
                          amount: false,
                        },
                        {
                          key: "classification",
                          label: "Asset Classification",
                          export: classOf,
                          render: (row) => (
                            <span className={"dpd-class " + tone(classOf(row))}>
                              {classOf(row)}
                            </span>
                          ),
                        },
                        ...(mixed
                          ? [{ key: "currency", label: "Currency" }]
                          : []),
                        {
                          key: "principal",
                          label: head("Outstanding Principal", "num"),
                          amount: true,
                          render: (row) => num(row.principal),
                        },
                        {
                          key: "overduePrincipal",
                          label: head("Overdue Principal", "num"),
                          amount: true,
                          render: (row) => num(row.overduePrincipal),
                        },
                        {
                          key: "interest",
                          label: head("Overdue Interest", "num"),
                          amount: true,
                          render: (row) => num(row.interest),
                        },
                      ]}
                    />
                  </>
                ) : (
                  <div className="dpd-empty-state" role="status">
                    <strong>No Data Found</strong>
                    <span>
                      No disbursements match the selection on this key date.
                    </span>
                  </div>
                )}
                <p className="panel-note dpd-note">
                  Overdue amounts are what was due before the key date and still
                  unpaid on it; a due on the key date itself is not yet overdue.
                  Outstanding Principal is all principal unpaid on the key date.
                  A payment counts from its receipt date in SAP.
                </p>
              </div>
            </Panel>
          </div>

          {!mixed && (
            <div className="dpd-results" aria-busy={updating || undefined}>
              <Panel
                title={`Analysis (As of ${date(r.keyDate)})`}
                subtitle={
                  `For the generated report: ${plural(r.rows.length, "disbursement")} · amounts in ${unit}` +
                  (r.policy?.source
                    ? ` · Classification: ${r.policy.source}`
                    : "")
                }
              >
                <div className="dpd-body">
                  {picked.length > 0 && (
                    <p className="notice info dpd-notice" role="status">
                      The report table above is filtered to {picked.join(", ")}.
                      Click the bucket or customer again, or the chip above the
                      table, to clear it.
                    </p>
                  )}
                  <div className="dpd-charts">
                    <BucketChart
                      byClass={r.analysis.byClass}
                      unit={unit}
                      active={pick.classification}
                      onPick={pickBy("classification")}
                    />
                    <AgeingDonut
                      byClass={r.analysis.byClass}
                      unit={unit}
                      active={pick.classification}
                      onPick={pickBy("classification")}
                    />
                  </div>
                  <div className="dpd-charts wide-right">
                    <CustomerChart
                      rows={r.rows}
                      unit={unit}
                      active={pick.customer}
                      onPick={pickBy("customer")}
                    />
                    <div className="dpd-chart-card dpd-summary-card">
                      <header className="dpd-chart-head">
                        <div>
                          <h4>Classification Summary</h4>
                          <p>The exact figures of every bucket, in {unit}</p>
                        </div>
                      </header>
                      <div className="dpd-fit">
                        <table
                          className="dpd-analysis"
                          aria-label="DPD analysis"
                        >
                          <thead>
                            <tr>
                              <th>Classification</th>
                              <th className="num">Disbursements</th>
                              <th className="num">Outstanding Principal</th>
                              <th className="num">Overdue Principal</th>
                              <th className="num">Overdue Interest</th>
                            </tr>
                          </thead>
                          <tbody>
                            {r.analysis.byClass.map((c) => (
                              <tr key={c.classification || UNCLASSIFIED}>
                                <td>
                                  <span
                                    className={
                                      "dpd-class " +
                                      tone(c.classification || UNCLASSIFIED)
                                    }
                                  >
                                    {c.classification || UNCLASSIFIED}
                                  </span>
                                  <small>DPD {c.range}</small>
                                </td>
                                <td className="num">{c.accounts}</td>
                                <td className="num">{num(c.principal)}</td>
                                <td className="num">
                                  {num(c.overduePrincipal)}
                                </td>
                                <td className="num">{num(c.interest)}</td>
                              </tr>
                            ))}
                          </tbody>
                          <tfoot>
                            <tr>
                              <th>Total</th>
                              <th className="num">{t.accounts}</th>
                              <th className="num">{num(t.principal)}</th>
                              <th className="num">{num(t.overduePrincipal)}</th>
                              <th className="num">{num(t.interest)}</th>
                            </tr>
                          </tfoot>
                        </table>
                      </div>
                    </div>
                  </div>
                </div>
              </Panel>
            </div>
          )}

          <div className="dpd-results">
            <Panel
              title="Overall Portfolio Insights (All-Time)"
              subtitle="Asset classification history across all reporting dates"
            >
              <div className="dpd-body dpd-empty-state" role="status">
                <strong>No All-Time Insights Available</strong>
                <span>
                  These come from the classifications that final runs save in
                  SAP (ZFS_LMSDEMO_T012 and T013). LAS can neither make a final
                  run nor read those tables yet, so there is nothing to show
                  here. The Analysis above has the generated report's figures as
                  of its key date.
                </span>
              </div>
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}
