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
import { STATUS_TABS, StatusTabs } from "../components/Tabs.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { details, section } from "../modals/details/detailsGrid.jsx";
import { NO_FACILITY } from "../tables/facilityNo.jsx";
import { pendingApproval } from "../modals/details/proposal.jsx";
import { SanctionMemoButton } from "../modals/details/SanctionMemo.jsx";
import { applicationOfSanction } from "../modals/details/sanctionMemo.js";
import { LAS_STATUS, lasStatusLabel } from "../utils/lasStatus.js";
import { date, money, num } from "../utils/format.js";
import { CompanyCode } from "../components/SapName.jsx";
/*
 * The sanction stage by status (human, 2026-10-27): Pending (Status 01, waiting for the
 * checker), Approved (02), Reversed (04, pushed back to the maker to edit and resubmit) and
 * Rejected (03), then All. Pending and Reversed are LAS applications, opened to act on;
 * Approved, Rejected and All are SAP's sanction records, with their limit and utilisation.
 */
export function ApplicationsPage() {
  const { data, maker, mc, newProposal, proposalRows, setModal, tab, setTab } = useWorkspace();
  const sanctions = useSanctions(data);
  const status = STATUS_TABS.some(([k]) => k === tab) ? tab : "pending";
  const applied = proposalRows.filter(pendingApproval);
  const returned = proposalRows.filter((p) => p.returned);
  const records = sanctions.result?.records || [];
  const ofStatus = (code) => records.filter((r) => (code === APPROVED ? !r.Status || r.Status === code : r.Status === code));
  const count = (key) =>
    ({ pending: applied.length, reversed: returned.length, approved: ofStatus(APPROVED).length, rejected: ofStatus(REJECTED).length, all: records.length })[key];
  const applications = (rows, title, subtitle, name) => (
    <Panel
      title={title}
      subtitle={subtitle}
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
        rows={rows}
        name={name}
        onRow={(r) => setModal({ type: "proposal", id: r.id })}
      />
    </Panel>
  );
  return (
    <>
      <StatusTabs active={status} onSelect={setTab} count={count} />
      {status === "pending"
        ? applications(applied, "Pending applications", "Waiting for the checker's decision (Status 01). Select one to review it.", "Applications")
        : status === "reversed"
          ? applications(
              returned,
              "Reversed applications",
              maker
                ? "Pushed back by the checker (Status 04), with their remarks. Open one to edit it and resubmit it for approval."
                : "Pushed back to the maker (Status 04), with your remarks. They return to Pending once the maker resubmits them.",
              "Reversed applications",
            )
          : (
            <Sanctions
              {...sanctions}
              {...{
                approved: {
                  records: ofStatus(APPROVED),
                  title: "Approved sanctions",
                  subtitle: "Sanctioned by the checker (Status 02), with their limit, utilisation and debenture details",
                },
                rejected: { records: ofStatus(REJECTED), title: "Rejected applications", subtitle: "Rejected by the checker (Status 03)" },
                all: { records, title: "All applications", subtitle: "Every application SAP holds, whatever its status" },
              }[status]}
            />
          )}
    </>
  );
}

const APPROVED = LAS_STATUS.approved,
  REJECTED = LAS_STATUS.rejected;

/* GET /api/sanctions, re-read whenever the workspace changes so an application the checker
   has just decided moves to its tab. */
function useSanctions(data) {
  const [result, setResult] = useState(null),
    [error, setError] = useState("");
  useEffect(() => {
    getSanctions()
      .then((r) => {
        setResult(r);
        setError("");
      })
      .catch((e) => setError(e.message));
  }, [data]);
  return { result, error };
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

/* The sanction records of one status, from GET /api/sanctions (useSanctions). */
function Sanctions({ result, error, records, title, subtitle }) {
  const { data } = useWorkspace();
  const [open, setOpen] = useState(null);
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
      <Panel title={title} subtitle={subtitle}>
        {error ? (
          <div className="error" role="alert">
            {error}
          </div>
        ) : !result ? (
          <p>Loading sanctions…</p>
        ) : (
          <Table
            cols={sanctionCols}
            rows={records}
            name={title}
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
