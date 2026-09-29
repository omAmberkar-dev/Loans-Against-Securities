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
import { date, money, num } from "../utils/format.js";
export function ApplicationsPage() {
  const { data, maker, mc, newProposal, proposalRows, setModal, tab, tabs } =
    useWorkspace();
  return (
    <>
      {tabs([
        ["applications", "Applications"],
        ["sanctions", "Sanctions"],
      ])}
      {(tab || "applications") === "applications" ? (
        <Panel
          title="Applications & sanctions"
          subtitle="Select an application to review its journey, collateral and approval history"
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
            rows={proposalRows}
            name="Applications"
            filterKey="status"
            filters={Object.values(data.stages)}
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

const sanctionCols = [
  { key: "SanctionNumber", label: "Sanction number" },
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
    render: (r) => num(r.UtilizedAmount),
  },
  {
    key: "AvailableAmount",
    label: "Available (₹)",
    render: (r) => num(r.AvailableAmount),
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
  { key: "Status", label: "Status", render: (r) => <Badge>{r.Status}</Badge> },
];

/* Sanction records from GET /api/sanctions, re-read whenever the workspace changes so
   an application raised with a sanction number shows up here too. */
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
      {result?.source === "sample" && (
        <div className="notice info">
          <Landmark size={18} />
          <span>
            Sample sanction records · The SAP sanction OData service is not
            connected yet. Applications raised with a sanction number are listed
            too.
          </span>
        </div>
      )}
      <Panel
        title="Sanctions"
        subtitle="Sanction records with their limit, utilisation and debenture details"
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

function SanctionDetail({ s, onClose }) {
  return (
    <Modal
      wide
      title={s.SanctionNumber}
      subtitle={s.BusinessPartnerDescription + " · " + s.LoanType}
      onClose={onClose}
    >
      <div className="modal-body">
        <div className="detail-heading">
          <Badge>{s.Status}</Badge>
          <span>Created {date(s.CreatedOn)}</span>
        </div>
        <div className="detail-stats">
          <div>
            <small>Limit amount</small>
            <b>{money(s.LimitAmount)}</b>
          </div>
          <div>
            <small>Utilised</small>
            <b>{money(s.UtilizedAmount)}</b>
          </div>
          <div>
            <small>Available</small>
            <b>{money(s.AvailableAmount)}</b>
          </div>
          <div>
            <small>Interest rate</small>
            <b>{pct(s.InterestPercentage)} p.a.</b>
          </div>
        </div>
        <h3 className="section-label">Sanction details</h3>
        {details([
          ["Company code", s.CompanyCode],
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
        <h3 className="section-label">Validity / remarks</h3>
        {details([
          ["Start date", s.StartDate && date(s.StartDate)],
          ["End date", s.EndDate && date(s.EndDate)],
          ["Remarks", s.Remarks],
        ])}
        <h3 className="section-label">Record</h3>
        {details([
          ["Status", s.Status],
          ["Created by", s.CreatedBy],
          ["Created on", s.CreatedOn && date(s.CreatedOn)],
          ["Created at", s.CreatedAt],
          ["Approved on", s.ApprovedOn && date(s.ApprovedOn)],
          ["Approved at", s.ApprovedAt],
        ])}
      </div>
    </Modal>
  );
}
