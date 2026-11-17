import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "../../../src/App.jsx";
import { WorkspaceContext } from "../../../src/context/WorkspaceContext.jsx";
import { workspaceModel } from "../../../src/state/workspaceModel.js";
import { workflowForms } from "../../../src/forms/workflowForms.js";
import { tableRows } from "../../../src/tables/rows.js";
import { tableColumns } from "../../../src/tables/columns.jsx";
import { ModalHost } from "../../../src/modals/ModalHost.jsx";
import { ResultModal } from "../../../src/modals/ResultModal.jsx";
import { CustomerRequestDialog } from "../../../src/pages/customers/CustomerRequestDialog.jsx";
import { RejectDialog, ReturnDialog, ReverseDialog } from "../../../src/pages/customers/CustomerRequestActions.jsx";
import { PortalApplicationDialog } from "../../../src/pages/customers/PortalApplicationDialog.jsx";
import { PortalRejectDialog, PortalReturnDialog } from "../../../src/pages/customers/PortalActionDialogs.jsx";
import { CollateralDetail, DeleteCollateral } from "../../../src/pages/CollateralMasterPage.jsx";
import { DrawdownModal } from "../../../src/pages/loans/DrawdownModal.jsx";
import { DealDialog } from "../../../src/pages/loans/trm-deal/DealDialog.jsx";
import { PartnerDialog } from "../../../src/pages/loans/trm-deal/PartnerLink.jsx";
import { DrawdownMemoButton } from "../../../src/pages/loans/DrawdownMemo.jsx";
import { InvoiceRefModal } from "../../../src/pages/collections/InvoiceRefModal.jsx";
import { SanctionDetail } from "../../../src/pages/ApplicationsPage.jsx";
import { CollateralMasterPage, SecurityClassLink } from "../../../src/pages/CollateralMasterPage.jsx";
import { SettingsPage } from "../../../src/pages/SettingsPage.jsx";
import { NotificationBell } from "../../../src/layout/NotificationBell.jsx";
import { PdfViewer } from "../../../src/components/PdfViewer.jsx";
import { RequestReview } from "../../../src/pages/collections/Prepayment.jsx";
import { PledgingPreview } from "../../../src/pages/CollateralPledgingPage.jsx";
import { FacilityDialog } from "../../../src/pages/loans/trm-deal/FacilityDialog.jsx";
import { request as apiRequest } from "../../../src/api/client.js";
import { createDrawdown, resubmitDrawdown } from "../../../src/pages/loans/loanService.js";
import { LimitActionModal } from "../../../src/pages/reports/LimitActionModal.jsx";
import { ConfirmModal, ResultModal as AllocationResult, AllocationDetailModal } from "../../../src/pages/collections/ReceiptAllocation.jsx";
import { InvoiceReportTab, DetailModal, PostModal, ResultModal as InvoiceResult } from "../../../src/pages/collections/InvoiceReportTab.jsx";
import { PenalBreakdown } from "../../../src/pages/reports/DpdAgeingReport.jsx";
import { PrepaymentForm } from "../../../src/pages/collections/Prepayment.jsx";
import { CashflowDrawer } from "../../../src/pages/collections/CreateReceiptTab.jsx";
import { Table } from "../../../src/components/Table.jsx";
import { KpiButton } from "../../../src/components/KpiButton.jsx";
import { SanctionMemoButton } from "../../../src/modals/details/SanctionMemo.jsx";
import { RemarksDialog } from "../../../src/components/RemarksDialog.jsx";
import { VendorRequestScreen } from "../../../src/pages/customers/VendorRequestScreen.jsx";
import "../../../src/styles/tokens.css";
import "../../../src/styles/base.css";
import "../../../src/styles/layout.css";
import "../../../src/styles/components.css";
import "../../../src/styles/pages.css";
import "../../../src/styles/app.css";
import "../../../src/styles/reports.css";
import "../../../src/styles/customerQueue.css";
import "../../../src/styles/vendorRequest.css";
import "../../../src/styles/reportingTheme.css";
import "../../../src/styles/uniform.css";

const noAction = () => {};
function Catalog({ fixture }) {
  const name = new URLSearchParams(location.search).get("case");
  const [modal, setModal] = useState(null), [error, setError] = useState("");
  const [dismissed, setDismissed] = useState(false);
  const finish = new URLSearchParams(location.search).get("interactive") === "1" ? () => setDismissed(true) : noAction;
  const data = fixture.data, r = fixture.receipt, request = fixture.customerRequest, flow = fixture.flow;
  const p = data.proposals[0];
  if (name === "pledging-preview") data.pledging = { source: "test", records: [{ companyCode: p.companyCode, sanctionNo: p.sapSrNo, customerNo: p.partner, customerName: fixture.name, lines: (p.collateralLines || []).map((l, i) => ({ id: i + 1, security: l.securityClass || l.securityId, collateralType: l.productType, isin: l.isin, quantity: l.quantity, collateralValue: l.price, totalValue: l.value, ltv: l.ltvPercent, maxLoanAmount: l.maxLoanAmount, status: "02", statusDesc: "Pledged" })) }] };
  let ws = { user: { username: "checker", role: "admin" }, data, modal, setModal, error, setError, busy: false, setNotice: noAction, setTab: noAction, go: noAction, reload: async () => data, act: async (action, payload, close = true) => { const result = await apiRequest("/command", { action, payload }); if (close && new URLSearchParams(location.search).get("interactive") === "1") setModal(null); return result; }, run: noAction,
    form: (title, action, fields, initial = {}, extra = {}, after, columns, submit, confirm, size) => setModal({ type: "form", title, action, fields, initial, extra, after, columns, submit, confirm, size }) };
  ws = { ...ws, ...workspaceModel(ws) };
  ws = { ...ws, ...workflowForms(ws) };
  ws = { ...ws, ...tableRows(ws) };
  ws = { ...ws, ...tableColumns(ws) };
  useEffect(() => {
    const forms = {
      "form-customer": () => ws.newCustomer(), "form-proposal": () => ws.newProposal(), "form-drawdown": () => ws.drawdown(p), "form-receipt": () => ws.receipt(),
      "form-receipt-reject": () => ws.rejectReceipt(r), "form-receipt-return": () => ws.returnReceipt(r), "form-security": () => ws.securityForm(data.securities[0]),
      "form-request": () => ws.approveRequest(data.requests[0]), "form-collateral": () => ws.addCollateral(p.id),
      "edit-application": () => ws.editProposal(fixture.editApplication),
      "security-create": () => ws.securityForm(),
    };
    if (name === "drawdown-approval") setModal({ type: "request", drawdown: fixture.pendingDrawdown });
    else if (forms[name]) forms[name]();
    else if (["customer", "facility", "proposal", "collateral", "request", "receipt", "receiptAllocation", "invoice", "margin", "sale", "journal", "security", "notification"].includes(name)) {
      const key = { customer: "customers", proposal: "proposals", collateral: "collateral", request: "requests", receipt: "receipts", receiptAllocation: "receipts", invoice: "invoices", margin: "margins", sale: "sales", journal: "journals", security: "securities", notification: "notifications" }[name];
      setModal(name === "facility" ? { type: name, facility: fixture.facility } : { type: name, id: data[key][0].id });
    }
  }, []);
  const callbacks = { onClose: finish, onConfirm: noAction, onDone: finish, onCreate: async (facility, form, request) => { await (request ? resubmitDrawdown(request, form) : createDrawdown(facility, form)); finish(); }, onApprove: noAction, onReject: noAction, onReturn: noAction, onReverse: noAction, onEdit: noAction };
  const detail = { companyCode: "1000", custNo: "700000121", custName: fixture.name, sanctionNo: "100352", disbursementNo: "70000008", receiptNo: r.id, flowText: "1200 - Interest Due", payDate: "2026-11-01", allocDate: "2026-11-16", allocated: 1200000, flowAmount: 1500000, flowRemaining: 300000, flowBalance: 300000, enteredBy: "FS_CHECKER", enteredOn: "2026-11-16" };
  const plan = { receipt: { ...r, receiptNo: r.id, custNo: r.customerCode, custName: fixture.name, purposeText: "Overdue", remaining: r.amount }, amount: r.amount, allocated: 1200000, eligible: 1500000, remaining: 0, carried: [], basis: "sanction", dues: [{ ...flow, due: 1500000, allocated: 1200000, after: 300000, status: "Partially Paid", seq: 1, ahead: 0 }], disbursements: [{ disbursementNo: "70000008", disbursementDate: "2026-01-01", sanctionNo: "100352", customer: r.customerCode, dues: 1500000, allocated: 1200000, after: 300000, status: "Partially Cleared" }] };
  const allocationRun = { results: [{ ...plan, status: "S", srNo: r.id, companyCode: "1000", allocationNo: "1000000035", received: r.amount, full: true, dues: plan.dues.map(d => ({ ...d, allocation: d.allocated, dueAmount: d.due, balance: d.after })) }] };
  const invoiceResult = [{ companyCode: "1000", deal: "70000008", batch: { companyCode: "1000", deal: "70000008", dueDate: "2026-11-16", rows: [flow], amount: 1500000 }, status: "S", ok: true, success: true, documents: [{ accountingDocument: "1900000012", companyCode: "1000", fiscalYear: "2026" }], messages: [{ text: "Accounting document posted successfully." }] }];
  const views = {
    "invoice-viewer": <InvoiceReportTab />,
    "pledging-preview": <PledgingPreview id={p.id} {...callbacks} />,
    "sap-facility": <FacilityDialog target={{ companyCode: "1000", facility: "100352" }} {...callbacks} />,
    "portal-return-maker": <PortalReturnDialog app={fixture.portal} role="maker" {...callbacks} />,
    "partner-record": <PartnerDialog partner="700000121" {...callbacks} />,
    "collateral-create": <CollateralMasterPage />,
    "collateral-edit": <CollateralMasterPage />,
    "security-lookup": <SecurityClassLink securityClass={fixture.master.securityClass} />,
    "sanction-record": <SanctionDetail s={{ CompanyCode: "1000", SrNo: p.sapSrNo, ApplicationId: p.id, SanctionNumber: "100352", BusinessPartner: p.partner, BusinessPartnerDescription: fixture.name, Status: "02", LoanType: "LAS", RequestedAmount: 20000000, Currency: "INR", CollateralLines: [fixture.master] }} {...callbacks} />,
    "invoice-ref-sanction": <InvoiceRefModal open={{ kind: "sanction", row: flow }} rows={[flow]} {...callbacks} />,
    "invoice-ref-drawdown": <InvoiceRefModal open={{ kind: "disbursement", row: flow }} rows={[flow]} {...callbacks} />,
    "drawdown-memo": <DrawdownMemoButton d={{ ...fixture.prepayment, amount: 12345678.92, interestRate: 12.5, status: "Approved", requestId: "1000000236" }} />,
    "drawdown-edit": <DrawdownModal facility={{ ...fixture.facility, applicationId: p.id }} request={{ id: "RETURNED-1", requestId: "RETURNED-1", srNo: "1000000236", amount: 1234567.89, startDate: "2026-11-13", endDate: "2027-01-01", rate: 12.5, repaymentType: "02", drawdownProduct: "TERM_LOAN", status: "Returned" }} {...callbacks} />,
    "customer-edit": <VendorRequestScreen request={{ ...request, status: "Returned" }} {...callbacks} />,
    "customer-approved": <CustomerRequestDialog request={{ ...request, status: "Approved", sapCustomer: "700000121" }} canAct {...callbacks} />,
    "policy-edit": <SettingsPage />,
    "notifications": <div style={{ position: "fixed", top: 10, right: 20 }}><NotificationBell /></div>,
    "pdf-viewer": <PdfViewer title="Customer supporting document" subtitle={fixture.name} url="about:blank" fileName="supporting-document.pdf" {...callbacks} />,
    "prepayment-review": <RequestReview book={fixture.prepaymentBook} id="PP-1" checker user={{ username: "FS_CHECKER" }} {...callbacks} />,
    "prepayment-edit": <RequestReview book={{ ...fixture.prepaymentBook, requests: fixture.prepaymentBook.requests.map(r => ({ ...r, status: "04" })) }} id="PP-1" resubmit user={{ username: "FS_MAKER" }} {...callbacks} />,
    "prepayment-approved": <RequestReview book={{ ...fixture.prepaymentBook, requests: fixture.prepaymentBook.requests.map(r => ({ ...r, status: "02", approvedBy: "FS_CHECKER" })) }} id="PP-1" user={{ username: "FS_MAKER" }} {...callbacks} />,
    "prepayment-missing-disbursement": <RequestReview book={{ ...fixture.prepaymentBook, disbursements: [] }} id="PP-1" {...callbacks} />,
    "trm-deal": <DealDialog target={{ companyCode: "1000", deal: "70000008" }} {...callbacks} />,
    "customer-record": <CustomerRequestDialog request={request} canAct canEdit canChangeDocuments {...callbacks} />,
    "customer-reject": <RejectDialog requests={[request]} {...callbacks} />,
    "customer-return": <ReturnDialog request={request} {...callbacks} />,
    "customer-reverse": <ReverseDialog request={request} {...callbacks} />,
    "portal-record": <PortalApplicationDialog id={71} role="checker" {...callbacks} />,
    "portal-document": <PortalApplicationDialog id={71} role="checker" {...callbacks} />,
    "portal-reject": <PortalRejectDialog app={fixture.portal} {...callbacks} />,
    "portal-return": <PortalReturnDialog app={fixture.portal} role="checker" {...callbacks} />,
    "security-class": <CollateralDetail record={fixture.master} {...callbacks} />,
    "security-delete": <DeleteCollateral record={fixture.master} {...callbacks} />,
    "drawdown-form": <DrawdownModal facility={{ ...fixture.facility, applicationId: p.id }} {...callbacks} />,
    "limit-action": <LimitActionModal row={{ facilityId: "100352", customerName: fixture.name, updatedCollateralValue: 15500000, previousCollateralValue: 20000000, difference: -4500000 }} onSelect={noAction} {...callbacks} />,
    "allocation-confirm": <ConfirmModal preview={{ companyCode: "1000", asOf: "2026-11-16", items: [plan] }} posting={{ busy: false, error: "" }} onCancel={noAction} {...callbacks} />,
    "allocation-result": <AllocationResult run={allocationRun} {...callbacks} />,
    "allocation-detail": <AllocationDetailModal detail={detail} {...callbacks} />,
    "invoice-due": <DetailModal rows={[flow]} invoiced={false} {...callbacks} />,
    "invoice-detail": <DetailModal rows={[{ ...flow, invoiced: true, documents: [{ accountingDocument: "1900000012", fiscalYear: "2026" }] }]} invoiced {...callbacks} />,
    "invoice-post": <PostModal batches={[{ companyCode: "1000", deal: "70000008", dueDate: "2026-11-16", flowIds: ["FLOW1"], rows: [flow], amount: 1500000, customerName: fixture.name }]} onCancel={noAction} {...callbacks} />,
    "invoice-result": <InvoiceResult results={invoiceResult} onInvoiced={noAction} {...callbacks} />,
    "penal-breakdown": <PenalBreakdown row={{ disbursementNo: "70000008", customerNo: "700000121", customerName: fixture.name, sanctionNo: "100352", penalRate: 3, penalToDate: 15678.92, instalments: [{ ...flow, kind: "interest", due: 1500000, paid: 1200000, balance: 300000, payments: [], periods: [] }] }} keyDate="2026-11-16" unit="INR" {...callbacks} />,
    "prepayment-form": <PrepaymentForm d={fixture.prepayment} base={{ flows: [{ id: "P1", companyCode: "1000", disbursementNo: "70000008", flowType: "1110", flowName: "Loan: Principal Repayment", dueDate: "2027-01-01", amount: 100000000, allocated: 0, balance: 100000000 }], receipts: [{ id: "R1", srNo: "1000000237", companyCode: "1000", customer: "700000121", sanctionNo: "100352", disbursementNo: "70000008", date: "2026-11-01", amount: 25000000, remaining: 25000000 }], pending: [], keyDate: "2026-11-16" }} {...callbacks} />,
    "cashflow-drawer": <CashflowDrawer scope={{ companyCode: "1000", customer: "0700000121", sanctionNo: "100352", disbursement: "D1" }} pools={{ sanctions: [{ value: "100352", companyCode: "1000", customer: "0700000121", label: "100352 - Western Infrastructure" }], disbursements: [{ value: "D1", companyCode: "1000", customer: "0700000121", sanctionNo: "100352", transactionNo: "70000008", label: "70000008" }] }} customers={[{ value: "0700000121", label: fixture.name }]} {...callbacks} />,
    "result-success": <ResultModal tone="success" title="Application saved successfully" lines={["The application was saved and initiated for collateral pledging.", "Request No. 1000000235"]} {...callbacks} />,
    "result-error": <ResultModal tone="error" title="SAP approval could not be completed" lines={["The facility could not be created because required banking details are incomplete.", "The application remains pending. Correct the details and retry approval."]} {...callbacks} />,
    "drawdown-reject": <RemarksDialog kind="reject" record="drawdown 1000000236" onSubmit={async () => {}} {...callbacks} />,
    "drawdown-pushback": <RemarksDialog kind="pushback" record="drawdown 1000000236" onSubmit={async () => {}} {...callbacks} />,
    "onboarding-discard": <VendorRequestScreen {...callbacks} />,
    "table-layout": <Table name="Customer records" rows={[{ id: "1000000235", customer: fixture.name, company: "1000", amount: 12345678.92, date: "2026-11-16", status: "Approved" }]} cols={[{ key: "id", label: "Request No." }, { key: "customer", label: "Customer Legal Name" }, { key: "company", label: "Company Code" }, { key: "amount", label: "Sanction Amount" }, { key: "date", label: "Created On" }, { key: "status", label: "Approval Status" }]} />,
    "kpi-drill": <KpiButton title="Sanctioned facilities" value="12,34,56,789.92" drill={{ rows: [{ id: "100352", customer: fixture.name, amount: 123456789.92 }], cols: [{ key: "id", label: "Facility No." }, { key: "customer", label: "Customer" }, { key: "amount", label: "Sanction Amount" }] }}>Sanctioned facilities</KpiButton>,
    "sanction-memo": <SanctionMemoButton p={p} />,
  };
  return <WorkspaceContext.Provider value={ws}><div className="app"><main className="content">{!dismissed && (views[name] || (["layout-save", "layout-delete"].includes(name) ? views["table-layout"] : null))}</main><ModalHost /></div></WorkspaceContext.Provider>;
}
fetch("/visual-data.json").then(r => r.json()).then(fixture => createRoot(document.getElementById("root")).render(<Catalog fixture={fixture} />));
