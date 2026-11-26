/*
 * Applications & sanctions: every application from assessment to disbursement, and the
 * sanction records (SanctionSet) behind them.
 */
import { ownProduct } from "../utils/productTypes.js";
import React, { useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { getSanctions } from "../api/endpoints.js";
import { Badge, StatusBadge } from "../components/Badge.jsx";
import { Button } from "../components/Button.jsx";
import { Modal } from "../components/Modal.jsx";
import { Panel } from "../components/Panel.jsx";
import { DEFAULT_STATUS_TAB, STATUS_TABS, StatusTabs } from "../components/Tabs.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { details, section } from "../modals/details/detailsGrid.jsx";
import { NO_FACILITY } from "../tables/facilityNo.jsx";
import { DealLink, PurchaseTransactions, purchaseTransactionText } from "./loans/trm-deal/DealLink.jsx";
import { FacilityLink } from "./loans/trm-deal/FacilityLink.jsx";
import { PartnerLink } from "./loans/trm-deal/PartnerLink.jsx";
import { pendingApproval } from "../modals/details/proposal.jsx";
import { SanctionMemoButton } from "../modals/details/SanctionMemo.jsx";
import { PledgingBadge } from "../modals/details/pledging.jsx";
import { applicationOfSanction } from "../modals/details/sanctionMemo.js";
import { LAS_STATUS, lasStatusLabel } from "../utils/lasStatus.js";
import { ADDED_STATE, addedCollateral, isPledged, lineStatusText, lineTone, pledgingOf } from "../utils/pledging.js";
import { date, isZero, money, num, pctText } from "../utils/format.js";
import { CompanyCode } from "../components/SapName.jsx";
import { applicationId } from "../utils/display.js";
import { Skeleton } from "../components/Skeleton.jsx";
import { PortalBadge, originOf, usePortalOrigins } from "../modals/details/portalOrigin.jsx";
import { SancStageBadge } from "../modals/details/agreement.jsx";
import { SANC_STAGE_NEXT, awaitingAgreement, sancStageLabel } from "../utils/sanctionAgreement.js";
/*
 * The sanction stage by status (human, 2026-10-27): Pending (Status 01, waiting for the
 * checker), Approved (02), Reversed (04, pushed back to the maker to edit and resubmit) and
 * Rejected (03), then All. Pending and Reversed are LAS applications, opened to act on;
 * Approved, Rejected and All are SAP's sanction records, with their limit and utilisation.
 */
export function ApplicationsPage() {
  const { checker, data, maker, mc: lasCols, newProposal, proposalRows, setModal, tab, setTab } = useWorkspace();
  const sanctions = useSanctions(data);
  const status = STATUS_TABS.some(([k]) => k === tab) || tab === EXTRA || tab === AGREEMENT ? tab : DEFAULT_STATUS_TAB;
  /* An application a customer made on the portal carries a Portal badge (modals/details/portalOrigin.jsx). */
  const origins = usePortalOrigins();
  /* Every tab lists the same columns (the sanction record's); an application LAS holds is shaped as such a record (asRecord), and the
     columns only it has (Pledging, the agreement stage) read it by its application id. */
  const prop = (r) => proposalRows.find((p) => p.id === r.ApplicationId);
  const sourceCol = {
    key: "RecordSource",
    label: "Source",
    render: (r) => (originOf(origins, prop(r)) ? <PortalBadge /> : "LAS"),
    export: (r) => (originOf(origins, prop(r)) ? "Portal" : "LAS"),
  };
  const listCols = [...sanctionCols.slice(0, -1), sourceCol, sanctionCols[sanctionCols.length - 1]];
  /* Collateral pledging (human, 2026-11-03): the checker's Pending lists only an application
     TPI has pledged; a maker (an admin too) sees every pending one, with its pledging status. */
  /* In the agreement flow (human, 2026-11-17; src/utils/sanctionAgreement.js) the checker sees every
     pending application (the pledge follows the customer's signature), and Pending has no Pledging column. */
  const agreementFlow = !!data.agreementFlow;
  const applied = proposalRows.filter((p) => pendingApproval(p) && (agreementFlow || maker || !checker || isPledged(p, data.pledging)));
  const pendingCols = agreementFlow
    ? listCols
    : [
        ...listCols,
        {
          key: "pledging",
          label: "Pledging",
          render: (r) => (prop(r) ? <PledgingBadge view={pledgingOf(prop(r), data.pledging)} /> : "—"),
          export: (r) => (prop(r) ? pledgingOf(prop(r), data.pledging).label : ""),
        },
      ];
  /* Approved by the checker, before the facility: the agreement offered or signed, the pledge. */
  const inAgreement = proposalRows.filter(awaitingAgreement);
  const agreementCols = [
    ...listCols,
    {
      key: "sancStage",
      label: "Agreement stage",
      render: (r) => <SancStageBadge code={prop(r)?.sancStage} />,
      export: (r) => sancStageLabel(prop(r)?.sancStage),
    },
    { key: "next", label: "Next", render: (r) => SANC_STAGE_NEXT[prop(r)?.sancStage] || "—", export: (r) => SANC_STAGE_NEXT[prop(r)?.sancStage] || "" },
    {
      key: "checkerApprovedOn",
      label: "Approved on",
      render: (r) => (prop(r)?.checkerApprovedOn ? date(prop(r).checkerApprovedOn) : "—"),
      export: (r) => prop(r)?.checkerApprovedOn || "",
    },
  ];
  const returned = proposalRows.filter((p) => p.returned);
  const records = sanctions.result?.records || [];
  /* All (human, 2026-11-25): every application of every status. SAP's sanction records hold the approved, rejected and returned
     ones; each LAS application SAP has no record of yet (pending, in the agreement stage) is listed too, as a record with its status. */
  const recorded = new Set(records.map((r) => r.id));
  const asRecord = (p) => ({
    // A LAS application shaped as a record, not one of SAP's own: its row opens the application (Sanctions onRow).
    fromApplication: true,
    id: p.id,
    CompanyCode: p.companyCode || "",
    SrNo: p.sapSrNo || "",
    SanctionNumber: p.sanctionNo || "",
    ApplicationId: p.id,
    BusinessPartner: p.partner || "",
    BusinessPartnerDescription: p.partnerDesc || "",
    ProductType: "",
    ProductCategory: p.productCategory || "",
    SanctionName: p.sanctionName || "",
    StartDate: p.startDate || "",
    EndDate: p.endDate || "",
    LoanType: p.loanType || "",
    LimitAmount: p.requested || 0,
    UtilizedAmount: null,
    AvailableAmount: null,
    CollateralLines: [],
    Status: p.stage === 99 ? "03" : p.returned ? "04" : p.stage >= 31 ? "02" : "01",
  });
  const unrecorded = proposalRows.filter((p) => !recorded.has(`${p.companyCode}/${p.sapSrNo}`));
  const allRecords = [...records, ...unrecorded.map(asRecord)];
  const ofStatus = (code) => records.filter((r) => (code === APPROVED ? isApprovedSanction(r) : r.Status === code));
  const added = addedCollateral(proposalRows, data.pledging);
  const count = (key) =>
    ({ [EXTRA]: added.length, [AGREEMENT]: inAgreement.length, pending: applied.length, reversed: returned.length, approved: ofStatus(APPROVED).length, rejected: ofStatus(REJECTED).length, all: allRecords.length })[key];
  /* New application in the table's toolbar row on every tab (human, 2026-11-11), as Add New
     Customer is on every Customer onboarding tab. A maker's (an admin's too) only. */
  const newApplication = maker && (
    <Button onClick={newProposal}>
      <Plus size={16} />
      New application
    </Button>
  );
  const applications = (rows, title, subtitle, name) => (
    <Panel>
      <Table
        cols={listCols}
        rows={rows.map(asRecord)}
        name={name}
        filterKey="ProductCategory"
        filters={data.productCategories}
        onRow={(r) => setModal({ type: "proposal", id: r.ApplicationId })}
      />
    </Panel>
  );
  /* Pending (human, 2026-10-28): no title (the tab names it). */
  const pending = () => (
    <Panel>
      {data.pledging?.error && (
        <div className="error" role="alert">
          TPI's collateral pledging could not be read, so no application shows as pledged: {data.pledging.error}
        </div>
      )}
      <Table
        cols={pendingCols}
        rows={applied.map(asRecord)}
        name="Applications"
        filterKey="ProductCategory"
        filters={data.productCategories}
        onRow={(r) => setModal({ type: "proposal", id: r.ApplicationId })}
      />
    </Panel>
  );
  return (
    <>
      {/* The status tabs with the main action (New application) at their right, as the customer screens. */}
      <div className="tabs-action-row">
        <StatusTabs
          active={status}
          onSelect={setTab}
          count={count}
          extra={[...(agreementFlow || inAgreement.length ? [[AGREEMENT, "Agreement & pledging"]] : []), [EXTRA, "Extra collateral"]]}
        />
        {newApplication}
      </div>
      {status === EXTRA
        ? <ExtraCollateral added={added} />
        : status === AGREEMENT
        ? (
          <Panel>
            <Table cols={agreementCols} rows={inAgreement.map(asRecord)} name="Agreement and pledging" filterKey="ProductCategory" filters={data.productCategories} onRow={(r) => setModal({ type: "proposal", id: r.ApplicationId })} />
          </Panel>
        )
        : status === "pending"
        ? pending()
        : status === "reversed"
          ? applications(
              returned,
              "Reversed applications",
              maker
                ? "Returned for correction with credit remarks; update and resubmit for sanction"
                : "Returned to origination for correction",
              "Reversed applications",
            )
          : (
            <Sanctions
              {...sanctions}
              cols={listCols.map((c) => (c.key === "PurchaseTransactions" ? { ...c, keep: true } : c))}
              {...{
                approved: {
                  records: ofStatus(APPROVED),
                  keepTransactions: true,
                  title: "Approved sanctions",
                  subtitle: "Sanctioned facilities with their limit, utilisation and debenture details",
                },
                rejected: { records: ofStatus(REJECTED), title: "Rejected applications", subtitle: "Applications declined at credit review" },
                all: { records: allRecords, title: "All applications", subtitle: "The complete application book across all stages", keepTransactions: true },
              }[status]}
            />
          )}
    </>
  );
}

/* Collateral pledged on approved sanctions after their approval (human, 2026-11-12): the Limit
   Monitoring e-mail's Pledge Extra Collateral opens this tab (#proposals/extra), with the
   facility's Add collateral form over it. pledging.js addedCollateral. */
const EXTRA = "extra";
/* Approved by the checker, waiting for the signed agreement, the pledge and the facility (#proposals/agreement). */
const AGREEMENT = "agreement";
/* The Extra collateral list: here and on Collateral pledging too (human, 2026-11-16).
   `added`: pledging.js addedCollateral of the workspace's applications. */
export function ExtraCollateral({ added }) {
  const { data, setModal } = useWorkspace();
  return (
    <Panel>
      {data.pledging?.error && (
        <div className="error" role="alert">
          TPI's collateral pledging could not be read, so collateral added in TPI cannot be listed: {data.pledging.error}
        </div>
      )}
      <Table
        cols={ADDED_COLS}
        rows={added.map((r) => ({ ...r, id: r.key }))}
        name="Extra collateral"
        onRow={(r) => setModal({ type: "proposal", id: r.proposal.id })}
      />
    </Panel>
  );
}
const ADDED_COLS = [
  { key: "facility", label: "Facility No", render: (r) => r.proposal.sanctionNo || "—", export: (r) => r.proposal.sanctionNo || "" },
  { key: "request", label: "Request Id", render: (r) => applicationId(r.proposal.sapSrNo), export: (r) => applicationId(r.proposal.sapSrNo) },
  { key: "customer", label: "Customer", render: (r) => r.proposal.partnerDesc || r.proposal.partner, export: (r) => r.proposal.partnerDesc || r.proposal.partner },
  {
    key: "security",
    label: "Security",
    render: (r) => (
      <>
        <b>{r.name}</b>
        <small className="muted" style={{ display: "block" }}>
          {[r.security, r.isin].filter(Boolean).join(" · ")}
        </small>
      </>
    ),
    export: (r) => [r.name, r.security, r.isin].filter(Boolean).join(" · "),
  },
  { key: "quantity", label: "Qty", render: (r) => (r.quantity == null ? "—" : num(r.quantity)) },
  { key: "unitValue", label: "Unit value (₹)", render: (r) => (r.unitValue == null ? "—" : num(r.unitValue)) },
  { key: "value", label: "Total value (₹)", render: (r) => (r.value == null ? "—" : num(r.value)) },
  { key: "ltv", label: "LTV", render: (r) => (r.ltv == null ? "—" : pctText(r.ltv)) },
  { key: "maxLoanAmount", label: "Max loan (₹)", render: (r) => (r.maxLoanAmount == null ? "—" : num(r.maxLoanAmount)) },
  {
    key: "tpi",
    label: "TPI",
    render: (r) => (r.tpiStatus ? <StatusBadge tone={lineTone({ status: r.tpiStatus })}>{lineStatusText({ status: r.tpiStatus, statusDesc: r.tpiStatusDesc })}</StatusBadge> : "Not in TPI"),
    export: (r) => (r.tpiStatus ? lineStatusText({ status: r.tpiStatus, statusDesc: r.tpiStatusDesc }) : "Not in TPI"),
  },
  { key: "state", label: "Status", render: (r) => <Badge>{ADDED_STATE[r.state]}</Badge>, export: (r) => ADDED_STATE[r.state] },
  { key: "addedAt", label: "Added on", render: (r) => (r.addedAt ? date(r.addedAt) : "—"), export: (r) => r.addedAt },
];

const APPROVED = LAS_STATUS.approved,
  REJECTED = LAS_STATUS.rejected;
/* An approved sanction: Status 02, or none (a row SAP gives without one). Shared with the
   Sanction List and Collateral List reports (pages/reports/SapLists.jsx). */
export const isApprovedSanction = (r) => !r.Status || r.Status === APPROVED;

/* Use the workspace's sanction rows; the separate endpoint supports older snapshots. */
export function useSanctions(data) {
  const [result, setResult] = useState(null),
    [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    getSanctions(data)
      .then((r) => {
        if (!current) return;
        setResult(r);
        setError("");
      })
      .catch((e) => current && setError(e.message));
    return () => { current = false; };
  }, [data]);
  return { result, error };
}

const yesNo = (v) => (v === true ? "Yes" : v === false ? "No" : "");
/* Who and when, as one value: "maker · 13-10-2026 10:00:00"; "" when there is neither. */
const stamp = (by, on, at) => (on ? [by, [date(on), at].filter(Boolean).join(" ")] : [by]).filter(Boolean).join(" · ");
// Blank for none or 0 (human, 2026-11-03), never "0%".
const pct = pctText;
const amount = (v) => (v === null || v === undefined ? "" : money(v));
// ZDE_LAS_STATUS (loan-sanction.mjs).
// SAP's status codes, as every LAS table has them (src/utils/lasStatus.js).
const statusLabel = lasStatusLabel;

/* The request number first, always (human, 2026-10-13). As on the List of Drawdowns (human,
   2026-11-02): the Request Id opens the sanction; the Facility No opens SAP's display of the
   facility, the business partner code SAP's display of the partner. */
export const sanctionCols = [
  {
    key: "SrNo",
    label: "Request Id",
    link: true,
    render: (r) => <b>{r.SrNo || "—"}</b>,
  },
  {
    key: "SanctionNumber",
    label: "Facility No",
    render: (r) => <FacilityLink number={r.SanctionNumber} companyCode={r.CompanyCode} empty={NO_FACILITY} />,
    export: (r) => r.SanctionNumber || "",
  },
  /* The Purchase Transaction Nos (human, 2026-11-03): each collateral line's purchase security
     deal (T003 PurTransaction), comma-separated, each opening SAP's display; the text form
     (Sanctions) is what search, sort and export read. Not the link column: its cell is a
     button, and a DealLink is one too. */
  {
    key: "PurchaseTransactions",
    label: "Purchase Transaction No.",
    wrap: true,
    render: (r) => <PurchaseTransactions numbers={lineTransactions(r)} companyCode={r.CompanyCode} />,
    export: (r) => r.PurchaseTransactions || "",
  },
  { key: "SanctionName", label: "Sanction name" },
  {
    key: "BusinessPartnerDescription",
    label: "Business partner",
    render: (r) => <b>{r.BusinessPartnerDescription}</b>,
  },
  {
    key: "BusinessPartner",
    label: "Business partner code",
    render: (r) => <PartnerLink partner={r.BusinessPartner} />,
    export: (r) => r.BusinessPartner || "",
  },
  { key: "ProductCategory", label: "Product category" },
  /* SAP's LoanType on the application row: LAS (the Product Type is picked on each drawdown,
     human 2026-11-12); a row raised with a product code (20A / 20B / 20C) is named by it. */
  {
    key: "LoanType",
    label: "Loan type",
    render: (s) => ownProduct(s.LoanType)?.label || s.LoanType || "—",
    export: (s) => ownProduct(s.LoanType)?.label || s.LoanType || "",
  },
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
/* On Approved and All the column stays even while every row is blank (a sanction approved
   before SAP recorded its deals); on Rejected, where none ever has one, it is left out. */
const keptSanctionCols = sanctionCols.map((c) => (c.key === "PurchaseTransactions" ? { ...c, keep: true } : c));
/* Each collateral line's purchase security deal, as SAP holds it on the line. */
const lineTransactions = (r) => (r.CollateralLines || []).map((l) => l.Transaction);

/* A sanction's collateral lines as SAP holds them (LasSanctionCollateral); each line's security
   deal opens SAP's display of it. `companyCode` is the sanction's, or a function of the line
   for a list whose lines come from several sanctions (the Collateral List report). */
export const collateralLineCols = (companyCode, keepTransaction) => [
  { key: "Security", label: "Security class" },
  { key: "Quantity", label: "Quantity", render: (l) => (l.Quantity == null ? "" : num(l.Quantity)) },
  { key: "CollateralValue", label: "Value (₹)", amount: false, numeric: true, render: (l) => amount(l.CollateralValue) },
  { key: "LtvPct", label: "LTV", render: (l) => pct(l.LtvPct) },
  { key: "MaxLoanAmount", label: "Max loan (₹)", render: (l) => amount(l.MaxLoanAmount) },
  {
    key: "Transaction",
    label: "Purchase Transaction No.",
    keep: keepTransaction,
    render: (l) => <DealLink number={l.Transaction} companyCode={typeof companyCode === "function" ? companyCode(l) : companyCode} />,
    export: (l) => purchaseTransactionText([l.Transaction]),
  },
];

/* The sanction records of one status, from GET /api/sanctions (useSanctions). */
export function Sanctions({ result, error, records, title, subtitle, keepTransactions = false, toolsAction = null, cols: columns = null }) {
  const { data, setModal } = useWorkspace();
  const [open, setOpen] = useState(null);
  // Each record with its Purchase Transaction Nos as text, for search, sort and export.
  const rows = records.map((r) => ({ ...r, PurchaseTransactions: purchaseTransactionText(lineTransactions(r)) }));
  return (
    <>
      <Panel>
        {error ? (
          <div className="error" role="alert">
            {error}
          </div>
        ) : !result ? (
          <Skeleton variant="table" rows={6} label="Loading sanctions" />
        ) : (
          <Table
            cols={columns || (keepTransactions ? keptSanctionCols : sanctionCols)}
            rows={rows}
            name={title}
            filterKey="ProductCategory"
            filters={data.productCategories}
            toolsAction={toolsAction}
            // A row SAP holds no sanction record for (pending, in the agreement stage) opens the application itself, as on Pending
            // (it has SrNo too, but no collateral lines in the record shape: the sanction display would show none).
            onRow={(r) => (!r.fromApplication && (r.SrNo || !r.ApplicationId) ? setOpen(r) : setModal({ type: "proposal", id: r.ApplicationId }))}
          />
        )}
      </Panel>
      {open && <SanctionDetail s={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/* An approved sanction. One raised from LAS opens its application, where the maker
   carries it on (fee collection, KYC, agreement, pledges, drawdown). */
export function SanctionDetail({ s, onClose }) {
  const { proposal, maker, setModal } = useWorkspace();
  const p = s.ApplicationId ? proposal(s.ApplicationId) : null;
  const approved = !s.Status || s.Status === APPROVED;
  // Collateral added after approval, waiting for TPI and the checker (human, 2026-11-04).
  const adding = (p?.pendingCollateralLines || []).length;
  return (
    <Modal
      wide="preview"
      art="approval"
      title={s.SanctionNumber ? "Facility " + s.SanctionNumber : "Application " + (s.SrNo || s.ApplicationId || "")}
      subtitle={[s.BusinessPartnerDescription, ownProduct(s.LoanType)?.label || s.LoanType].filter(Boolean).join(" · ")}
      onClose={onClose}
    >
      {/* The small sections two to a row (human, 2026-11-03), the collateral across both: the
          record pop-ups' layout (.record-body), so the sanction reads with less scrolling. */}
      <div className="modal-body record-body sanction-record">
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
            <b>{isZero(s.InterestPercentage) ? "—" : `${pct(s.InterestPercentage)} p.a.`}</b>
          </div>
        </div>
        {details([
          ["Company code", s.CompanyCode && <CompanyCode code={s.CompanyCode} />],
          ["Request Id", s.SrNo],
          ["LAS application", applicationId(s.ApplicationId)],
          ["Facility No", s.SanctionNumber && <FacilityLink number={s.SanctionNumber} companyCode={s.CompanyCode} />],
          ["LAN", s.LAN],
          [
            "Business partner",
            s.BusinessPartner && (
              <>
                <PartnerLink partner={s.BusinessPartner} />
                {s.BusinessPartnerDescription ? ` – ${s.BusinessPartnerDescription}` : ""}
              </>
            ),
          ],
          ["Sanction name", s.SanctionName],
          // Each collateral line's purchase security deal, made at the checker's Approve.
          [
            "Purchase Transaction No.",
            purchaseTransactionText(lineTransactions(s)) && (
              <PurchaseTransactions numbers={lineTransactions(s)} companyCode={s.CompanyCode} />
            ),
          ],
        ], "Sanction details")}
        {details([
          ["Loan type", s.LoanType],
          ["Product category", s.ProductCategory],
          // The LAS product master's SAP code, kept apart from the product type above.
          ["LAS product (SAP code)", s.ProductType],
          ["Term", s.Term ? s.Term + " months" : ""],
          // The financial details in the same column (human, 2026-11-09).
          ["Limit amount", amount(s.LimitAmount)],
          ["Limit currency", s.LimitCurrency],
          ["Currency", s.Currency],
          ["Penal charges", pct(s.PenalCharges)],
          ["Additional interest", pct(s.AdditionalInterest)],
          ["Incremental", yesNo(s.Incremental)],
          ["GST applicable", yesNo(s.GST)],
        ], "Product, loan & financial details")}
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
            "Collateral",
            <>
              <Table
                cols={collateralLineCols(s.CompanyCode, approved)}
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
          {/* More collateral for an approved sanction: the maker adds it, the checker approves it on
              the application, where the added lines and TPI's pledging of them are shown. */}
          {approved && p && adding > 0 && (
            <Button
              secondary
              onClick={() => {
                onClose?.();
                setModal({ type: "proposal", id: p.id });
              }}
            >
              Added collateral awaiting approval ({adding})
            </Button>
          )}
          {/* No Add collateral on an approved sanction (human, 2026-11-09): more collateral is
              pledged from the Limit Monitoring Report's Pledge Extra Collateral only. */}
          {/* The Sanction Memo with SAP's Sanction No (human, 2026-10-15). */}
          <SanctionMemoButton p={applicationOfSanction(s, p)} />
        </div>
      </footer>
    </Modal>
  );
}
