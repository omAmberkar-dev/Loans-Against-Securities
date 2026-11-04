/*
 * Column definitions shared by the list screens and the reports:
 * mc applications · cc customers · lc loans · cols collateral · requestCols requests.
 */
import { alphaOut } from "../utils/sapNumber.js";
import React from "react";
import { Badge } from "../components/Badge.jsx";
import { date, day, num } from "../utils/format.js";
import { applicationId } from "../utils/display.js";
export function tableColumns(workspace) {
  const { customerName, data, security } = workspace;
  const mc = [
    {
      key: "sapSrNo",
      label: "Request Id",
      render: (r) => <b>{alphaOut(r.sapSrNo) || r.id}</b>,
      export: (r) => r.sapSrNo || r.id,
    },
    { key: "sanctionName", label: "Sanction name" },
    { key: "source", label: "Record source", render: (r) => r.sapSrNo ? "SAP" : "LAS reference", export: (r) => r.sapSrNo ? "SAP" : "LAS reference" },
    {
      key: "name",
      label: "Customer",
      render: (r) => <b>{r.name}</b>,
    },
    { key: "customerId", label: "Customer ID" },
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
      render: (r) => <b>{r.name}</b>,
    },
    { key: "email", label: "Email" },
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
    {
      key: "sanctionNo",
      label: "Facility No",
      render: (r) => <b>{alphaOut(r.sanctionNo) || "No facility no."}</b>,
      export: (r) => r.sanctionNo || "",
    },
    { key: "deals", label: "Drawdown No", render: (r) => r.deals || "Not assigned yet" },
    { key: "id", label: "Loan ID" },
    {
      key: "name",
      label: "Customer",
      render: (r) => <b>{r.name}</b>,
    },
    { key: "proposalId", label: "Application ID", render: (r) => applicationId(r.proposalId), export: (r) => applicationId(r.proposalId) },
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
      render: (r) => <b>{r.name}</b>,
    },
    { key: "isin", label: "ISIN", render: (r) => security(r.securityId)?.isin || "", export: (r) => security(r.securityId)?.isin || "" },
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
      render: (r) => <Badge>{r.status}</Badge>,
    },
    { key: "pledgeStage", label: "Pledge step", render: (r) => r.status === "Pending" ? data.pledgeStages[r.pledgeStage] : "", export: (r) => r.status === "Pending" ? data.pledgeStages[r.pledgeStage] : "" },
  ];
  const requestCols = [
    { key: "id", label: "Request" },
    { key: "type", label: "Type" },
    {
      key: "proposalId",
      label: "Application ID",
      render: (r) => applicationId(r.proposalId),
      export: (r) => applicationId(r.proposalId),
    },
    { key: "customer", label: "Customer", render: (r) => customerName(r.proposalId), export: (r) => customerName(r.proposalId) },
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
