/*
 * Tab 2: the drawdown register, by status (Pending, Approved, Reversed, Rejected: Tabs.jsx
 * StatusTabs), with one search across every column (no per-column filters: human,
 * 2026-10-27) and sorting.
 * Rows are GET /api/sap/drawdowns records (loanService.js drawdownRows). The Drawdown No (the
 * TRM deal SAP makes on approval) is the link to the drawdown's detail; before approval it
 * reads "Not assigned yet", with why. The Drawdown Request ID is SAP's SrNo; a row SAP has
 * not numbered shows the LAS request it is, marked as such, never an invented
 * number. A reversed drawdown is corrected from its detail (Edit & Resubmit there), as an
 * application is from the Sanction screen; the list has no Action column.
 */
import { alphaOut } from "../../utils/sapNumber.js";
import React, { useEffect, useState } from "react";
import { Badge } from "../../components/Badge.jsx";
import { Loader } from "../../components/Loader.jsx";
import { StatusTabs, inStatusTab } from "../../components/Tabs.jsx";
import { Table } from "../../components/Table.jsx";
import { INTEREST_CATEGORIES, labelOf } from "./drawdownCodes.js";
import { fmtAmount } from "./loanRules.js";
import { loadProductTypes } from "./loanService.js";
import { date } from "../../utils/format.js";

/* [key, label, shown text, kind]. The search matches the shown text, so dates search as DD-MM-YYYY. */
const COLS = [
  // SAP's number for the drawdown request (LasDrawdown SrNo), named as the business does.
  [
    "drawdownNo",
    "Drawdown Request ID",
    (r) => r.drawdownNo || r.requestId,
    "request",
  ],
  [
    "requestSource",
    "Request source",
    (r) => (r.drawdownNo ? "SAP" : "LAS request; no SAP number"),
  ],
  // The drawdown's TRM deal, which SAP makes when the checker approves: the link.
  [
    "transactionNo",
    "Drawdown No",
    (r) => r.transactionNo || NOT_ASSIGNED,
    "link",
  ],
  [
    "numberingNote",
    "Drawdown numbering",
    (r) => (r.transactionNo ? "" : notAssignedWhy(r)),
  ],
  ["facilityNo", "Facility No", (r) => r.facilityNo, "facility"],
  ["bp", "BP", (r) => r.bp],
  ["bpName", "BP Name", (r) => r.bpName],
  ["productType", "Product Type", (r) => r.productType],
  ["productDesc", "Product Description", (r) => r.productDesc || ""],
  ["startDate", "Start Date", (r) => date(r.startDate), "date"],
  ["endDate", "End Date", (r) => date(r.endDate), "date"],
  [
    "amount",
    "Drawdown Amount",
    (r) => (r.amount == null ? "–" : fmtAmount(r.amount, r.currency || "INR")),
    "num",
  ],
  ["currency", "Currency", (r) => r.currency],
  [
    "interestCategory",
    "Fixed / Variable",
    (r) => labelOf(INTEREST_CATEGORIES, r.interestCategory),
  ],
  ["status", "Status", (r) => r.status, "status"],
];
/* The Drawdown No cell: the link to the drawdown's detail. Every row has one; a drawdown
   SAP has not given its number yet (it does on the checker's approval) says so, and why. */
const NOT_ASSIGNED = "Not assigned yet";
const notAssignedWhy = (r) =>
  r.status === "Rejected"
    ? "Rejected: SAP gives no Drawdown No"
    : "SAP assigns it when the checker approves";
function DrawdownNo({ r, onOpen }) {
  return (
    <>
      <button
        type="button"
        className="table-link"
        aria-label={`Open drawdown ${r.transactionNo || r.drawdownNo || r.requestId}`}
        onClick={() => onOpen(r)}
      >
        {alphaOut(r.transactionNo) || NOT_ASSIGNED}
      </button>
    </>
  );
}

/* The Drawdown Request ID cell: SAP's number for the request, as text. */
const RequestId = ({ r }) => <>{r.drawdownNo || r.requestId}</>;

export function DrawdownList({
  drawdowns: rows,
  loading = false,
  error = "",
  onOpen,
  active = true,
}) {
  // Each row's product description from SAP's product types (none until they load),
  // read once the tab is first shown.
  const [types, setTypes] = useState(null);
  useEffect(() => {
    if (!active || types) return;
    loadProductTypes().then(
      (list) => setTypes(new Map(list.map((p) => [p.value, p.description]))),
      () => {},
    );
  }, [active, types]);
  const all = rows.map((r) => ({
    ...r,
    productDesc: r.productDesc || types?.get(r.productType) || "",
  }));
  const [status, setStatus] = useState("pending");
  const drawdowns = all.filter((r) => inStatusTab(status, r.status));
  const cell = (r, k, show, kind) =>
    kind === "link" ? (
      <DrawdownNo r={r} onOpen={onOpen} />
    ) : kind === "request" ? (
      <RequestId r={r} />
    ) : kind === "status" ? (
      r.status ? (
        <Badge>{r.status}</Badge>
      ) : (
        "–"
      )
    ) : kind === "facility" ? (
      r.facilityNo || "–"
    ) : (
      show(r)
    );
  return (
    <section className="panel">
      <header className="panel-head">
        <div>
          <h3>List of Drawdowns</h3>
          <p>Drawdowns as SAP numbers them. Select a Drawdown No to open it.</p>
        </div>
      </header>
      <StatusTabs
        active={status}
        onSelect={setStatus}
        count={(key) => all.filter((r) => inStatusTab(key, r.status)).length}
      />
      {error && (
        <div className="error" role="alert">
          The drawdowns could not be loaded: {error}
        </div>
      )}
      <Table
        cols={COLS.map(([key, label, show, kind]) => ({
          key,
          label,
          keep: kind === "link" || kind === "request",
          numeric: kind === "num",
          amount: kind === "num",
          render: (r) => cell(r, key, show, kind),
          export: kind === "num" ? (r) => r.amount : show,
        }))}
        rows={drawdowns}
        name="drawdowns"
        layoutId="drawdown-register"
        tableClassName="ld-table"
        initialPageSize={20}
        initialSort={[{ col: "startDate", desc: true }]}
      />
      {loading && (
        <p className="ld-busy">
          <Loader label="Loading drawdowns" /> Loading drawdowns…
        </p>
      )}
    </section>
  );
}
