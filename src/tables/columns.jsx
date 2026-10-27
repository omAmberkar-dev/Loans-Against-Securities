/*
 * Column definitions shared by the list screens and the reports:
 * mc applications · cc customers · lc loans · cols collateral · requestCols requests.
 */
import React from "react";
import { Badge } from "../components/Badge.jsx";
import { date, day, num } from "../utils/format.js";
export function tableColumns(workspace) {
  const { customerName, data, security } = workspace;
  const mc = [
    /* SAP's number for the application: the serial number (SrNo) SAP gave its
       ZFS_LAS_WEB_T001 row when it was saved, with the sanction description under it. LAS's own id (the
       record's key, still what opens it) is shown only for an application SAP does not
       hold (raised before the SAP link), and says so. */
    {
      key: "sapSrNo",
      label: "Sanction Request No.",
      render: (r) => (
        <>
          <b>{r.sapSrNo || r.id}</b>
          <small>{r.sapSrNo ? r.sanctionName || "" : "Not in SAP; LAS reference"}</small>
        </>
      ),
      export: (r) => r.sapSrNo || r.id,
    },
    {
      key: "name",
      label: "Customer",
      render: (r) => (
        <>
          <b>{r.name}</b>
          <small>{r.customerId}</small>
        </>
      ),
    },
    { key: "customerCode", label: "Customer code" },
    { key: "product", label: "Product" },
    {
      key: "requested",
      label: "Requested (₹)",
      render: (r) => num(r.requested),
    },
    {
      key: "sanction",
      label: "Sanctioned (₹)",
      render: (r) => num(r.sanction),
    },
    {
      key: "eligible",
      label: "Drawing power (₹)",
      render: (r) => num(r.eligible),
    },
    {
      key: "outstanding",
      label: "Outstanding (₹)",
      render: (r) => num(r.outstanding),
    },
    { key: "createdBy", label: "Created by" },
    {
      key: "createdAt",
      label: "Raised",
      render: (r) => date(r.createdAt),
      export: (r) => date(r.createdAt),
    },
    { key: "status", label: "Stage", render: (r) => <Badge>{r.status}</Badge> },
  ];
  const cc = [
    { key: "id", label: "Customer ID" },
    {
      key: "customerCode",
      label: "Customer code",
      render: (r) => r.customerCode || "—",
    },
    {
      key: "sapCustomer",
      label: "SAP customer",
      render: (r) => r.sapCustomer || "—",
    },
    {
      key: "name",
      label: "Customer",
      render: (r) => (
        <>
          <b>{r.name}</b>
          <small>{r.email}</small>
        </>
      ),
    },
    { key: "type", label: "Type" },
    { key: "pan", label: "PAN" },
    { key: "phone", label: "Phone" },
    { key: "dematId", label: "Demat account" },
    { key: "documentsCount", label: "Documents" },
    {
      key: "dedupe",
      label: "Dedupe",
      render: (r) => <Badge>{r.dedupe}</Badge>,
    },
    {
      key: "status",
      label: "KYC status",
      render: (r) => <Badge>{r.status}</Badge>,
    },
  ];
  const lc = [
    // SAP's numbers for the loan (rows.js loanRows): the Facility No, its Drawdown Nos (TRM deals) under it.
    {
      key: "sanctionNo",
      label: "Facility No / Drawdown No",
      render: (r) => (
        <>
          <b>{r.sanctionNo || r.id}</b>
          <small>{r.deals ? `Drawdown No ${r.deals}` : r.sanctionNo ? "No drawdown no. yet" : "LAS loan; no SAP number"}</small>
        </>
      ),
      export: (r) => [r.sanctionNo || r.id, r.deals].filter(Boolean).join(" / "),
    },
    {
      key: "name",
      label: "Customer",
      render: (r) => (
        <>
          <b>{r.name}</b>
          <small>{r.proposalId}</small>
        </>
      ),
    },
    { key: "customerCode", label: "Customer code" },
    { key: "product", label: "Product" },
    {
      key: "principal",
      label: "Principal (₹)",
      render: (r) => num(r.principal),
    },
    {
      key: "interest",
      label: "Interest due (₹)",
      render: (r) => num(r.interest),
    },
    {
      key: "accrued",
      label: "Unbilled interest (₹)",
      render: (r) => num(r.accrued),
    },
    {
      key: "outstanding",
      label: "Total outstanding (₹)",
      render: (r) => num(r.outstanding),
    },
    {
      key: "penalCharged",
      label: "Penal charged (₹)",
      render: (r) => (r.penalCharged ? num(r.penalCharged) : "—"),
    },
    {
      key: "maturity",
      label: "Matures",
      render: (r) => date(r.maturity),
      export: (r) => date(r.maturity),
    },
    { key: "dpd", label: "DPD" },
    {
      /* Whether the pledged securities still cover the loan: "Collateral shortfall" (a margin
         call: the customer must pledge more or repay) or "Fully covered". */
      key: "risk",
      label: "Collateral cover",
      render: (r) => <Badge>{r.risk}</Badge>,
    },
  ];
  const cols = [
    { key: "id", label: "Collateral ID" },
    {
      key: "name",
      label: "Security",
      render: (r) => (
        <>
          <b>{r.name}</b>
          <small>{security(r.securityId)?.isin}</small>
        </>
      ),
    },
    { key: "customer", label: "Customer" },
    { key: "customerCode", label: "Customer code" },
    { key: "quantity", label: "Quantity" },
    { key: "value", label: "Market value (₹)", render: (r) => num(r.value) },
    {
      key: "eligibleValue",
      label: "Cover value (₹)",
      render: (r) => num(r.eligibleValue),
    },
    { key: "depository", label: "Depository" },
    {
      key: "expiry",
      label: "Expires",
      // Compared as ISO, shown as DD-MM-YYYY.
      render: (r) => (
        <span className={r.expiry <= day() ? "danger-text" : ""}>
          {date(r.expiry)}
        </span>
      ),
    },
    {
      key: "status",
      label: "Pledge status",
      render: (r) => (
        <>
          <Badge>{r.status}</Badge>
          {r.status === "Pending" && (
            <small>{data.pledgeStages[r.pledgeStage]}</small>
          )}
        </>
      ),
    },
  ];
  const requestCols = [
    { key: "id", label: "Request" },
    { key: "type", label: "Type" },
    {
      key: "proposalId",
      label: "Facility",
      render: (r) => (
        <>
          {customerName(r.proposalId)}
          <small>{r.proposalId}</small>
        </>
      ),
    },
    { key: "amount", label: "Amount (₹)", render: (r) => num(r.amount) },
    {
      key: "createdAt",
      label: "Raised",
      render: (r) => date(r.createdAt),
      export: (r) => date(r.createdAt),
    },
    { key: "reference", label: "Reason / reference" },
    { key: "createdBy", label: "Maker" },
    {
      key: "status",
      label: "Status",
      render: (r) => <Badge>{r.status}</Badge>,
    },
  ];
  return { mc, cc, lc, cols, requestCols };
}
