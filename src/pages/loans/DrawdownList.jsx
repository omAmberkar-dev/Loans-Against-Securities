/*
 * Tab 2: the drawdown register, by status (Pending, Approved, Reversed, Rejected: Tabs.jsx
 * StatusTabs), with one search across every column (no per-column filters: human,
 * 2026-10-27) and sorting.
 * Rows are GET /api/sap/drawdowns records (loanService.js drawdownRows). The Drawdown No (the
 * TRM deal SAP makes on approval) opens SAP's display of that deal (trm-deal/DealDialog.jsx,
 * SAP Reporting's transaction pop-up; human, 2026-10-30); before approval it reads "Not
 * assigned yet", with why. The Drawdown Request ID is SAP's SrNo and the link to the
 * drawdown's detail; a row SAP has not numbered shows the LAS request it is, marked as
 * such, never an invented number. A reversed drawdown is corrected from its detail (Edit &
 * Resubmit there), as an application is from the Sanction screen; the list has no Action
 * column.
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
import { DealDialog } from "./trm-deal/DealDialog.jsx";
import { FacilityLink } from "./trm-deal/FacilityLink.jsx";
import { PortalBadge, portalStageLabel } from "./PortalDrawdown.jsx";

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
    (r) =>
      // A drawdown the customer requested on the portal (r.portal: its workflow, LoanDrawdownsMaker.jsx): Portal and its stage.
      [r.drawdownNo ? "SAP" : "LAS request; no SAP number", r.portal && "Portal", portalStageLabel(r.portal, r.status)].filter(Boolean).join(" · "),
    "source",
  ],
  // The drawdown's TRM deal, which SAP makes when the checker approves: opens SAP's display of it.
  [
    "transactionNo",
    "Drawdown No",
    (r) => r.transactionNo || NOT_ASSIGNED,
    "link",
  ],
  ["facilityNo", "Facility No", (r) => r.facilityNo, "facility"],
  /* The sanction's Product Type and the Loan Account Number it gives (human, 2026-11-12): the
     Sanction No. for a Term Loan or a Regular line, each tranche's own Drawdown No for a Tranche
     line (none until the checker's approval makes it). */
  ["loanProduct", "Loan Product", (r) => r.loanProduct || "–"],
  ["lan", "Loan Account No.", (r) => r.lan || NOT_ASSIGNED],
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
/* The Drawdown No cell: the link to SAP's display of the deal. A drawdown SAP has not given
   its number yet (it does on the checker's approval) says so, and why, as plain text. */
const NOT_ASSIGNED = "Not assigned yet";
const notAssignedWhy = (r) =>
  r.status === "Rejected"
    ? "Rejected: SAP gives no Drawdown No"
    : "SAP assigns it when the checker approves";
function DrawdownNo({ r, onDeal }) {
  // Why there is no number, under it (no separate column: it was blank on every numbered row).
  if (!r.transactionNo)
    return (
      <>
        {NOT_ASSIGNED}
        <span className="ld-sub">{notAssignedWhy(r)}</span>
      </>
    );
  return (
    <button
      type="button"
      className="table-link"
      aria-label={`Display SAP transaction ${r.transactionNo}`}
      onClick={() => onDeal({ companyCode: r.companyCode, deal: r.transactionNo })}
    >
      {alphaOut(r.transactionNo)}
    </button>
  );
}

/* The Drawdown Request ID cell: SAP's number for the request, the link to the drawdown's detail. */
const RequestId = ({ r, onOpen }) => (
  <button
    type="button"
    className="table-link"
    aria-label={`Open drawdown ${r.drawdownNo || r.requestId}`}
    onClick={() => onOpen(r)}
  >
    {r.drawdownNo || r.requestId}
  </button>
);

/* The register's columns, for the List of Drawdowns and the Drawdown List report (pages/reports/
   SapLists.jsx): the Drawdown Request ID opens the drawdown (onOpen), the Drawdown No SAP's deal
   (onDeal). */
export const drawdownTableCols = ({ onOpen, onDeal }) => {
  const cell = (r, show, kind) =>
    kind === "link" ? (
      <DrawdownNo r={r} onDeal={onDeal} />
    ) : kind === "request" ? (
      <RequestId r={r} onOpen={onOpen} />
    ) : kind === "status" ? (
      r.status ? (
        <Badge>{r.status}</Badge>
      ) : (
        "–"
      )
    ) : kind === "source" && r.portal ? (
      <>
        {r.drawdownNo ? "SAP" : "LAS request"} <PortalBadge /> {portalStageLabel(r.portal, r.status)}
      </>
    ) : kind === "facility" ? (
      <FacilityLink number={r.facilityNo} companyCode={r.companyCode} empty="–" />
    ) : (
      show(r)
    );
  return COLS.map(([key, label, show, kind]) => ({
    key,
    label,
    keep: kind === "link" || kind === "request",
    numeric: kind === "num",
    amount: kind === "num",
    render: (r) => cell(r, show, kind),
    export: kind === "num" ? (r) => r.amount : show,
  }));
};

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
  const [status, setStatus] = useState("all");
  // The deal whose SAP display is open ({ companyCode, deal }), from a Drawdown No.
  const [deal, setDeal] = useState(null);
  const drawdowns = all.filter((r) => inStatusTab(status, r.status));
  return (
    <section className="panel">
      <header className="panel-head">
        <div>
          <h3>List of Drawdowns</h3>
          <p>Drawdowns as SAP numbers them. Select a Drawdown Request ID to open it, a Drawdown No to see its SAP transaction.</p>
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
        cols={drawdownTableCols({ onOpen, onDeal: setDeal })}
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
      {deal && <DealDialog key={`${deal.companyCode}/${deal.deal}`} target={deal} onClose={() => setDeal(null)} />}
    </section>
  );
}
