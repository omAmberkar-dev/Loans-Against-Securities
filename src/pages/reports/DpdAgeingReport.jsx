/*
 * DPD / Ageing Report (Reports & audit), human 2026-10-15: the SAP prototype ZFS_LMSDEMO_R009
 * and its screen ("DPD HTML", ZFS_DPDAGEINGREPORT) in LAS, on one screen, its sections one
 * under another (human, 2026-10-15: no tabs). Before a report there is only the selection and
 * a note under it; once one is generated, a dashboard in this order (human, 2026-10-16:
 * selection, KPI cards, the detailed table, then the charts):
 *
 *   Selection Criteria  Key Date (required, any date, human 2026-11-05: "as per date and not
 *                       month end"; a later date shows the dues as they will stand then,
 *                       on what is paid so far). Optional: Customer No. and Disbursement No.,
 *                       picked from the customers and disbursements LAS holds, blank for all
 *                       (human, 2026-11-02). Run Options: Generate Report and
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
 *                       DPD Amount (human, 2026-11-04, as Book1.xlsx works it out): worked out
 *                       by the server (server/services/dpd-charges.mjs), never here: each
 *                       overdue due's outstanding × the sanction's Penal interest (%) p.a. ×
 *                       days ÷ 365, for the key date's month and to date, the outstanding
 *                       falling on each receipt's date as approved receipts paid it by
 *                       allocation. Shown to the paisa; "—" when it cannot be worked out (no
 *                       penal rate on the sanction, no history), never a 0 that was not. A
 *                       figure opens the disbursement's dues and periods; the totals are KPIs.
 *   Analysis           as of the key date, from the same rows (DpdCharts.jsx): the DPD bucket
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
import React, { useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, X } from "lucide-react";
import { getDpdReport } from "../../api/endpoints.js";
import { clearNavFilter, peekNavFilter } from "../../utils/navFilter.js";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Combo } from "../../components/Combo.jsx";
import { EmptyState } from "../../components/EmptyState.jsx";
import { Loader } from "../../components/Loader.jsx";
import { Modal } from "../../components/Modal.jsx";
import { Table } from "../../components/Table.jsx";
import { Panel } from "../../components/Panel.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { details, section } from "../../modals/details/detailsGrid.jsx";
import { date, localDay, num } from "../../utils/format.js";
import { alphaOut } from "../../utils/sapNumber.js";
import {
  AgeingDonut,
  BucketChart,
  CustomerChart,
  UNCLASSIFIED,
} from "./DpdCharts.jsx";
import { Skeleton } from "../../components/Skeleton.jsx";

/* A real calendar date "YYYY-MM-DD", or "". The report is as of any date (human, 2026-11-05),
   no longer only a month end. */
const keyDateOf = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || "") && !Number.isNaN(Date.parse(v)) ? v : "");
/* "2027-01" → "2027-01-31" (kept for callers of the former month basis). */
export const monthEnd = (ym) => {
  if (!/^\d{4}-\d{2}$/.test(ym || "")) return "";
  const [y, m] = ym.split("-").map(Number);
  return `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`;
};
/* The starting selection: no key date, every customer and disbursement. */
const initial = () => ({ keyDate: "", customer: "", disbursement: "" });
/* What the server is asked for: the key date and the numbers picked. */
// Always a test run (see the header): GET /api/reports/dpd refuses any other.
const queryOf = (f) => ({
  keyDate: keyDateOf(f.keyDate),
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
        : "grey";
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
  if (!keyDateOf(f.keyDate)) problems.push("Key Date is mandatory.");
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
  /* The Overview's ageing graph sends a classification (utils/navFilter.js): the report is run for the default
     selection and shown for that classification only. */
  const sent = useRef(peekNavFilter("DPD report"));
  useEffect(() => {
    const p = sent.current;
    if (!p) return undefined;
    sent.current = null;
    clearNavFilter("DPD report");
    const ticket = ++pending.current;
    const query = queryOf({ ...initial(), keyDate: localDay() });
    setRun({ loading: true, error: "", report: null, query: null });
    getDpdReport(query).then(
      (report) => {
        if (ticket !== pending.current) return;
        setRun({ loading: false, error: "", report, query });
        setPick({ classification: p.classification || "", customer: "" });
      },
      (x) => ticket === pending.current && setRun({ loading: false, error: x.message, report: null, query: null }),
    );
    return undefined;
  }, []);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  /* The pick lists (human, 2026-11-02): every disbursement LAS holds, an approved drawdown's
     TRM deal, with its customer (the drawdown's sanction's), and those customers. */
  const disbursements = useMemo(
    () =>
      data.requests
        .filter((q) => q.type === "Drawdown" && q.sapInstrument?.number)
        .map((q) => {
          const p = data.proposals.find((x) => x.id === q.proposalId);
          const customer = unpadded(p?.partner);
          return {
            no: unpadded(q.sapInstrument.number),
            customer,
            customerName:
              data.customers.find((c) => unpadded(c.sapCustomer) === customer)?.name ||
              p?.partnerDesc ||
              "",
            sanctionNo: unpadded(q.sanctionNo),
          };
        })
        .sort((a, b) => Number(a.no) - Number(b.no) || a.no.localeCompare(b.no)),
    [data.requests, data.proposals, data.customers],
  );
  const customers = useMemo(() => {
    const seen = new Map();
    for (const d of disbursements) if (d.customer && !seen.has(d.customer)) seen.set(d.customer, d.customerName);
    return [...seen].map(([no, name]) => ({ no, name })).sort((a, b) => Number(a.no) - Number(b.no) || a.no.localeCompare(b.no));
  }, [disbursements]);
  const disbursementChoices = f.customer ? disbursements.filter((d) => d.customer === f.customer) : disbursements;
  /* A customer picked keeps the disbursement only when it is that customer's. */
  const pickCustomer = (e) => {
    const customer = e.target.value;
    setF((x) => ({
      ...x,
      customer,
      disbursement: !customer || disbursements.some((d) => d.no === x.disbursement && d.customer === customer) ? x.disbursement : "",
    }));
  };
  /* A disbursement picked brings its customer with it. */
  const pickDisbursement = (e) => {
    const disbursement = e.target.value;
    const d = disbursements.find((x) => x.no === disbursement);
    setF((x) => ({ ...x, disbursement, customer: d?.customer || x.customer }));
  };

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
  // The DPD amounts are the server's (dpd-charges.mjs): each row's, and their totals.
  const [penalOf, setPenalOf] = useState("");
  const penalShown = penalOf && r?.rows.find((row) => row.disbursementNo === penalOf);
  const penalKnown = (r?.rows || []).filter((row) => row.penalAvailable);
  const penalMissing = (r?.rows || []).length - penalKnown.length;
  const amountOrDash = (v) => (v === null || v === undefined ? "—" : num(v));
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
        // The server's (see the header): "—" when no row's can be worked out.
        [`Total Penal Charges (${unit})`, amountOrDash(t.penalToDate)],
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
      run.query.customer && `Customer No. ${alphaOut(run.query.customer)}`,
      run.query.disbursement &&
        `Disbursement No. ${alphaOut(run.query.disbursement)}`,
    ].filter(Boolean);
  const filtered = r
    ? r.rows
        .filter(
          (row) =>
            (!pick.classification || classOf(row) === pick.classification) &&
            (!pick.customer || row.customerNo === pick.customer),
        )
    : [];
  const picked = [
    pick.classification,
    pick.customer &&
      (r?.rows.find((row) => row.customerNo === pick.customer)?.customerName ||
        `Customer No. ${alphaOut(pick.customer)}`),
  ].filter(Boolean);
  // Until there is a report, one panel under the selection says why there is none.
  const waiting = run.loading ? (
    <div className="dpd-body">
      <Skeleton variant="table" rows={5} label="Reading the disbursements' dues from SAP" />
    </div>
  ) : run.error ? (
    <div className="dpd-body">
      <p className="error" role="alert">
        The report could not be generated: {run.error}
      </p>
    </div>
  ) : (
    <EmptyState compact title="No Report Generated">
      Select the Key Date above, then Generate Report.
    </EmptyState>
  );

  return (
    <div className="dpd">
      <div>
        <Panel
          title="DPD / Ageing Report"
          subtitle="Days past due and asset classification of every disbursement as of the key date"
        >
          <div className="dpd-body">
            {/* One compact row in the app's sizes, as the Invoice Report's criteria: 28px
                controls, each field on the shared width scale (data-size), the run actions
                at the end of the row (human, 2026-10-29: uniformity). */}
            <form
              className="dpd-criteria"
              onSubmit={generate}
              aria-label="DPD report selection"
              noValidate
            >
              <label className="field" data-size="sm">
                <span>
                  Key Date<em> *</em>
                </span>
                <input
                  type="date"
                  aria-label="Key Date"
                  value={f.keyDate}
                  onChange={set("keyDate")}
                  aria-invalid={problems.some((p) => /^Key Date/.test(p)) || undefined}
                />
              </label>
              <label className="field" data-size="md">
                <span>Customer No.</span>
                <Combo
                  label="Customer No."
                  value={f.customer}
                  onChange={(v) => pickCustomer({ target: { value: v } })}
                  options={[{ value: "", label: "All customers" }, ...customers.map((c) => ({ value: c.no, label: c.name ? `${c.no} – ${c.name}` : c.no }))]}
                />
              </label>
              <label className="field" data-size="md">
                <span>Disbursement No.</span>
                <Combo
                  label="Disbursement No."
                  value={f.disbursement}
                  onChange={(v) => pickDisbursement({ target: { value: v } })}
                  options={[{ value: "", label: "All disbursements" }, ...disbursementChoices.map((d) => ({ value: d.no, label: d.sanctionNo ? `${d.no} – Sanction ${d.sanctionNo}` : d.no }))]}
                />
              </label>
              <div className="dpd-run">
                <Button type="submit" small disabled={run.loading || updating}>
                  {run.loading ? (
                    <>
                      <Loader label="Generating" /> Generating…
                    </>
                  ) : (
                    "Generate Report"
                  )}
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
              subtitle={`As of ${date(r.keyDate)} · ${scope.length ? scope.join(" · ") : "All customers and disbursements"} · ${r.testRun ? "Test run" : "Final run"}, nothing saved${mixed ? "" : ` · amounts in ${unit}`}${r.generatedAt ? ` · read from SAP at ${clock(r.generatedAt)}` : ""}`}
              action={
                checker && (
                  <Button
                    type="button"
                    secondary
                    small
                    className="dpd-update"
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
                        <dt title={label}>{label}</dt>
                        <dd title={String(value)}>{value}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {!mixed && penalMissing > 0 && penalKnown.length > 0 && (
                  <p className="panel-note dpd-note dpd-penal-note">
                    Total Penal Charges leaves out{" "}
                    {plural(penalMissing, "disbursement")} whose penal charges
                    are unavailable (— in the report).
                  </p>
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
                    <Table refresh={false}
                      name="DPD report"
                      layoutId="dpd-ageing"
                      cycleSort
                      rows={filtered}
                      tableClassName="dpd-table"
                      initialPageSize={20}
                      emptyMessage="No disbursements match the chart filter."
                      toolsFilters={
                        picked.length > 0 && (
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
                        )
                      }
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
                                {alphaOut(row.customerNo)}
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
                                {alphaOut(row.disbursementNo)}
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
                            <Badge tone={tone(classOf(row))}>
                              {classOf(row)}
                            </Badge>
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
                        {
                          key: "penalToDate",
                          label: head("Penal Charges", "num"),
                          amount: true,
                          keep: true,
                          // Null when unavailable: blank in the totals and the export, never 0.
                          value: (row) => row.penalToDate,
                          render: (row) => (
                            <button
                              type="button"
                              className="dpd-hotspot dpd-penal"
                              title={row.penalAvailable ? "See the dues behind the penal charges" : row.penalReason || "The penal charges are unavailable"}
                              onClick={() => setPenalOf(row.disbursementNo)}
                            >
                              {amountOrDash(row.penalToDate)}
                              {row.penalIncomplete ? "*" : ""}
                            </button>
                          ),
                        },
                      ]}
                    />
                  </>
                ) : (
                  <div role="status">
                    <EmptyState compact title="No Data Found">
                      No disbursements match the selection on this key date.
                    </EmptyState>
                  </div>
                )}
                <p className="panel-note dpd-note">
                  Overdue amounts are what was due before the key date and still
                  unpaid on it; a due on the key date itself is not yet overdue.
                  Outstanding Principal is all principal unpaid on the key date.
                  A payment counts from its receipt date in SAP.
                </p>
                <p className="panel-note dpd-note">
                  Penal Charges: each overdue due's outstanding × the sanction's
                  penal interest rate (% p.a.) × days ÷ 365. A day counts after
                  the due date, up to the key date, while something is
                  outstanding; a payment lowers the outstanding from its receipt
                  date, as approved receipts paid the due by allocation in SAP.
                  — means it cannot be worked out (no penal rate on the sanction,
                  or no allocation history); * that SAP records more paid on a due
                  than its history shows. Click a figure for its dues.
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
                                  <Badge
                                    tone={tone(
                                      c.classification || UNCLASSIFIED,
                                    )}
                                  >
                                    {c.classification || UNCLASSIFIED}
                                  </Badge>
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
        </>
      )}
      {penalShown && (
        <PenalBreakdown
          row={penalShown}
          keyDate={r.keyDate}
          unit={unit || penalShown.currency}
          onClose={() => setPenalOf("")}
        />
      )}
    </div>
  );
}

/* The last day of the month of an ISO date. */
const monthEndOf = (iso) => {
  const [y, m] = String(iso || "").split("-").map(Number);
  return y && m ? new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) : "";
};
/* The day before an ISO date: a period is read as "from" (where the count starts) "to" (the end), so its days are to − from and never a same-day range. */
const dayBefore = (iso) => {
  const [y, m, d] = String(iso || "").split("-").map(Number);
  return y ? new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10) : "";
};
const KIND = { principal: "Principal", interest: "Interest" };
const flowOf = (d) => `${d.flowType}${KIND[d.kind] ? ` – ${KIND[d.kind]}` : ""}`;
const STATUS_TONE = { Paid: "green", "Partially Paid": "amber", Overdue: "red" };
/* One disbursement's DPD amounts, due by due and period by period, as the server worked them
   out (dpd-charges.mjs): shown to the paisa, never recalculated here. */
export function PenalBreakdown({ row, keyDate, unit, onClose }) {
  const dues = row.instalments || [];
  const money = (v) => (v === null || v === undefined ? "—" : num(v));
  // The columns shown for now: the others stay defined below, hidden.
  const allCols = [
    {
      // One row per month's period: from where the count starts (the due date, then the previous month end) ...
      key: "calcFrom",
      label: "Calculation From",
      value: (d) => (d.period ? dayBefore(d.period.from) : ""),
      render: (d) => (d.period ? date(dayBefore(d.period.from)) : "—"),
      export: (d) => (d.period ? date(dayBefore(d.period.from)) : ""),
    },
    {
      // ... to the end of that month (or the key date, or the day a payment settled it).
      key: "calcTo",
      label: "Calculation To",
      value: (d) => d.period?.to || "",
      render: (d) => (d.period ? date(d.period.to) : "—"),
      export: (d) => (d.period ? date(d.period.to) : ""),
    },
    {
      key: "baseAmount",
      label: "Base Amount (Outstanding)",
      amount: true,
      // Hovering the amount shows the due's actual due date.
      render: (d) => <span title={`Due date: ${date(d.dueDate)}`}>{money(d.period ? d.period.outstanding : d.outstanding)}</span>,
      value: (d) => (d.period ? d.period.outstanding : d.outstanding),
      total: false,
    },
                {
                  // The day the penal starts on this due (the day after its due date, or after a payment changed the balance).
                  key: "startDate",
                  label: "Start Date",
                  value: (d) => d.periods?.[0]?.from || "",
                  render: (d) => (d.periods?.length ? date(d.periods[0].from) : "—"),
                  export: (d) => (d.periods?.length ? date(d.periods[0].from) : ""),
                },
                {
                  // The due the row belongs to: rows of different dues can share their calculation dates, so each says which due it is.
                  key: "dueDate",
                  label: "Due Date",
                  value: (d) => d.dueDate || "",
                  render: (d) => (d.dueDate ? date(d.dueDate) : "—"),
                  export: (d) => (d.dueDate ? date(d.dueDate) : ""),
                },
                { key: "flowType", label: "Flow Type", render: flowOf },
                { key: "amount", label: `Due Amount (${unit})`, amount: true, total: false, render: (d) => num(d.amount) },
                { key: "paid", label: `Paid (${unit})`, amount: true, render: (d) => money(d.paid) },
                { key: "outstanding", label: `Outstanding (${unit})`, amount: true, render: (d) => money(d.outstanding) },
                {
                  key: "payments",
                  label: "Paid On",
                  value: (d) => d.payments.map((p) => p.date).join(", "),
                  render: (d) => d.payments.map((p) => date(p.date)).join(", ") || "—",
                  export: (d) => d.payments.map((p) => date(p.date)).join(", "),
                },
                { key: "dpdDays", label: "Days Overdue", numeric: true, amount: false, total: false, value: (d) => d.period?.days ?? 0, render: (d) => (d.period ? d.period.days : "—") },
                {
                  key: "toDateAmount",
                  label: "Penal Charges",
                  amount: true,
                  keep: true,
                  value: (d) => (d.period ? d.period.amount : d.toDateAmount),
                  render: (d) => (
                    <>
                      {money(d.period ? d.period.amount : d.toDateAmount)}
                      {d.incomplete ? "*" : ""}
                    </>
                  ),
                },
                { key: "status", label: "Status", render: (d) => <Badge tone={STATUS_TONE[d.status]}>{d.status}</Badge>, export: (d) => d.status },
  ];
  const SHOWN = ["dueDate", "flowType", "amount", "calcFrom", "calcTo", "baseAmount", "dpdDays", "toDateAmount", "status"];
  const penalCols = SHOWN.map((k) => allCols.find((col) => col.key === k)).filter(Boolean);
  const rate = row.penalRate;
  return (
    <Modal
      title={`Penal Charges · Disbursement ${alphaOut(row.disbursementNo)}`}
      subtitle={`As of ${date(keyDate)}${row.customerName ? ` · ${row.customerName}` : ""}`}
      onClose={onClose}
      wide="full"
    >
      <div className="modal-body dpd-penal-body">
        {details(
          [
            [`Penal Charges (${unit})`, money(row.penalToDate), "is-total"],
            ["Penal rate", rate === null || rate === undefined ? "Not in SAP" : `${rate}% p.a.`],
            ["Customer", [alphaOut(row.customerNo), row.customerName].filter(Boolean).join(" – ")],
            ["Sanction No", alphaOut(row.sanctionNo)],
            ["Disbursement No", alphaOut(row.disbursementNo)],
          ],
          "Penal charges",
        )}
        {row.penalReason && (
          <p className="notice amber dpd-notice" role="status">
            The penal charges are unavailable: {row.penalReason}
          </p>
        )}
        {row.penalIncomplete && (
          <p className="notice amber dpd-notice" role="status">
            SAP records more paid on {dues.filter((d) => d.incomplete).length === 1 ? "a due" : "some dues"} than
            its allocation history shows (marked *), so the charges are on the history's payments only and may
            be too high.
          </p>
        )}
        {dues.length > 0 ? (
          section(
            "Dues",
            <Table refresh={false}
              name="Penal charge dues"
              plain
              showSearch={false}
              rows={dues.flatMap((d) =>
                d.periods?.length
                  ? d.periods.map((p) => ({ ...d, period: p, id: `${d.payDate}|${d.flowType}|${p.from}` }))
                  : [{ ...d, period: null, id: `${d.payDate}|${d.flowType}` }],
              )}
              cols={penalCols}
            />,
          )
        ) : (
          !row.penalReason && <p className="panel-note">Nothing was overdue on this disbursement before the key date.</p>
        )}
        <p className="panel-note dpd-note">
          Penal charges: outstanding × {rate ?? "the penal rate"}% × days overdue ÷ 365, to the key date; a payment
          lowers the outstanding from its receipt date.
        </p>
      </div>
    </Modal>
  );
}
