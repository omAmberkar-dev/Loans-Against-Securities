/*
 * The Invoice Report on the checker's Invoicing page (InvoicingPage.jsx), after the SAP
 * prototype the human gave on 2026-10-15 ("Invoice HTML" and its ABAP ZFS_LMSDEMO_R019):
 *
 *   Selection Criteria  Company Code*, Due Date from* and to*, each a month (from its first
 *                day, to its last; SAP's filter: changing them reads SAP again), the This
 *                Month / Last Month presets, Customer, Sanction and Disbursement (filter the rows
 *                read; Post to Finance then posts only those deals). Clear Data,
 *                Refresh.
 *   To Be Invoiced  the dues and fees of LAS's deals due in the range that SAP has not
 *                posted, one group per customer and due month with its subtotal. Pick
 *                groups or rows and Post to Finance.
 *   Invoiced     the ones SAP shows posted (TBB1 done), each with its FI document.
 *   Toolbar      search, Dues / Fees (All, Due, Fees; GST columns unless Due), the
 *                Actual / Crores switch, Export (the rows shown, as CSV).
 *
 * Post to Finance (server/integrations/sap/invoice-report.mjs postInvoiceFlows): one TBB1
 * (PostFlows) per deal, up to the latest due date picked on it. The confirm dialog first
 * runs it as a test run for each deal, so SAP says what it would post, and lists the deal's
 * other unposted flows due by then, which TBB1 posts with them. Confirm posts deal by deal
 * with the progress shown, then the result: SAP's FI documents per deal, or SAP's refusal.
 * The report is read again after posting.
 *
 * Not available from SAP (the prototype's own): invoice numbers (NUMBER_GET_NEXT + T018), so
 * none is shown or made up here; and the invoice PDF (Adobe form), so an Invoiced group's PDF
 * is LAS's drawing of that form's layout (invoicePdf.js), shown in a viewer with Download.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { defaultCompanyCode } from "../../utils/companyCode.js";
import { Search } from "lucide-react";
import {
  getCompanyCodes,
  getCustomerDetails,
  getInvoiceReport,
  postInvoice,
} from "../../api/endpoints.js";
import { invoicePdf } from "./invoicePdf.js";
import { Button } from "../../components/Button.jsx";
import { Combo, SearchSelect } from "../../components/Combo.jsx";
import { PenalBreakdown } from "../reports/DpdAgeingReport.jsx";
import { Loader } from "../../components/Loader.jsx";
import { Modal } from "../../components/Modal.jsx";
import { Panel } from "../../components/Panel.jsx";
import { PdfViewer } from "../../components/PdfViewer.jsx";
import {
  LayoutToolbar,
  useTableLayout,
} from "../../components/TableLayouts.jsx";
import { TableTotals } from "../../components/TableTotals.jsx";
import {
  additive,
  amountNumber,
  columnValue,
  sortRows,
  totalText,
} from "../../tables/layout.js";
import { csv } from "../../utils/export.js";
import { countText, date, figure, num } from "../../utils/format.js";
import {
  EMPTY,
  monthEnd,
  monthOf,
  monthStart,
  presetRange,
  KINDS,
  filterRows,
  gstOf,
  groupsOf,

  invoiceCount,
  invoiceKey,
  invoiceLines,
  monthLabel,
  penalLinesOf,
  drawdownBlocksOf,
  penalRowOf,
  postingAmount,
  postingTotalOf,
  postable,
  postingBatches,
  postingStatusText,
  reportSelection,
  totalOf,
  unpadded,
} from "./invoiceReport.js";
import { companyOptions } from "./receiptOptions.js";
// Sanction No and Disbursement No are hotspots: their basic details in a popup (human, 2026-10-15).
import { InvoiceRefModal } from "./InvoiceRefModal.jsx";
import "./collections.css";
import { Skeleton } from "../../components/Skeleton.jsx";

const dash = (v) => (v === undefined || v === null || v === "" ? "—" : v);
const PAGE = 10;
const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const flowText = (r) => `${r.flowType}${r.flowName ? ` – ${r.flowName}` : ""}`;
const docsText = (r) =>
  (r.documents || [])
    .map((d) => `${d.accountingDocument}/${d.fiscalYear}`)
    .join(", ");
const rate = (r) =>
  r.interestRate === null || r.interestRate === undefined
    ? "—"
    : `${num(r.interestRate)}%`;
const cr = (v) => `${(Number(v || 0) / 1e7).toFixed(2)} Cr`;
/* The file's name: SAP's invoice number, else the customer, month and (for a fee) flow. */
const pdfName = (r) =>
  `Invoice_${(r.invoiceNo || `${r.customer}_${String(r.dueDate).slice(0, 7)}${r.kind === "Due" ? "" : `_${r.flowType}`}`).replace(/[^\w.-]+/g, "_")}.pdf`;

export function InvoiceReportTab() {
  const exportRef = useRef(null);
  const [f, setF] = useState(EMPTY);
  const [open, setOpen] = useState(true);
  const [tab, setTab] = useState("tobe");
  const [kind, setKind] = useState("ALL");
  const [search, setSearch] = useState("");
  const [crores, setCrores] = useState(false);
  const [pages, setPages] = useState({ tobe: 0, invoiced: 0 });
  const [selected, setSelected] = useState(() => new Set());
  const [detail, setDetail] = useState(null);
  const [posting, setPosting] = useState(null);
  const [result, setResult] = useState(null);
  // The hotspot popup: { kind: "sanction" | "disbursement", row }.
  const [ref, setRef] = useState(null);

  /* Company codes: SAP's list, as Create Receipt (companyCodeSet). */
  const [companies, setCompanies] = useState({ loading: true });
  function loadCompanies() {
    setCompanies({ loading: true });
    let live = true;
    getCompanyCodes().then(
      (r) => {
        if (!live) return;
        setCompanies({ records: r.records || [] });
        // The selection opens on 9990 when SAP lists it; the due dates are still the user's.
        setF((x) => (x.companyCode ? x : { ...x, companyCode: defaultCompanyCode(r.records || []) }));
      },
      (e) =>
        live &&
        setCompanies({
          error: e.message || "The company codes could not be loaded.",
        }),
    );
    return () => {
      live = false;
    };
  }
  useEffect(loadCompanies, []);

  /* The report SAP answers for the selection: read when Company Code and both due dates
     are given, and again when one changes (or on Refresh); a late answer is dropped. */
  const selection = reportSelection(f);
  const asked = JSON.stringify(selection);
  const [reads, setReads] = useState(0);
  const [report, setReport] = useState({
    rows: null,
    loading: false,
    error: "",
    documentsError: "",
    registerError: "",
  });
  useEffect(() => {
    setSelected(new Set());
    if (!selection) {
      setReport({ rows: null, loading: false, error: "", documentsError: "", registerError: "" });
      return undefined;
    }
    let live = true;
    setReport((r) => ({ ...r, loading: true, error: "" }));
    getInvoiceReport(selection, { fresh: true }).then(
      (r) =>
        live &&
        setReport({
          rows: r.rows || [],
          loading: false,
          error: "",
          documentsError: r.documentsError || "",
          registerError: r.registerError || "",
        }),
      (e) =>
        live &&
        setReport({
          rows: null,
          loading: false,
          error: e.message || "The report could not be read from SAP.",
          documentsError: "",
          registerError: "",
        }),
    );
    return () => {
      live = false;
    };
  }, [asked, reads]);
  const reload = () => setReads((n) => n + 1);

  const all = report.rows || [];
  const customers = useMemo(() => {
    const seen = new Map();
    for (const r of all)
      if (!seen.has(unpadded(r.customer)))
        seen.set(unpadded(r.customer), r.customerName);
    return [...seen.entries()].sort(
      ([a], [b]) => Number(a) - Number(b) || a.localeCompare(b),
    );
  }, [report.rows]);
  // The sanctions read, of the customer chosen (all customers' without one).
  const sanctions = useMemo(() => {
    const seen = new Map();
    for (const r of all)
      if (unpadded(r.sanctionNo) && (!f.customer || unpadded(r.customer) === unpadded(f.customer)) && !seen.has(unpadded(r.sanctionNo)))
        seen.set(unpadded(r.sanctionNo), r.customerName);
    return [...seen.entries()].sort(([a], [b]) => Number(a) - Number(b) || a.localeCompare(b));
  }, [report.rows, f.customer]);
  // The disbursements read, of the customer and sanction chosen.
  const disbursements = useMemo(() => {
    const seen = new Map();
    for (const r of all)
      if (
        unpadded(r.disbursementNo) &&
        (!f.customer || unpadded(r.customer) === unpadded(f.customer)) &&
        (!f.sanction || unpadded(r.sanctionNo) === unpadded(f.sanction)) &&
        !seen.has(unpadded(r.disbursementNo))
      )
        seen.set(unpadded(r.disbursementNo), unpadded(r.sanctionNo));
    return [...seen.entries()].sort(([a], [b]) => Number(a) - Number(b) || a.localeCompare(b));
  }, [report.rows, f.customer, f.sanction]);
  const shown = filterRows(all, { customer: f.customer, sanction: f.sanction, disbursement: f.disbursement, kind, search });
  const toBe = shown.filter((r) => !r.invoiced),
    invoiced = shown.filter((r) => r.invoiced);
  const active = tab === "tobe" ? toBe : invoiced;
  const showGst = kind !== "DUES";

  const money = (v) => (crores ? (Number(v || 0) / 1e7).toFixed(2) : num(v));
  const head = (label) => `${label} ${crores ? "(Cr)" : "(₹)"}`;
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  // This Month / Last Month: From and To both that month (invoiceReport.js presetRange).
  const setMonthPreset = (offset = 0) => setF((x) => ({ ...x, ...presetRange(offset) }));
  const badRange = f.dueFrom && f.dueTo && f.dueFrom > f.dueTo;
  /* Due Date From and To by month (human, 2026-11-12): a month picked is its first day for From
     and its last day for To, as SAP is asked; one cleared clears its date. */
  const pickMonth = (k) => (ym) => set(k)(k === "dueFrom" ? monthStart(ym) : monthEnd(ym));
  const page = (t) => (n) => setPages((p) => ({ ...p, [t]: n }));
  useEffect(
    () => setPages({ tobe: 0, invoiced: 0 }),
    [kind, search, f.customer, f.sanction, f.disbursement, report.rows],
  );

  const picked = toBe.filter((r) => selected.has(r.id) && postable(r));
  const blocked = toBe.filter((r) => r.blocked);
  const blockedCount = blocked.length,
    blockReasons = [...new Set(blocked.map((r) => r.blocked))].join(", ");

  /* PDF: one file per invoice of a group (Dues per customer and month, each fee alone), in
     the business's layout (invoicePdf.js), with the customer's address and GSTIN from SAP,
     shown in a viewer with Download as the Sanction Memo is (human, 2026-10-15). */
  const [pdfError, setPdfError] = useState("");
  const [viewer, setViewer] = useState(null);
  const customerDetails = useRef(new Map());
  const making = useRef(false);
  async function showPdf(rows) {
    if (making.current) return;
    making.current = true;
    setPdfError("");
    try {
      const partner = rows[0].customer;
      if (!customerDetails.current.has(partner))
        customerDetails.current.set(partner, await getCustomerDetails(partner));
      const c = customerDetails.current.get(partner);
      const d = new Date();
      const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const files = groupsOf(rows, invoiceKey).map((inv) => {
        const r0 = inv.rows[0];
        const pdf = invoicePdf({
          date: today,
          invoiceNo: r0.invoiceNo || "",
          currency: r0.currency || "INR",
          customer: {
            ...c,
            partner: c.partner || r0.customer,
            name: c.name || r0.customerName,
          },
          lines: invoiceLines(inv.rows),
        });
        return {
          url: URL.createObjectURL(
            new Blob([pdf], { type: "application/pdf" }),
          ),
          name: pdfName(r0),
          label:
            r0.kind === "Due"
              ? `Dues · ${monthLabel(r0.dueDate)}`
              : flowText(r0),
          invoiceNo: r0.invoiceNo || "",
        };
      });
      const r0 = rows[0];
      setViewer({
        files,
        at: 0,
        customer: `${unpadded(r0.customer)}${r0.customerName ? ` – ${r0.customerName}` : ""} · ${monthLabel(r0.dueDate)}`,
      });
    } catch (e) {
      setPdfError(e.message || "SAP did not answer.");
    } finally {
      making.current = false;
    }
  }
  function closePdf() {
    viewer.files.forEach((f) => URL.revokeObjectURL(f.url));
    setViewer(null);
  }
  const toggle = (rows, on) =>
    setSelected((s) => {
      const n = new Set(s);
      for (const r of rows.filter(postable)) on ? n.add(r.id) : n.delete(r.id);
      return n;
    });

  function exportRows() {
    if (exportRef.current) return exportRef.current();
    const cols = [
      { label: "Company Code", key: "companyCode" },
      { label: "Customer No", key: "customer" },
      { label: "Customer Name", key: "customerName" },
      { label: "Sanction No", key: "sanctionNo" },
      { label: "Disb No", key: "disbursementNo" },
      { label: "Drawdown No", key: "drawdownNo" },
      {
        label: "Product Type",
        key: "productType",
        export: (r) =>
          [r.productType, r.productName].filter(Boolean).join(" – "),
      },
      { label: "Flow Type", key: "flowType", export: flowText },
      { label: "Dues / Fees", key: "kind" },
      { label: "Due Date", key: "dueDate", export: (r) => date(r.dueDate) },
      { label: "Due Amt", key: "amount" },
      ...(showGst
        ? [
            { label: "CGST", key: "cgst" },
            { label: "SGST", key: "sgst" },
            { label: "IGST", key: "igst" },
          ]
        : []),
      {
        label: "Interest Rate",
        key: "interestRate",
        export: (r) => r.interestRate ?? "",
      },
      { label: "Int Calc Method", key: "calcMethod" },
      { label: "Currency", key: "currency" },
      ...(tab === "invoiced"
        ? [
            { label: "Invoice No", key: "invoiceNo", export: (r) => r.invoiceNo || "" },
            { label: "FI Document", key: "documents", export: docsText },
          ]
        : []),
      { label: "Status", key: "invoiced", export: postingStatusText },
    ];
    csv(
      tab === "tobe"
        ? "Invoice report - To Be Invoiced"
        : "Invoice report - Invoiced",
      cols,
      active,
    );
  }

  return (
    <div className="ra-page inv-page">
      <div className="ra-kpis" aria-label="Totals">
        <div>
          <span>Total Invoices</span>
          <b>{report.rows ? countText(invoiceCount(active)) : "—"}</b>
        </div>
        <div>
          <span>Total Invoice Amount</span>
          <b>{report.rows ? figure(cr(totalOf(active))) : "—"}</b>
        </div>
        <div>
          <span>Flows</span>
          <b>{report.rows ? countText(active.length) : "—"}</b>
        </div>
      </div>

      <Panel
        className="rc-card"
        title="Selection Criteria"
        action={
          <div className="ra-actions">
            <Button
              type="button"
              secondary
              small
              onClick={reload}
              disabled={!selection || report.loading}
            >
              Refresh
            </Button>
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
        {/* One compact row in the app's sizes (human, 2026-10-29: "the dropdown boxes and all
            are huge"): 28px controls, each as wide as what it holds on the shared width scale
            (data-size: sm a date, md a pick list, lg a customer's name); collections.css. */}
        {open && (
          <div className="rc-criteria inv-criteria">
            <label className="field" data-size="md">
              <span>
                Company Code<em> *</em>
              </span>
              <Combo
                label="Company code"
                options={companyOptions(companies.records)}
                value={f.companyCode}
                onChange={(v) =>
                  setF((x) => ({ ...x, companyCode: v, customer: "", sanction: "", disbursement: "" }))
                }
                disabled={!companies.records}
                placeholder={
                  companies.loading
                    ? "Loading…"
                    : companies.error
                      ? "Not available"
                      : "Select company code…"
                }
              />
            </label>
            {/* Month-year pickers, no day (human, 2026-11-12): From reads from the month's
                first day, To up to its last. */}
            <label className="field" data-size="sm">
              <span>
                Due Date From<em> *</em>
              </span>
              <input
                aria-label="Due month from"
                type="month"
                placeholder="YYYY-MM"
                value={monthOf(f.dueFrom)}
                max={monthOf(f.dueTo) || undefined}
                onChange={(e) => pickMonth("dueFrom")(e.target.value)}
                aria-invalid={!!badRange}
              />
            </label>
            <label className="field" data-size="sm">
              <span>
                Due Date To<em> *</em>
              </span>
              <input
                aria-label="Due month to"
                type="month"
                placeholder="YYYY-MM"
                value={monthOf(f.dueTo)}
                min={monthOf(f.dueFrom) || undefined}
                onChange={(e) => pickMonth("dueTo")(e.target.value)}
                aria-invalid={!!badRange}
              />
            </label>
            <label className="field" data-size="lg">
              <span>Customer</span>
              <Combo
                label="Customer"
                options={[
                  { value: "", label: "All customers" },
                  ...customers.map(([code, name]) => ({
                    value: code,
                    label: name ? `${code} – ${name}` : code,
                  })),
                ]}
                value={f.customer}
                // A sanction of another customer is cleared.
                onChange={(v) =>
                  setF((x) => ({
                    ...x,
                    customer: v,
                    sanction: v && x.sanction && !all.some((r) => unpadded(r.sanctionNo) === unpadded(x.sanction) && unpadded(r.customer) === unpadded(v)) ? "" : x.sanction,
                    disbursement:
                      v && x.disbursement && !all.some((r) => unpadded(r.disbursementNo) === unpadded(x.disbursement) && unpadded(r.customer) === unpadded(v)) ? "" : x.disbursement,
                  }))
                }
                disabled={!report.rows}
                placeholder="All customers"
              />
            </label>
            <label className="field" data-size="md">
              <span>Sanction</span>
              <Combo
                label="Sanction"
                options={[
                  { value: "", label: "All sanctions" },
                  ...sanctions.map(([no, name]) => ({
                    value: no,
                    label: f.customer || !name ? no : `${no} – ${name}`,
                  })),
                ]}
                value={f.sanction}
                // A disbursement of another sanction is cleared.
                onChange={(v) =>
                  setF((x) => ({
                    ...x,
                    sanction: v,
                    disbursement:
                      v && x.disbursement && !all.some((r) => unpadded(r.disbursementNo) === unpadded(x.disbursement) && unpadded(r.sanctionNo) === unpadded(v)) ? "" : x.disbursement,
                  }))
                }
                disabled={!report.rows}
                placeholder="All sanctions"
              />
            </label>
            <label className="field" data-size="md">
              <span>Disbursement</span>
              <Combo
                label="Disbursement"
                options={[
                  { value: "", label: "All disbursements" },
                  ...disbursements.map(([no, sanction]) => ({
                    value: no,
                    label: f.sanction || !sanction ? no : `${no} · sanction ${sanction}`,
                  })),
                ]}
                value={f.disbursement}
                onChange={set("disbursement")}
                disabled={!report.rows}
                placeholder="All disbursements"
              />
            </label>
            <div className="inv-criteria-shortcuts">
              <span className="inv-shortcuts-lbl">Presets:</span>
              <button
                type="button"
                className="inv-preset-btn"
                onClick={() => setMonthPreset(0)}
              >
                This Month
              </button>
              <button
                type="button"
                className="inv-preset-btn"
                onClick={() => setMonthPreset(-1)}
              >
                Last Month
              </button>
            </div>
            <div className="rc-criteria-actions">
              <Button
                type="button"
                secondary
                small
                onClick={() => setF(EMPTY)}
                disabled={JSON.stringify(f) === JSON.stringify(EMPTY)}
              >
                Clear Data
              </Button>
            </div>
          </div>
        )}
        {companies.error && (
          <p className="rc-err rc-criteria-note" role="alert">
            The company codes could not be loaded: {companies.error}{" "}
            <button
              type="button"
              className="text-button"
              onClick={loadCompanies}
            >
              Retry
            </button>
          </p>
        )}
        {badRange && (
          <p className="rc-err rc-criteria-note" role="alert">
            The "from" month is later than the "to" month.
          </p>
        )}
        {report.error && (
          <p className="rc-err rc-criteria-note" role="alert">
            The report could not be read from SAP: {report.error}{" "}
            <button type="button" className="text-button" onClick={reload}>
              Retry
            </button>
          </p>
        )}
      </Panel>

      <div className="ra-tabs-row">
        <div className="tabs" role="tablist">
          <button
            role="tab"
            aria-selected={tab === "tobe"}
            className={tab === "tobe" ? "active" : ""}
            onClick={() => setTab("tobe")}
          >
            To Be Invoiced{" "}
            <span className="ra-count">{invoiceCount(toBe)}</span>
          </button>
          <button
            role="tab"
            aria-selected={tab === "invoiced"}
            className={tab === "invoiced" ? "active" : ""}
            onClick={() => setTab("invoiced")}
          >
            Invoiced <span className="ra-count">{invoiceCount(invoiced)}</span>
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

      <Panel
        className="rc-card"
        title={tab === "tobe" ? "To Be Invoiced" : "Invoiced"}
        subtitle={
          tab === "tobe"
            ? "Dues and fees of LAS's disbursements falling due in the range that SAP has not posted yet, by customer and due month. Approve Finance runs TBB1 for each deal"
            : "Dues and fees SAP shows posted (TBB1 done), with the FI document SAP made for each"
        }
      >
        {(() => {
          // One toolbar row, as on every table: search and filters, the count, the
          // layout controls (with the table) and the actions last.
          const tools = (
            <>
              <div className="search">
                <Search size={15} />
                <input
                  aria-label="Search invoice report"
                  placeholder="Search by customer, sanction, disbursement, flow type…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <SearchSelect
                aria-label="Dues or fees"
                value={kind}
                onChange={(e) => setKind(e.target.value)}
              >
                {KINDS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </SearchSelect>
              {tab === "tobe" && selected.size > 0 && (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => setSelected(new Set())}
                >
                  Clear selection
                </button>
              )}
              <span className="table-count">
                {plural(invoiceCount(active), "invoice")}
              </span>
            </>
          );
          const toolsEnd = (
            <>
              <Button
                type="button"
                secondary
                small
                onClick={exportRows}
                disabled={!active.length}
              >
                Export
              </Button>
              {tab === "tobe" && (
                <Button
                  type="button"
                  small
                  disabled={!picked.length || !!posting}
                  onClick={() => setPosting(postingBatches(picked))}
                >
                  {/* "Approve Finance" (human, 2026-11-11: renamed from Post to Finance); the posting is unchanged. */}
                  Approve Finance{picked.length ? ` (${picked.length})` : ""}
                </Button>
              )}
            </>
          );
          const notes = (
            <>
              {/* Why a row cannot be picked: SAP blocks its flow for posting (human, 2026-10-15: every
                  flow of LAS's unsettled deals reads block reason 3, not released). */}
              {tab === "tobe" && blockedCount > 0 && (
                <p className="rc-err rc-criteria-note" role="note">
                  {plural(blockedCount, "flow")} of {toBe.length} cannot be
                  selected: SAP blocks {blockedCount === 1 ? "it" : "them"} for
                  posting (block reason {blockReasons}, not released for posting).
                  SAP releases a deal's flows once the deal is settled: drawdowns
                  approved from now on are settled at approval; deals approved
                  before need settling in SAP.
                </p>
              )}
              {pdfError && (
                <p className="rc-err rc-criteria-note" role="alert">
                  The invoice PDF could not be made: {pdfError}
                </p>
              )}
            </>
          );
          if (report.rows && active.length)
            return (
              <InvoiceTable
                key={tab}
                tools={tools}
                toolsEnd={toolsEnd}
                notes={notes}
                exportRef={exportRef}
                rows={active}
                invoiced={tab === "invoiced"}
                showGst={showGst}
                money={money}
                head={head}
                page={pages[tab]}
                setPage={page(tab)}
                selected={selected}
                onToggle={toggle}
                onView={(rows) =>
                  setDetail({ rows, invoiced: tab === "invoiced" })
                }
                onRef={(kind, row) => setRef({ kind, row })}
                onPdf={showPdf}
              />
            );
          return (
            <div className="data-table compact inv-data">
              <div className="table-tools">
                {tools}
                <div className="table-tools-end">{toolsEnd}</div>
              </div>
              {notes}
              {/* Reading the report: the table's shape, not a sentence (human, 2026-11-19). */}
              {report.loading ? (
                <Skeleton variant="table" rows={4} cols={6} label="Reading the deals' dues and fees from SAP" />
              ) : (
              <div className="inv-empty-card">
                <div className="inv-empty-icon">
                  <Search size={22} />
                </div>
                <div className="inv-empty-title">
                  {!report.rows
                    ? report.loading
                      ? "Connecting to SAP…"
                      : badRange
                        ? "Invalid Month Range"
                        : "Selection Required"
                    : all.length === 0
                      ? "No Records Found"
                      : "No Invoices"}
                </div>
                <p className="panel-note rc-empty-note inv-empty-desc">
                  {!report.rows
                    ? report.loading
                      ? "Reading the report from SAP…"
                      : badRange
                        ? "Correct the due months to read the report."
                        : "Choose a Company Code and a Due Date range above; the report loads automatically."
                    : all.length === 0
                      ? "LAS's disbursements have no dues or fees in SAP falling due in this range."
                      : tab === "tobe"
                        ? "Nothing left to invoice for these criteria. The Invoiced tab has what SAP has posted."
                        : "Nothing invoiced yet for these criteria."}
                </p>
                {!report.rows && !badRange && !report.loading && (
                  <Button
                    type="button"
                    small
                    secondary
                    onClick={() => setMonthPreset(0)}
                  >
                    Set Current Month
                  </Button>
                )}
              </div>
              )}
            </div>
          );
        })()}
        {tab === "invoiced" && report.documentsError && (
          <p className="rc-err rc-criteria-note" role="alert">
            The FI documents could not be read from SAP: {report.documentsError}
          </p>
        )}
        {tab === "invoiced" && report.registerError && (
          <p className="rc-err rc-criteria-note" role="alert">
            The invoice numbers could not be read from SAP (ZFS_LAS_WEB_T010): {report.registerError}
          </p>
        )}
      </Panel>

      {detail && <DetailModal {...detail} onClose={() => setDetail(null)} />}
      {ref && (
        <InvoiceRefModal open={ref} rows={all} onClose={() => setRef(null)} />
      )}
      {viewer && (
        <PdfViewer
          title="Invoice"
          subtitle={`${viewer.customer} · Invoice No. ${viewer.files[viewer.at].invoiceNo || "not issued by SAP yet"}`}
          url={viewer.files[viewer.at].url}
          fileName={viewer.files[viewer.at].name}
          onClose={closePdf}
        >
          {/* A group of more than one invoice (its dues, each fee alone): which one is shown. */}
          {viewer.files.length > 1 && (
            <div
              className="tabs memo-picks"
              role="tablist"
              aria-label="Invoices"
            >
              {viewer.files.map((f, i) => (
                <button
                  key={f.url}
                  role="tab"
                  aria-selected={i === viewer.at}
                  className={i === viewer.at ? "active" : ""}
                  onClick={() => setViewer((v) => ({ ...v, at: i }))}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}
        </PdfViewer>
      )}
      {posting && (
        <PostModal
          batches={posting}
          onCancel={() => setPosting(null)}
          onDone={(results) => {
            setPosting(null);
            setSelected(new Set());
            setResult(results);
            reload();
          }}
        />
      )}
      {result && (
        <ResultModal
          results={result}
          onClose={() => setResult(null)}
          onInvoiced={() => {
            setResult(null);
            setTab("invoiced");
          }}
        />
      )}
    </div>
  );
}

/* The grouped table: one group per customer and due month, its first row with the checkbox
   (To Be Invoiced) and View, a subtotal under a group of more than one row. */
/* A number that opens its popup; a blank one stays a dash. */
const RefLink = ({ value, label, onOpen }) =>
  value ? (
    <button
      type="button"
      className="table-link"
      aria-label={`${label} ${value} details`}
      onClick={onOpen}
    >
      {value}
    </button>
  ) : (
    "—"
  );

function InvoiceTable({
  tools,
  toolsEnd,
  notes,
  rows,
  invoiced,
  showGst,
  money,
  head,
  page,
  setPage,
  selected,
  onToggle,
  onView,
  onRef,
  onPdf,
  exportRef,
}) {
  const allCols = [
    { key: "customer", label: "Customer No" },
    { key: "customerName", label: "Customer Name" },
    { key: "sanctionNo", label: "Sanction No" },
    { key: "disbursementNo", label: "Disb No" },
    { key: "productType", label: "Product Type" },
    { key: "flowType", label: "Flow Type", export: flowText },
    { key: "dueDate", label: "Due Date", export: (r) => date(r.dueDate) },
    { key: "amount", label: head("Due Amt"), amount: true },
    ...(showGst
      ? [
          { key: "cgst", label: head("CGST"), amount: true },
          { key: "sgst", label: head("SGST"), amount: true },
          { key: "igst", label: head("IGST"), amount: true },
        ]
      : []),
    { key: "interestRate", label: "Interest Rate", numeric: true },
    { key: "calcMethod", label: "Int Calc Method" },
    { key: "currency", label: "Currency" },
    ...(invoiced
      ? [
          // SAP's invoice number (ZFS_LAS_WEB_T010), given at Post to Finance.
          { key: "invoiceNo", label: "Invoice No", export: (r) => r.invoiceNo || "" },
          { key: "documents", label: "FI Document", export: docsText },
        ]
      : []),
    { key: "invoiced", label: "Status", export: postingStatusText },
  ];
  const control = useTableLayout(
    `invoice-report-${invoiced ? "invoiced" : "pending"}`,
    allCols,
  );
  const cols = control.shown;
  // The penal line's amount opens the DPD report's breakdown of it.
  const [penalOpen, setPenalOpen] = useState(null);
  const list = sortRows(rows, allCols, { ...control.layout, subtotals: [] });
  const groups = groupsOf(list),
    count = Math.max(1, Math.ceil(groups.length / PAGE)),
    current = Math.min(page, count - 1);
  const visible = groups.slice(current * PAGE, (current + 1) * PAGE),
    onPage = visible.flatMap((g) => g.rows).filter(postable);
  const pageChecked =
    onPage.length > 0 && onPage.every((r) => selected.has(r.id));
  useEffect(() => setPage(0), [JSON.stringify(control.layout)]);
  const exportLayout = () => {
    const records = list.map((r) =>
      Object.fromEntries(
        cols.map((c) => {
          const source = allCols.find((x) => x.key === c.key),
            v = columnValue(source, r);
          return [c.key, additive(c) ? amountNumber(source, v) : v];
        }),
      ),
    );
    const labelKey = cols.find((c) => !additive(c))?.key;
    records.push(
      Object.fromEntries(
        cols.map((c) => [
          c.key,
          c.key === labelKey
            ? "Totals"
            : additive(c)
              ? totalText(
                  allCols.find((x) => x.key === c.key),
                  rows,
                )
              : "",
        ]),
      ),
    );
    csv(
      invoiced
        ? "Invoice report - Invoiced"
        : "Invoice report - To Be Invoiced",
      cols.map((c) => ({ ...c, export: undefined })),
      records,
    );
  };
  if (exportRef) exportRef.current = exportLayout;
  const value = (r, c) => {
    switch (c.key) {
      case "sanctionNo":
        return (
          <RefLink
            value={r.sanctionNo}
            label="Sanction"
            onOpen={() => onRef("sanction", r)}
          />
        );
      case "disbursementNo":
        return (
          <RefLink
            value={r.disbursementNo}
            label="Disbursement"
            onOpen={() => onRef("disbursement", r)}
          />
        );
      case "flowType":
        return (
          <>
            <span className={"inv-chip" + (r.kind === "Due" ? "" : " fee")}>
              {r.flowType}
            </span>
            {r.flowName}
          </>
        );
      case "dueDate":
        return date(r.dueDate);
      case "amount":
        if (r.penalLine && r.penalBreakdowns?.length)
          return (
            <button type="button" className="dpd-hotspot" title="See the dues behind the penal charges" onClick={() => setPenalOpen(r.penalBreakdowns[0])}>
              {money(r.amount)}
            </button>
          );
      // falls through
      case "cgst":
      case "sgst":
      case "igst":
        return money(r[c.key]);
      case "interestRate":
        return rate(r);
      case "documents":
        return docsText(r) || "—";
      case "invoiced":
        if (r.penalLine) return <span className="inv-pill pending">Posts with the dues</span>;
        return (
          <span
            className={
              "inv-pill " +
              (r.invoiced ? "posted" : r.blocked ? "blocked" : "pending")
            }
          >
            {postingStatusText(r)}
          </span>
        );
      default:
        return dash(r[c.key]);
    }
  };
  return (
    <div
      className={
        "data-table compact inv-data" +
        (control.layout.density === "comfortable" ? " layout-comfortable" : "")
      }
    >
      <div className="table-tools">
        {tools}
        {/* Layout and the buttons at the right, as every table (components/Table.jsx). */}
        <div className="table-tools-end">
          <LayoutToolbar
            control={control}
            grouping={false}
            units={false}
            inline
          />
          {toolsEnd}
        </div>
      </div>
      {notes}
      <div className="table-wrap">
        <table className="inv-table">
          <thead>
            <tr>
              {!invoiced && (
                <th className="inv-chk">
                  <input
                    type="checkbox"
                    aria-label="Select every invoice on this page"
                    checked={pageChecked}
                    disabled={!onPage.length}
                    onChange={(e) =>
                      onToggle(
                        visible.flatMap((g) => g.rows),
                        e.target.checked,
                      )
                    }
                  />
                </th>
              )}
              <th className="inv-act">Action</th>
              {cols.map((c) => (
                <th
                  key={c.key}
                  className={c.numeric || c.amount ? "numeric" : undefined}
                  aria-sort={
                    control.layout.sort.find((s) => s.col === c.key)
                      ? control.layout.sort.find((s) => s.col === c.key).desc
                        ? "descending"
                        : "ascending"
                      : undefined
                  }
                >
                  <button type="button" onClick={() => control.sortBy(c.key)}>
                    {c.label}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((g) => {
              const eligible = g.rows.filter(postable),
                checked =
                  eligible.length > 0 &&
                  eligible.every((r) => selected.has(r.id)),
                r0 = g.rows[0],
                // Each drawdown's flows together, its penal line after its last flow.
                blocks = drawdownBlocksOf(g.rows),
                flow = blocks.flat(),
                penalAfter = new Map(
                  blocks.flatMap((b) => {
                    const p = penalLinesOf(b)[0];
                    return p ? [[b[b.length - 1].id, penalRowOf(b[b.length - 1], p)]] : [];
                  }),
                );
              return (
                <React.Fragment key={g.key}>
                  {flow.map((r, i) => (
                    <React.Fragment key={r.id}>
                    <tr
                      className={"inv-row" + (i === 0 ? " inv-first" : "")}
                    >
                      {!invoiced && (
                        <td className="inv-chk">
                          {i === 0 && (
                            <input
                              type="checkbox"
                              aria-label={`Select ${r0.customerName || r0.customer} ${monthLabel(r0.dueDate)}`}
                              checked={checked}
                              disabled={!eligible.length}
                              title={
                                eligible.length
                                  ? undefined
                                  : "SAP blocks these flows for posting"
                              }
                              onChange={(e) =>
                                onToggle(g.rows, e.target.checked)
                              }
                            />
                          )}
                        </td>
                      )}
                      {/* The same two actions on both tabs (human, 2026-10-29): the PDF needs SAP's
                          invoice number, so before posting it is shown, but off. */}
                      <td className="inv-act">
                        {i === 0 ? (
                          <span className="inv-act-buttons">
                            <button
                              type="button"
                              className="rc-row-action"
                              onClick={() => onView(g.rows)}
                            >
                              View
                            </button>
                            <button
                              type="button"
                              className="rc-row-action"
                              aria-label={`Invoice PDF ${r0.customerName || r0.customer} ${monthLabel(r0.dueDate)}`}
                              disabled={!invoiced}
                              title={invoiced ? undefined : "The invoice PDF is available once Finance is approved"}
                              onClick={() => onPdf(g.rows)}
                            >
                              PDF
                            </button>
                          </span>
                        ) : (
                          <span className="inv-flow-sub" title={"Flow " + (i + 1) + " of " + g.rows.length}>
                            └
                          </span>
                        )}
                      </td>
                      {cols.map((c) => (
                        <td
                          key={c.key}
                          className={
                            c.amount || c.numeric ? "numeric" : undefined
                          }
                        >
                          {value(r, c)}
                        </td>
                      ))}
                    </tr>
                    {penalAfter.get(r.id) && (
                      <tr className="inv-row inv-penal-row">
                        {!invoiced && <td className="inv-chk" />}
                        <td className="inv-act" />
                        {cols.map((c) => (
                          <td key={c.key} className={c.amount || c.numeric ? "numeric" : undefined}>
                            {value(penalAfter.get(r.id), c)}
                          </td>
                        ))}
                      </tr>
                    )}
                    </React.Fragment>
                  ))}
                  {g.rows.length > 1 && (
                    <tr className="inv-subtotal">
                      <td colSpan={invoiced ? 1 : 2}>
                        {r0.customerName || r0.customer} (
                        {monthLabel(r0.dueDate)}) ·{" "}
                        {plural(g.rows.length, "flow")}
                      </td>
                      {cols.map((c) => (
                        <td
                          key={c.key}
                          className={additive(c) ? "numeric" : undefined}
                        >
                          {additive(c)
                            ? totalText(
                                allCols.find((x) => x.key === c.key),
                                g.rows,
                              )
                            : ""}
                        </td>
                      ))}
                    </tr>
                  )}
                </React.Fragment>
              );
            })}
          </tbody>
          {/* The filtered total on the total colour, its label across the checkbox and
              Action columns so each figure sits under its own heading. */}
          <tfoot>
            <tr className="total-row">
              <td colSpan={invoiced ? 1 : 2} className="inv-total-label">
                Totals
              </td>
              {cols.map((c) => (
                <td
                  key={c.key}
                  className={additive(c) ? "numeric r num" : undefined}
                >
                  {additive(c)
                    ? totalText(
                        allCols.find((x) => x.key === c.key),
                        rows,
                      )
                    : ""}
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>
      <footer className="table-footer">
        <span>
          Showing {groups.length ? current * PAGE + 1 : 0}–
          {Math.min((current + 1) * PAGE, groups.length)} of{" "}
          {plural(groups.length, "group")} ({plural(rows.length, "flow")})
        </span>
        <div>
          <button
            type="button"
            disabled={!current}
            onClick={() => setPage(current - 1)}
          >
            Previous
          </button>
          <span>
            {current + 1} / {count}
          </span>
          <button
            type="button"
            disabled={current >= count - 1}
            onClick={() => setPage(current + 1)}
          >
            Next
          </button>
        </div>
      </footer>
      {penalOpen && <PenalBreakdown row={penalOpen} keyDate={penalOpen.keyDate} unit={penalOpen.currency || "INR"} onClose={() => setPenalOpen(null)} />}
    </div>
  );
}

/* View: a group's flows in full (the prototype's Due / Fee Detail and Invoice Detail). */
export function DetailModal({ rows, invoiced, onClose }) {
  const r0 = rows[0];
  const gst = rows.some((r) => gstOf(r) > 0);
  return (
    <Modal
      title={invoiced ? "Invoice Detail" : "Due / Fee Detail"}
      subtitle={`${r0.customer}${r0.customerName ? ` – ${r0.customerName}` : ""} · ${monthLabel(r0.dueDate)} · ${plural(rows.length, "flow")}`}
      onClose={onClose}
      wide="full"
    >
      {/* Keep related figures together instead of squeezing fourteen columns into one row. */}
      <div className="ra-modal-body inv-detail">
        <h3 className="modal-table-heading">Flows and Amounts</h3>
        <div className="table-wrap">
        <table className="ra-t inv-detail-t">
          <thead>
            <tr>
              <th>Sanction No</th>
              <th>Disb No</th>
              <th>Drawdown No</th>
              <th>Product Type</th>
              <th>Flow Type</th>
              <th>Due Date</th>
              <th className="r">Amount (₹)</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{dash(r.sanctionNo)}</td>
                <td>
                  <b>{dash(r.disbursementNo)}</b>
                </td>
                <td>{dash(r.drawdownNo)}</td>
                <td className="wrap">
                  {[r.productType, r.productName].filter(Boolean).join(" – ") ||
                    "—"}
                </td>
                <td className="wrap">{flowText(r)}</td>
                <td>{date(r.dueDate)}</td>
                <td className="r ra-alloc">{num(r.amount)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={6}>
                <b>Total · {plural(rows.length, "flow")}</b>
              </td>
              <td className="r ra-alloc">
                {totalText({ key: "amount" }, rows)}
              </td>
            </tr>
          </tfoot>
        </table>
        </div>
        {penalLinesOf(rows).map((p) => (
          <p key={p.key} className="td-muted">
            Penal charges · Drawdown {dash(p.drawdownNo)} · Disb {p.disbursements.join(", ")} · <b>{num(p.amount)}</b> (posts to SAP with the dues)
          </p>
        ))}
        <h3 className="modal-table-heading">Tax, Calculation and Posting</h3>
        <div className="table-wrap">
          <table className="ra-t inv-detail-t">
            <thead><tr>
              <th>Disb No</th><th>Flow Type</th>
              {gst && <><th className="r">CGST (₹)</th><th className="r">SGST (₹)</th><th className="r">IGST (₹)</th></>}
              <th>GST flows</th><th className="r">Rate</th><th>Int Calc Method</th><th>SAP Posting Status</th>
              {invoiced && <th>FI Document</th>}
            </tr></thead>
            <tbody>{rows.map(r => <tr key={r.id}>
              <td>{dash(r.disbursementNo)}</td><td>{flowText(r)}</td>
              {gst && <><td className="r">{num(r.cgst)}</td><td className="r">{num(r.sgst)}</td><td className="r">{num(r.igst)}</td></>}
              <td>{r.gstFlows?.map(g => g.flowType).join(", ") || "—"}</td><td className="r">{rate(r)}</td><td>{dash(r.calcMethod)}</td>
              <td>{postingStatusText(r)} <span className="ra-muted">({dash(r.postingStatus)})</span></td>
              {invoiced && <td>{docsText(r) || "—"}</td>}
            </tr>)}</tbody>
            {gst && <tfoot><tr>
              <td colSpan={2}>Tax total</td><td className="r">{totalText({ key: "cgst" }, rows)}</td><td className="r">{totalText({ key: "sgst" }, rows)}</td><td className="r">{totalText({ key: "igst" }, rows)}</td>
              <td colSpan={invoiced ? 5 : 4} />
            </tr></tfoot>}
          </table>
        </div>
      </div>
      <footer className="modal-foot">
        <Button type="button" secondary onClick={onClose}>
          Close
        </Button>
      </footer>
    </Modal>
  );
}

/*
 * Post to Finance: each deal's picked flows, SAP's test run for each deal (run when the
 * dialog opens), then the real posting deal by deal on Confirm. A deal whose test run SAP
 * refused is not posted.
 */
export function PostModal({ batches, onCancel, onDone }) {
  const [checks, setChecks] = useState(() =>
    batches.map(() => ({ state: "checking" })),
  );
  const [progress, setProgress] = useState(null);
  const sending = useRef(false);
  const request = (b, testRun) => ({
    companyCode: b.companyCode,
    deal: b.deal,
    dueDate: b.dueDate,
    flowIds: b.flowIds,
    testRun,
  });

  useEffect(() => {
    let live = true;
    (async () => {
      for (const [i, b] of batches.entries()) {
        let check;
        try {
          const r = await postInvoice(request(b, true));
          check = {
            state: "ok",
            documents: r.documents || [],
            alsoDue: r.alsoDue || [],
            // The deal's penal charges for the bill (calculated month by month, not posted).
            penal: r.penal || null,
          };
        } catch (e) {
          check = {
            state: "error",
            message: e.message || "SAP refused the test run.",
          };
        }
        if (!live) return;
        setChecks((c) => c.map((x, j) => (j === i ? check : x)));
      }
    })();
    return () => {
      live = false;
    };
  }, []);

  const checking = checks.some((c) => c.state === "checking");
  const ready = batches.filter((_, i) => checks[i].state === "ok");
  const flows = ready.reduce((a, b) => a + b.rows.length, 0);
  const amount = postingTotalOf(ready.flatMap((b) => b.rows));
  const customers = new Set(
    batches.flatMap((b) => b.rows.map((r) => unpadded(r.customer))),
  );

  async function confirm() {
    if (sending.current) return;
    sending.current = true;
    const results = [];
    for (const [i, b] of batches.entries()) {
      if (checks[i].state !== "ok") {
        results.push({
          batch: b,
          ok: false,
          skipped: true,
          message: `Not posted: SAP refused the test run. ${checks[i].message}`,
        });
        continue;
      }
      setProgress({
        index: results.length + 1,
        total: batches.length,
        batch: b,
      });
      try {
        const r = await postInvoice(request(b, false));
        results.push({
          batch: b,
          ok: true,
          documents: r.documents || [],
          alsoDue: r.alsoDue || [],
          email: r.email,
          // SAP's invoice numbers for the flows posted, and what the register could not complete.
          invoiceNos: [...new Set([...(r.picked || []), ...(r.alsoDue || [])].map((f) => f.invoiceNo).filter(Boolean))],
          registerErrors: r.invoiceRegister?.errors || [],
        });
      } catch (e) {
        results.push({
          batch: b,
          ok: false,
          message: e.message || "SAP refused the posting.",
        });
      }
    }
    onDone(results);
  }

  return (
    <Modal
      title="Approve Finance"
      subtitle={`TBB1 for ${plural(batches.length, "disbursement")} · ${plural(customers.size, "customer")}`}
      onClose={progress ? () => {} : onCancel}
      wide="full"
    >
      <div className="ra-modal-body">
        <div className="ra-cards">
          {[
            [
              "Flows",
              batches.reduce((a, b) => a + b.rows.length, 0),
              "picked to post",
            ],
            [
              "Amount",
              num(postingTotalOf(batches.flatMap((b) => b.rows))),
              "with GST, penal posts with it",
              "blue",
            ],
            ["Disbursements", batches.length, "one TBB1 run each"],
            [
              "SAP test run",
              checking ? "Checking…" : `${ready.length} of ${batches.length}`,
              checking ? "asking SAP" : "deals SAP would post",
              ready.length === batches.length && !checking ? "green" : "",
            ],
          ].map(([label, value, sub, tone]) => (
            <div key={label} className={"ra-card" + (tone ? " " + tone : "")}>
              <span>{label}</span>
              <b>{value}</b>
              <small>{sub}</small>
            </div>
          ))}
        </div>
        {batches.map((b, i) => {
          const c = checks[i];
          const r0 = b.rows[0];
          return (
            <section
              key={b.companyCode + b.deal}
              className="ra-group"
              aria-label={`Disbursement ${b.deal}`}
            >
              <header>
                <b>
                  <span>Disb {b.deal}</span> {r0.customerName || r0.customer}
                  <span className="ra-muted">
                    {" "}
                    · Sanction {dash(r0.sanctionNo)} · posts up to{" "}
                    {date(b.dueDate)}
                  </span>
                </b>
                <span
                  className={"inv-check " + c.state}
                  role={c.state === "error" ? "alert" : undefined}
                >
                  {c.state === "checking" ? (
                    <>
                      <Loader label="Test run" /> SAP test run…
                    </>
                  ) : c.state === "ok" ? (
                    `SAP test run: ${plural(c.documents.length, "FI document")}`
                  ) : (
                    `SAP refused the test run: ${c.message}`
                  )}
                </span>
              </header>
              <table className="ra-t">
                <thead>
                  <tr>
                    <th>Flow Type</th>
                    <th>Due Date</th>
                    <th className="r">Amount (₹)</th>
                    <th className="r">GST (₹)</th>
                    <th className="r">Invoice Amount (₹)</th>
                  </tr>
                </thead>
                <tbody>
                  {b.rows.map((r) => (
                    <tr key={r.id}>
                      <td>{flowText(r)}</td>
                      <td>{date(r.dueDate)}</td>
                      <td className="r">{num(r.amount)}</td>
                      <td className="r">{gstOf(r) ? num(gstOf(r)) : "—"}</td>
                      <td className="r ra-alloc">{num(postingAmount(r))}</td>
                    </tr>
                  ))}
                  {/* The penal charges the bill will show: calculated, never posted, so not in the totals below. */}
                  {c.state === "ok" &&
                    (c.penal?.lines || []).map((l, k) => (
                      <tr key={`penal-${k}`} className="inv-penal-row">
                        <td>
                          1430 – Loan: Penal Charges ({date(l.from)} to {date(l.to)}, {l.days} {l.days === 1 ? "day" : "days"})
                          <span className="td-muted"> · calculated, not posted</span>
                        </td>
                        <td>{date(l.dueDate)}</td>
                        <td className="r">{num(l.amount)}</td>
                        <td className="r">—</td>
                        <td className="r">—</td>
                      </tr>
                    ))}
                </tbody>
                <TableTotals
                  rows={b.rows}
                  columns={[
                    null,
                    null,
                    { key: "amount" },
                    { key: "gst", export: gstOf },
                    { key: "invoiceAmount", export: postingAmount },
                  ]}
                />
              </table>
              {c.state === "ok" && Number(c.penal?.total) > 0 && (
                <p className="panel-note">
                  Penal charges {num(c.penal.total)} are calculated up to {date(c.penal.asOf)} and posted to SAP as flow 1430 with these dues when you post. Bill total
                  including penal: {num(postingTotalOf(b.rows) + Number(c.penal.total))}.
                </p>
              )}
              {c.state === "ok" && c.alsoDue.length > 0 && (
                <div className="inv-also" role="note">
                  <b>
                    TBB1 posts the deal's unposted flows due up to{" "}
                    {date(b.dueDate)}, so SAP may also post:
                  </b>
                  <ul>
                    {c.alsoDue.map((x) => (
                      <li key={x.id}>
                        {x.flowType}
                        {x.flowName ? ` – ${x.flowName}` : ""} due{" "}
                        {date(x.dueDate)}, {num(x.amount)}
                        {x.paidOut && (
                          <em> (money paid out, the disbursement)</em>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          );
        })}
        {progress && (
          <p className="panel-note" role="status">
            <Loader label="Posting" /> Posting disbursement{" "}
            {progress.batch.deal} ({progress.index} of {progress.total}) through
            TBB1… Please keep this window open.
          </p>
        )}
      </div>
      <footer className="modal-foot ra-foot">
        <small>
          SAP's flows are checked again before each deal is posted; a deal SAP
          refused in the test run is not posted.
        </small>
        <div>
          <Button
            type="button"
            secondary
            onClick={onCancel}
            disabled={!!progress}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={confirm}
            loading={!!progress}
            disabled={checking || !ready.length}
          >
            {progress
              ? "Posting…"
              : `Post ${plural(flows, "flow")} · ${num(amount)}`}
          </Button>
        </div>
      </footer>
    </Modal>
  );
}

/* Posting Result: per deal, SAP's FI documents or its refusal. */
export function ResultModal({ results, onClose, onInvoiced }) {
  const ok = results.filter((r) => r.ok),
    bad = results.filter((r) => !r.ok);
  const docs = ok.reduce((a, r) => a + r.documents.length, 0);
  const amount = postingTotalOf(ok.flatMap((r) => r.batch.rows));
  return (
    <Modal
      title={
        !bad.length
          ? "All flows posted"
          : !ok.length
            ? "Posting failed"
            : `${ok.length} of ${results.length} disbursements posted`
      }
      subtitle={`${plural(docs, "FI document")} created${bad.length ? ` · ${bad.length} failed` : ""}`}
      onClose={onClose}
      wide="full"
    >
      <div className="ra-modal-body">
        <div className="ra-cards">
          {[
            ["Amount Posted", num(amount), "with GST", "blue"],
            ["Posted", ok.length, "disbursements", ok.length ? "green" : ""],
            ["Failed", bad.length, "disbursements"],
            ["FI Documents", docs, "made by SAP"],
          ].map(([label, value, sub, tone]) => (
            <div key={label} className={"ra-card" + (tone ? " " + tone : "")}>
              <span>{label}</span>
              <b>{value}</b>
              <small>{sub}</small>
            </div>
          ))}
        </div>
        {ok.length > 0 && (
          <table className="ra-t">
            <thead>
              <tr>
                <th>Customer</th>
                <th>Sanction No</th>
                <th>Disb No</th>
                <th>Posted up to</th>
                <th>Flows</th>
                <th className="r">Amount (₹)</th>
                <th>Invoice No</th>
                <th>FI Documents</th>
                <th>Customer email</th>
              </tr>
            </thead>
            <tbody>
              {ok.map(({ batch: b, documents, email, invoiceNos = [], registerErrors = [] }) => (
                <tr key={b.companyCode + b.deal}>
                  <td>
                    <b>{b.rows[0].customer}</b>{" "}
                    <span className="ra-muted">{b.rows[0].customerName}</span>
                  </td>
                  <td>{dash(b.rows[0].sanctionNo)}</td>
                  <td>{b.deal}</td>
                  <td>{date(b.dueDate)}</td>
                  <td>{b.rows.map((r) => r.flowType).join(", ")}</td>
                  <td className="r ra-alloc">{num(b.amount)}</td>
                  <td>
                    {invoiceNos.length ? invoiceNos.join(", ") : <span className="ra-muted">—</span>}
                    {registerErrors.length > 0 && (
                      <div className="rc-err" role="alert">
                        Posted, but the invoice register was not completed for {registerErrors.join("; ")}.
                      </div>
                    )}
                  </td>
                  <td>
                    {documents.length ? (
                      documents
                        .map((d) => `${d.accountingDocument}/${d.fiscalYear}`)
                        .join(", ")
                    ) : (
                      <span className="ra-muted">
                        SAP found nothing to post
                      </span>
                    )}
                  </td>
                  {/* The invoice PDFs emailed to the customer (server: approval-mail.mjs), or why not. */}
                  <td>
                    {email?.note ? (
                      <>
                        <span className={email.sent ? undefined : "ra-muted"}>
                          {email.note}
                        </span>
                        {email.previewUrl && (
                          <>
                            {" "}
                            <a
                              href={email.previewUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              Open the email
                            </a>
                          </>
                        )}
                      </>
                    ) : (
                      <span className="ra-muted">—</span>
                    )}
                  </td>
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
                null,
                {
                  key: "amount",
                  export: (r) => r.batch.amount,
                  currency: (r) => r.batch.rows[0]?.currency || "INR",
                },
                null,
                null,
                null,
              ]}
            />
          </table>
        )}
        {bad.map((r) => (
          <div
            key={r.batch.companyCode + r.batch.deal}
            className="ra-notposted"
            role="alert"
          >
            <span>Disbursement {r.batch.deal} — not posted</span>
            <span>{r.message}</span>
          </div>
        ))}
      </div>
      <footer className="modal-foot ra-foot">
        <small>
          Posted flows are on the Invoiced tab once SAP shows them posted.
        </small>
        <div>
          <Button type="button" secondary onClick={onInvoiced}>
            Go to Invoiced
          </Button>
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        </div>
      </footer>
    </Modal>
  );
}
