/*
 * Applications & sanctions: every application from assessment to disbursement, and the
 * sanction records (SanctionSet) behind them.
 */
import React, { useEffect, useState } from "react";
import { Landmark, Plus } from "lucide-react";
import { getSanctions } from "../api/endpoints.js";
import { Badge } from "../components/Badge.jsx";
import { Button } from "../components/Button.jsx";
import { Modal } from "../components/Modal.jsx";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { details, section } from "../modals/details/detailsGrid.jsx";
import { NO_FACILITY } from "../tables/facilityNo.jsx";
import { pendingApproval } from "../modals/details/proposal.jsx";
import { SanctionMemoButton } from "../modals/details/SanctionMemo.jsx";
import { applicationOfSanction } from "../modals/details/sanctionMemo.js";
import { lasStatusLabel } from "../utils/lasStatus.js";
import { date, money, num } from "../utils/format.js";
import { CompanyCode } from "../components/SapName.jsx";
export function ApplicationsPage() {
  const { maker, mc, newProposal, proposalRows, setModal, tab, tabs } = useWorkspace();
  /* Applications: the pending ones (Status 01), for maker and checker alike. Approved,
     rejected and returned (reversed) ones are under Sanctions. */
  const applied = proposalRows.filter(pendingApproval);
  const statuses = [...new Set(applied.map((r) => r.status))];
  return (
    <>
      {tabs([
        ["applications", "Applications"],
        ["sanctions", "Sanctions"],
      ])}
      {(tab || "applications") === "applications" ? (
        <Panel
          title="Applications"
          subtitle="Pending applications (Status 01). Select one to review it; approved, rejected and reversed ones are under Sanctions."
          action={
            maker && (
              <Button onClick={newProposal}>
                <Plus size={16} />
                New application
              </Button>
            )
          }
        >
          <Table
            cols={mc}
            rows={applied}
            name="Applications"
            filterKey="status"
            filters={statuses}
            onRow={(r) => setModal({ type: "proposal", id: r.id })}
          />
        </Panel>
      ) : (
        <Sanctions />
      )}
    </>
  );
}

const yesNo = (v) => (v === true ? "Yes" : v === false ? "No" : "");
/* Who and when, as one value: "maker · 13-10-2026 10:00:00"; "" when there is neither. */
const stamp = (by, on, at) => (on ? [by, [date(on), at].filter(Boolean).join(" ")] : [by]).filter(Boolean).join(" · ");
const pct = (v) => (v === null || v === undefined || v === "" ? "" : v + "%");
const amount = (v) => (v === null || v === undefined ? "" : money(v));
// ZDE_LAS_STATUS (loan-sanction.mjs).
// SAP's status codes, as every LAS table has them (src/utils/lasStatus.js).
const statusLabel = lasStatusLabel;

/* The request number first, always (human, 2026-10-13); the Facility No is the link. */
const sanctionCols = [
  // The request number with its customer's name against it.
  {
    key: "SrNo",
    label: "Sanction Request No.",
    render: (r) =>
      r.SrNo ? (
        <>
          <b>{r.SrNo}</b>
          {r.BusinessPartnerDescription && <small>{r.BusinessPartnerDescription}</small>}
        </>
      ) : (
        "—"
      ),
    export: (r) => (r.SrNo ? [r.SrNo, r.BusinessPartnerDescription].filter(Boolean).join(" – ") : ""),
  },
  {
    key: "SanctionNumber",
    label: "Facility No",
    link: true,
    // SAP's facility number only. A rejected or reversed application has none: it says so,
    // with the application it is, rather than showing another number as if it were one.
    render: (r) => (
      <>
        <b>{r.SanctionNumber || NO_FACILITY}</b>
        {!r.SanctionNumber && (r.SrNo || r.ApplicationId) && <small>Application {r.SrNo || r.ApplicationId}</small>}
      </>
    ),
    export: (r) => r.SanctionNumber || "",
  },
  { key: "SanctionName", label: "Sanction name" },
  {
    key: "BusinessPartnerDescription",
    label: "Business partner",
    render: (r) => (
      <>
        <b>{r.BusinessPartnerDescription}</b>
        <small>{r.BusinessPartner}</small>
      </>
    ),
  },
  { key: "ProductCategory", label: "Product category" },
  // SAP's LoanType on the application row (e.g. LAS), named as the business does.
  { key: "LoanType", label: "Product type" },
  {
    key: "LimitAmount",
    label: "Limit (₹)",
    render: (r) => num(r.LimitAmount),
  },
  {
    key: "UtilizedAmount",
    label: "Utilised (₹)",
    render: (r) => (r.UtilizedAmount == null ? "—" : num(r.UtilizedAmount)),
  },
  {
    key: "AvailableAmount",
    label: "Available (₹)",
    render: (r) => (r.AvailableAmount == null ? "—" : num(r.AvailableAmount)),
  },
  {
    key: "StartDate",
    label: "Start date",
    render: (r) => date(r.StartDate),
    export: (r) => date(r.StartDate),
  },
  {
    key: "EndDate",
    label: "End date",
    render: (r) => date(r.EndDate),
    export: (r) => date(r.EndDate),
  },
  { key: "Status", label: "Status", render: (r) => <Badge>{statusLabel(r.Status)}</Badge> },
];

/* A sanction's collateral lines as SAP holds them (LasSanctionCollateral). */
const collateralLineCols = [
  { key: "Security", label: "Security class" },
  { key: "Quantity", label: "Quantity", render: (l) => (l.Quantity == null ? "" : num(l.Quantity)) },
  { key: "CollateralValue", label: "Value (₹)", render: (l) => amount(l.CollateralValue) },
  { key: "LtvPct", label: "LTV", render: (l) => pct(l.LtvPct) },
  { key: "MaxLoanAmount", label: "Max loan (₹)", render: (l) => amount(l.MaxLoanAmount) },
  { key: "Transaction", label: "Transaction no." },
];

/* The approved sanctions from GET /api/sanctions, re-read whenever the workspace
   changes so an application the checker has just approved shows up here. */
function Sanctions() {
  const { data } = useWorkspace();
  const [result, setResult] = useState(null),
    [error, setError] = useState(""),
    [open, setOpen] = useState(null);
  useEffect(() => {
    getSanctions()
      .then((r) => {
        setResult(r);
        setError("");
      })
      .catch((e) => setError(e.message));
  }, [data]);
  return (
    <>
      {result?.source === "sap" && (
        <div className="notice info">
          <Landmark size={18} />
          <span>
            Live from SAP · ZFS_LAS_WEB_T001 through the LasSanction OData service.
            Utilisation is LAS's, for rows raised from LAS.
          </span>
        </div>
      )}
      {result?.source === "sample" && (
        <div className="notice info">
          <Landmark size={18} />
          <span>
            Sample sanction records · The SAP sanction OData service is not
            connected yet. Applications approved in LAS are listed too.
          </span>
        </div>
      )}
      <Panel
        title="Sanctions"
        subtitle="Approved, rejected and reversed applications, with their limit, utilisation and debenture details"
      >
        {error ? (
          <div className="error" role="alert">
            {error}
          </div>
        ) : !result ? (
          <p>Loading sanctions…</p>
        ) : (
          <Table
            cols={sanctionCols}
            rows={result.records}
            name="Sanctions"
            filterKey="ProductCategory"
            filters={data.productCategories}
            onRow={setOpen}
          />
        )}
      </Panel>
      {open && <SanctionDetail s={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/* An approved sanction. One raised from LAS opens its application, where the maker
   carries it on (fee collection, KYC, agreement, pledges, drawdown). */
function SanctionDetail({ s, onClose }) {
  const { proposal, setModal } = useWorkspace();
  const p = s.ApplicationId ? proposal(s.ApplicationId) : null;
  return (
    <Modal
      wide
      title={s.SanctionNumber ? "Facility " + s.SanctionNumber : "Application " + (s.SrNo || s.ApplicationId || "")}
      subtitle={[s.BusinessPartnerDescription, s.LoanType].filter(Boolean).join(" · ")}
      onClose={onClose}
    >
      <div className="modal-body">
        <div className="detail-heading">
          <Badge>{statusLabel(s.Status)}</Badge>
          <span>Created {date(s.CreatedOn)}</span>
        </div>
        <div className="detail-stats">
          <div>
            <small>Limit amount</small>
            <b>{money(s.LimitAmount)}</b>
          </div>
          <div>
            <small>Utilised</small>
            <b>{s.UtilizedAmount == null ? "—" : money(s.UtilizedAmount)}</b>
          </div>
          <div>
            <small>Available</small>
            <b>{s.AvailableAmount == null ? "—" : money(s.AvailableAmount)}</b>
          </div>
          <div>
            <small>Interest rate</small>
            <b>{pct(s.InterestPercentage)} p.a.</b>
          </div>
        </div>
        {details([
          ["Company code", s.CompanyCode && <CompanyCode code={s.CompanyCode} />],
          ["Sanction Request No.", s.SrNo],
          ["LAS application", s.ApplicationId],
          ["Facility No", s.SanctionNumber],
          ["LAN", s.LAN],
          ["Business partner", [s.BusinessPartner, s.BusinessPartnerDescription].filter(Boolean).join(" – ")],
          ["Sanction name", s.SanctionName],
          ["Transaction number", s.TransactionNumber],
        ], "Sanction details")}
        {details([
          ["Product type", s.LoanType],
          ["Product category", s.ProductCategory],
          // The LAS product master's SAP code, kept apart from the product type above.
          ["LAS product (SAP code)", s.ProductType],
          ["Term", s.Term ? s.Term + " months" : ""],
        ], "Product / loan details")}
        {details([
          ["Limit amount", amount(s.LimitAmount)],
          ["Limit currency", s.LimitCurrency],
          ["Currency", s.Currency],
          ["Penal charges", pct(s.PenalCharges)],
          ["Additional interest", pct(s.AdditionalInterest)],
          ["Incremental", yesNo(s.Incremental)],
          ["GST applicable", yesNo(s.GST)],
        ], "Financial details")}
        {details([
          ["ISIN", s.ISIN],
          ["Issue start", s.IssueStart && date(s.IssueStart)],
          ["Issue end", s.IssueEnd && date(s.IssueEnd)],
          ["Interest rate", pct(s.InterestPercentage)],
          ["Face value", amount(s.FaceValue)],
          ["Interest calculation", s.InterestCalculation],
          ["Interest frequency", s.InterestFrequency],
          ["Redemption premium", pct(s.RedemptionPremium)],
          ["Security number", s.SecurityNumber],
        ], "Interest / security details")}
        {s.SrNo &&
          section(
            "Collateral (SAP, ZFS_LAS_WEB_T003)",
            <>
              <Table
                cols={collateralLineCols}
                rows={(s.CollateralLines || []).map((l) => ({ ...l, id: l.Security }))}
                name="Collateral lines"
                plain
              />
              {details([
                ["Collateral value", amount(s.CollateralValue)],
                ["LTV (blended)", pct(s.LtvPct)],
                ["Max loan amount", amount(s.MaxLoanAmount)],
              ])}
            </>,
          )}
        {details([
          ["Start date", s.StartDate && date(s.StartDate)],
          ["End date", s.EndDate && date(s.EndDate)],
          ["Remarks", s.Remarks],
        ], "Validity / remarks")}
        {details([
          ["Status", statusLabel(s.Status)],
          // Who and when, one line each: "maker · 13-10-2026 10:00:00".
          ["Created", stamp(s.CreatedBy, s.CreatedOn, s.CreatedAt)],
          ["Changed", stamp(s.ChangedBy, s.ChangedOn, s.ChangedAt)],
          ["Approved", stamp(s.ApprovedBy, s.ApprovedOn, s.ApprovedAt)],
        ], "Record")}
      </div>
      <footer className="modal-foot">
        <Button secondary onClick={onClose}>
          Close
        </Button>
        <div className="button-row">
          {/* The Sanction Memo with SAP's Sanction No (human, 2026-10-15). */}
          <SanctionMemoButton p={applicationOfSanction(s, p)} />
          {p && (
            <Button
              onClick={() => {
                onClose();
                setModal({ type: "proposal", id: p.id });
              }}
            >
              Open application
            </Button>
          )}
        </div>
      </footer>
    </Modal>
  );
}
