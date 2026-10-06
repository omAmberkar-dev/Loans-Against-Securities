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
import { details } from "../modals/details/detailsGrid.jsx";
import { pendingApproval } from "../modals/details/proposal.jsx";
import { date, money, num } from "../utils/format.js";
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
const pct = (v) => (v === null || v === undefined || v === "" ? "" : v + "%");
const amount = (v) => (v === null || v === undefined ? "" : money(v));
// ZDE_LAS_STATUS (loan-sanction.mjs).
const statusLabel = (v) =>
  ({ "01": "Pending", "02": "Approved", "03": "Rejected", "04": "Reversed" })[v] || v;

const sanctionCols = [
  {
    key: "SanctionNumber",
    label: "Sanction number",
    // A rejected or reversed application has no sanction number: it opens by its own id.
    render: (r) => r.SanctionNumber || r.ApplicationId || r.SrNo || "—",
  },
  { key: "SrNo", label: "SAP serial no." },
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
  { key: "LoanType", label: "Loan type" },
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
      title={s.SanctionNumber || s.ApplicationId || (s.SrNo ? "SAP serial no. " + s.SrNo : "")}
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
        <h3 className="section-label">Sanction details</h3>
        {details([
          ["Company code", s.CompanyCode],
          ["SAP serial number", s.SrNo],
          ["LAS application", s.ApplicationId],
          ["Sanction number", s.SanctionNumber],
          ["LAN", s.LAN],
          ["Business partner", s.BusinessPartner],
          ["Business partner description", s.BusinessPartnerDescription],
          ["Sanction name", s.SanctionName],
          ["Transaction number", s.TransactionNumber],
        ])}
        <h3 className="section-label">Product / loan details</h3>
        {details([
          ["Product type", s.ProductType],
          ["Product category", s.ProductCategory],
          ["Loan type", s.LoanType],
          ["Term", s.Term ? s.Term + " months" : ""],
        ])}
        <h3 className="section-label">Financial details</h3>
        {details([
          ["Limit amount", amount(s.LimitAmount)],
          ["Limit currency", s.LimitCurrency],
          ["Currency", s.Currency],
          ["Penal charges", pct(s.PenalCharges)],
          ["Additional interest", pct(s.AdditionalInterest)],
          ["Incremental", yesNo(s.Incremental)],
          ["GST applicable", yesNo(s.GST)],
        ])}
        <h3 className="section-label">Interest / security details</h3>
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
        ])}
        {s.SrNo && (
          <>
            <h3 className="section-label">Collateral (SAP, ZFS_LAS_WEB_T003)</h3>
            <Table
              cols={collateralLineCols}
              rows={(s.CollateralLines || []).map((l) => ({ ...l, id: l.Security }))}
              name="Collateral lines"
            />
            {details([
              ["Collateral value", amount(s.CollateralValue)],
              ["LTV (blended)", pct(s.LtvPct)],
              ["Max loan amount", amount(s.MaxLoanAmount)],
            ])}
          </>
        )}
        <h3 className="section-label">Validity / remarks</h3>
        {details([
          ["Start date", s.StartDate && date(s.StartDate)],
          ["End date", s.EndDate && date(s.EndDate)],
          ["Remarks", s.Remarks],
        ])}
        <h3 className="section-label">Record</h3>
        {details([
          ["Status", statusLabel(s.Status)],
          ["Created by", s.CreatedBy],
          ["Created on", s.CreatedOn && date(s.CreatedOn)],
          ["Created at", s.CreatedAt],
          ["Changed by", s.ChangedBy],
          ["Changed on", s.ChangedOn && date(s.ChangedOn)],
          ["Changed at", s.ChangedAt],
          ["Approved by", s.ApprovedBy],
          ["Approved on", s.ApprovedOn && date(s.ApprovedOn)],
          ["Approved at", s.ApprovedAt],
        ])}
      </div>
      <footer className="modal-foot">
        <Button secondary onClick={onClose}>
          Close
        </Button>
        <div className="button-row">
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
