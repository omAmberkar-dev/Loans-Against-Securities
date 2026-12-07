/*
 * Prepayment Approval: the checker's Prepayment screen (the SAP prototype "Prepayment
 * Approval Workbench", ZFS_LMSDEMO_R022 and its HTML, given by the human on 2026-10-15), on
 * the requests of ZFS_LAS_WEB_T014. Single approval only (human, 2026-10-15).
 *
 *   header     Pending, Approved, Rejected and Pushed Back counts, of the type shown (each a filter)
 *   panel      Prepayment Requests: the record count, Actual / Crores and Refresh; the filter
 *              bar: Co. Code (9990 by default), Status (Pending by default, with counts),
 *              Prepayment Type, Prepayment Date on / before / after, search
 *   list       one row per request: Approve on a pending one, View on a decided one
 *   review     the maker's Create Prepayment pop-up, every field read-only, worked out again
 *              on SAP's latest data with the checks that decide whether it can be approved
 *              (Prepayment.jsx RequestReview); Approve posts the 1108 MainFlows and sets the
 *              request 02, Reject needs a reason and sets it 03, Push Back needs remarks
 *              and sets it 04 (back to the maker, who edits and resubmits it)
 */
import React, { useEffect, useState } from "react";
import { SearchSelect } from "../../components/Combo.jsx";
import { DEFAULT_COMPANY_CODE } from "../../utils/companyCode.js";
import { getCompanyCodes, getPrepaymentBook } from "../../api/endpoints.js";
import { Button } from "../../components/Button.jsx";
import { Panel } from "../../components/Panel.jsx";
import { Table } from "../../components/Table.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { date, figure, num } from "../../utils/format.js";
import { ALLOCATION_METHODS, FULL, PREPAYMENT_TYPES, labelOf } from "../../../server/services/prepayment.mjs";
import { EMPTY_BOOK, PILL_TONE, REQUEST_STATUS, RequestReview, STATUS_PILL, useHotspots } from "./Prepayment.jsx";
import { StatusBadge } from "../../components/Badge.jsx";
import "./collections.css";
import { Skeleton } from "../../components/Skeleton.jsx";

const dash = (v) => (v === undefined || v === null || v === "" ? "—" : v);
const cr = (p) => `${((p || 0) / 1e9).toFixed(2)} Cr`;
const DEFAULT_COMPANY = DEFAULT_COMPANY_CODE;
/* All, Approved, Pending, Pushed Back (a reversal) and Rejected, as every page's tabs (human,
   2026-11-09), and All to start with. */
const STATUS_OPTIONS = [
  ["ALL", "All Status"],
  ["02", "Approved"],
  ["01", "Pending"],
  ["04", "Pushed Back"],
  ["03", "Rejected"],
];
/* A part-approved request (an Approve that stopped part-way) still waits for the checker. */
const waiting = (r) => r.status === "01" || r.status === "mixed";

export function PrepaymentApproval() {
  const { checker, user } = useWorkspace();
  const hot = useHotspots();
  const [companyCode, setCompanyCode] = useState("");
  const [companies, setCompanies] = useState([]);
  const [status, setStatus] = useState("ALL");
  const [type, setType] = useState("ALL");
  const [dateMode, setDateMode] = useState("all");
  const [dateValue, setDateValue] = useState("");
  const [search, setSearch] = useState("");
  const [crores, setCrores] = useState(false);
  const [book, setBook] = useState({ ...EMPTY_BOOK, loading: true });
  const [open, setOpen] = useState(null);

  const money = (p) => (crores ? cr(p) : num((p || 0) / 100));
  const head = (label) => (crores ? `${label} (Cr)` : `${label} (₹)`);

  useEffect(() => {
    getCompanyCodes()
      .then((r) => {
        const list = (r.records || []).map((c) => ({ code: c.code, name: c.name }));
        setCompanies(list);
        setCompanyCode((x) => x || (list.some((c) => c.code === DEFAULT_COMPANY) ? DEFAULT_COMPANY : list[0]?.code || ""));
      })
      .catch(() => setBook({ ...EMPTY_BOOK, loading: false, error: "SAP's company codes could not be read." }));
  }, []);
  async function load(cc = companyCode) {
    if (!cc) return;
    setBook((b) => ({ ...b, loading: true, error: "" }));
    try {
      const r = await getPrepaymentBook(cc);
      setBook({ disbursements: r.disbursements || [], flows: r.flows || [], receipts: r.receipts || [], requests: r.requests || [], pending: r.pending || [], loading: false, for: cc });
    } catch (e) {
      setBook({ ...EMPTY_BOOK, loading: false, error: e.message });
    }
  }
  useEffect(() => {
    load();
  }, [companyCode]);

  /* The review works on the book as of the request's own Prepayment Date, as the server does at Approve:
     the list's book is as of today, so a receipt dated on the Prepayment Date (after today) is not in it
     and the request showed no Available Excess ("Total Prepayment Amount exceeds Available Excess Amount"). */
  const [reviewBook, setReviewBook] = useState(null);
  useEffect(() => {
    const r = open && book.requests.find((x) => x.id === open);
    setReviewBook(null);
    if (!r) return undefined;
    let live = true;
    getPrepaymentBook(r.companyCode, r.prepaymentDate)
      .then((x) => live && setReviewBook({ disbursements: x.disbursements || [], flows: x.flows || [], receipts: x.receipts || [], requests: x.requests || [], pending: x.pending || [], loading: false, for: r.companyCode }))
      .catch(() => live && setReviewBook(book));
    return () => {
      live = false;
    };
  }, [open]);

  const ready = !book.loading && !book.error && book.for === companyCode;
  const ofType = book.requests.filter((r) => type === "ALL" || r.prepaymentType === type);
  const counts = { ALL: ofType.length, "01": 0, "02": 0, "03": 0, "04": 0 };
  for (const r of ofType) counts[waiting(r) ? "01" : r.status] += 1;
  const q = search.trim().toLowerCase();
  const rows = ofType
    .filter((r) => status === "ALL" || r.status === status || (status === "01" && waiting(r)))
    .filter((r) => {
      if (dateMode === "all" || !dateValue) return true;
      return dateMode === "on" ? r.prepaymentDate === dateValue : dateMode === "before" ? r.prepaymentDate < dateValue : r.prepaymentDate > dateValue;
    })
    .filter((r) => !q || [r.prepaymentNo, r.customer, r.customerName, r.sanctionNo, r.disbursementNo, r.createdBy, r.remarks].join(" ").toLowerCase().includes(q))
    .map((r) => ({
      ...r,
      typeText: labelOf(PREPAYMENT_TYPES, r.prepaymentType),
      methodText: r.prepaymentType === FULL ? "—" : labelOf(ALLOCATION_METHODS, r.method) || dash(r.method),
      statusText: REQUEST_STATUS[r.status] || r.status,
    }));

  return (
    <div className="ra-page">
      {/* Each total is also a filter: a click lists those requests, a second click all of them. */}
      <div className="ra-kpis pa-kpis" role="group" aria-label="Totals - click to filter the list">
        {[
          ["02", "Approved", counts["02"]],
          ["01", "Pending", counts["01"]],
          ["04", "Pushed Back", counts["04"]],
          ["03", "Rejected", counts["03"]],
        ].map(([code, label, value]) => (
          <button
            key={code}
            type="button"
            className={status === code ? "active" : ""}
            aria-pressed={status === code}
            title={status === code ? "Show all statuses" : `Show the ${label.toLowerCase()} requests`}
            onClick={() => setStatus(status === code ? "ALL" : code)}
          >
            <span>{label}</span>
            <b>{ready ? figure(value) : "—"}</b>
          </button>
        ))}
      </div>

      <Panel
        className="rc-card pa-panel"
        title="Prepayment Requests"
        action={
          <div className="ra-actions">
            <div className="ra-unit" role="group" aria-label="Amounts in">
              <span>Amt:</span>
              <button type="button" className={!crores ? "active" : ""} onClick={() => setCrores(false)}>
                Actual
              </button>
              <button type="button" className={crores ? "active" : ""} onClick={() => setCrores(true)}>
                Crores
              </button>
            </div>
            <span className="pa-count">{ready ? `${rows.length} record${rows.length === 1 ? "" : "s"}` : "…"}</span>
            <Button type="button" secondary onClick={() => load()} title="Reload the requests from SAP">
              Refresh
            </Button>
          </div>
        }
      >
        {book.loading && (
          <Skeleton variant="table" rows={4} label="Loading the prepayment requests from SAP" />
        )}
        {book.error && (
          <p className="rc-err rc-criteria-note" role="alert">
            {book.error}{" "}
            <button type="button" className="text-button" onClick={() => load()}>
              Retry
            </button>
          </p>
        )}
        <Table
          showSearch={false}
          toolsFilters={
            <>
              <SearchSelect aria-label="Co. Code" value={companyCode} onChange={(e) => setCompanyCode(e.target.value)}>
                <option value="">Select company code…</option>
                {companies.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name ? `${c.code} - ${c.name}` : c.code}
                  </option>
                ))}
              </SearchSelect>
              <SearchSelect aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
                {STATUS_OPTIONS.map(([v, label]) => (
                  <option key={v} value={v}>
                    {counts[v] ? `${label} (${counts[v]})` : label}
                  </option>
                ))}
              </SearchSelect>
              <SearchSelect aria-label="Prepayment Type" value={type} onChange={(e) => setType(e.target.value)}>
                <option value="ALL">All Types</option>
                {PREPAYMENT_TYPES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </SearchSelect>
              <SearchSelect aria-label="Prepayment Date filter" value={dateMode} onChange={(e) => setDateMode(e.target.value)}>
                <option value="all">All Dates</option>
                <option value="on">Prepayment Date On</option>
                <option value="before">Prepayment Date Before</option>
                <option value="after">Prepayment Date After</option>
              </SearchSelect>
              {dateMode !== "all" && <input type="date" aria-label="Prepayment Date value" value={dateValue} onChange={(e) => setDateValue(e.target.value)} />}
              <input className="pa-search" aria-label="Search prepayments" placeholder="Search prepayment no, customer, sanction, disbursement…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </>
          }
          cols={[
            {
              key: "action",
              label: "Action",
              render: (r) =>
                waiting(r) && checker ? (
                  <button type="button" className="pa-approve" onClick={() => setOpen(r.id)}>
                    Approve
                  </button>
                ) : (
                  <button type="button" className="rc-row-action" onClick={() => setOpen(r.id)}>
                    View
                  </button>
                ),
              export: () => "",
            },
            { key: "customer", label: "Customer No.", render: (r) => hot.customer(r.customer), export: (r) => r.customer },
            { key: "customerName", label: "Customer Name", render: (r) => dash(r.customerName) },
            { key: "sanctionNo", label: "Sanction No.", render: (r) => hot.sanction(r.companyCode, r.sanctionNo), export: (r) => r.sanctionNo },
            { key: "sanctionName", label: "Sanction Name", render: (r) => dash(r.sanctionName) },
            { key: "disbursementNo", label: "Disbursement No.", render: (r) => hot.disbursement(r.companyCode, r.disbursementNo), export: (r) => r.disbursementNo },
            { key: "prepaymentNo", label: "Prepayment No." },
            { key: "typeText", label: "Type" },
            { key: "prepaymentDate", label: "Prepayment Date", render: (r) => date(r.prepaymentDate), export: (r) => date(r.prepaymentDate) },
            { key: "revisedEndDate", label: "Revised End Date", render: (r) => (r.revisedEndDate ? date(r.revisedEndDate) : "—"), export: (r) => (r.revisedEndDate ? date(r.revisedEndDate) : "") },
            { key: "prepay", label: head("Prepayment Amt"), numeric: true, render: (r) => money(r.prepay), export: (r) => r.prepay / 100 },
            { key: "charges", label: head("Charges"), numeric: true, render: (r) => money(r.charges), export: (r) => r.charges / 100 },
            { key: "gst", label: head("GST"), numeric: true, render: (r) => money(r.gst), export: (r) => r.gst / 100 },
            { key: "total", label: head("Total Amount"), numeric: true, render: (r) => money(r.total), export: (r) => r.total / 100 },
            { key: "methodText", label: "Method" },
            { key: "statusText", label: "Status", render: (r) => <StatusBadge tone={PILL_TONE[STATUS_PILL[r.status] || "pending"]}>{r.statusText}</StatusBadge> },
            { key: "createdBy", label: "Created By", render: (r) => dash(r.createdBy) },
            { key: "createdDate", label: "Created On", render: (r) => (r.createdDate ? date(r.createdDate) : "—"), export: (r) => (r.createdDate ? date(r.createdDate) : "") },
          ]}
          rows={rows}
          name="Prepayment requests"
          filterColumns={["customerName", "methodText"]}
          onRow={(r) => setOpen(r.id)}
        />
        {ready && rows.length === 0 && (
          <p className="panel-note rc-empty-note">{book.requests.length ? "No records match the current filters." : "No prepayment requests returned for this company code."}</p>
        )}
      </Panel>

      {open && reviewBook && <RequestReview book={reviewBook} id={open} checker={checker} user={user} onClose={() => setOpen(null)} onDone={() => (setOpen(null), load())} />}
    </div>
  );
}
