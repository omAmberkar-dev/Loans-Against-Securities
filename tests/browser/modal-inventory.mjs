// Reconcile every source dialog site with the browser cases that exercise it.
// This inventory records coverage; the Playwright run supplies the actual result.
import { readdir, readFile, writeFile } from "node:fs/promises";
import { parse } from "@babel/parser";
import { MODAL_CASES } from "./fixtures/modalCases.mjs";

const coverage = {
  "src/components/Form.jsx#Form": { tests: ["sanctions.spec.mjs"], note: "Nested save/pledging confirmation, validation and duplicate-click protection." },
  "src/components/KpiButton.jsx#KpiButton": ["kpi-drill"],
  "src/components/Modal.jsx#Modal": { cases: MODAL_CASES, tests: ["ui.spec.mjs"], note: "Shared primitive; focus containment, Escape, stacked dialogs and footer access." },
  "src/components/PdfViewer.jsx#PdfViewer": ["pdf-viewer", "invoice-viewer", "portal-document", "drawdown-memo"],
  "src/components/RemarksDialog.jsx#RemarksDialog": ["drawdown-reject", "drawdown-pushback"],
  "src/components/TableLayouts.jsx#LayoutToolbar": ["layout-delete"],
  "src/components/TableLayouts.jsx#ChangeLayout": ["table-layout"],
  "src/components/TableLayouts.jsx#SaveLayout": ["layout-save"],
  "src/layout/NotificationBell.jsx#NotificationBell": ["notifications"],
  "src/modals/details/SanctionMemo.jsx#SanctionMemoButton": ["sanction-memo"],
  "src/modals/ModalHost.jsx#ModalHost": ["customer", "facility", "proposal", "collateral", "request", "receipt", "receiptAllocation", "invoice", "margin", "sale", "journal", "security", "notification", "form-customer", "form-proposal", "form-drawdown", "form-receipt-reject", "form-receipt-return", "form-security", "form-request", "form-collateral", "edit-application", "security-create", "drawdown-approval"],
  "src/modals/ResultModal.jsx#ResultModal": ["result-success", "result-error"],
  "src/pages/ApplicationsPage.jsx#SanctionDetail": ["sanction-record"],
  "src/pages/CollateralMasterPage.jsx#SecurityClassLink": ["security-lookup"],
  "src/pages/CollateralMasterPage.jsx#CollateralDetail": ["security-class", "collateral-create", "collateral-edit"],
  "src/pages/CollateralMasterPage.jsx#DeleteCollateral": ["security-delete"],
  "src/pages/CollateralPledgingPage.jsx#PreviewOf": ["pledging-preview"],
  "src/pages/collections/CreateReceiptTab.jsx#CashflowDrawer": ["cashflow-drawer"],
  "src/pages/collections/InvoiceRefModal.jsx#InvoiceRefModal": ["invoice-ref-sanction", "invoice-ref-drawdown"],
  "src/pages/collections/InvoiceReportTab.jsx#InvoiceReportTab": ["invoice-viewer"],
  "src/pages/collections/InvoiceReportTab.jsx#DetailModal": ["invoice-due", "invoice-detail"],
  "src/pages/collections/InvoiceReportTab.jsx#PostModal": ["invoice-post"],
  "src/pages/collections/InvoiceReportTab.jsx#ResultModal": ["invoice-result"],
  "src/pages/collections/Prepayment.jsx#RequestReview": ["prepayment-review", "prepayment-edit", "prepayment-approved", "prepayment-missing-disbursement"],
  "src/pages/collections/Prepayment.jsx#PrepaymentForm": ["prepayment-form"],
  "src/pages/collections/ReceiptAllocation.jsx#ConfirmModal": ["allocation-confirm"],
  "src/pages/collections/ReceiptAllocation.jsx#ResultModal": ["allocation-result"],
  "src/pages/collections/ReceiptAllocation.jsx#AllocationDetailModal": ["allocation-detail"],
  "src/pages/customers/CustomerRequestActions.jsx#Frame": ["customer-reject", "customer-return", "customer-reverse", "portal-reject", "portal-return"],
  "src/pages/customers/CustomerRequestActions.jsx#RejectDialog": ["customer-reject"],
  "src/pages/customers/CustomerRequestActions.jsx#ReverseDialog": ["customer-reverse"],
  "src/pages/customers/CustomerRequestActions.jsx#ReturnDialog": ["customer-return"],
  "src/pages/customers/CustomerRequestDialog.jsx#CustomerRequestDialog": ["customer-record", "customer-approved"],
  "src/pages/customers/PortalActionDialogs.jsx#PortalRejectDialog": ["portal-reject"],
  "src/pages/customers/PortalActionDialogs.jsx#PortalReturnDialog": ["portal-return", "portal-return-maker"],
  "src/pages/customers/PortalApplicationDialog.jsx#PortalApplicationDialog": ["portal-record", "portal-document"],
  "src/pages/customers/vendorRequest/StepReview.jsx#TermsModal": { tests: ["onboarding.spec.mjs"], note: "Terms scroll gate and acceptance in the populated onboarding journey." },
  "src/pages/customers/VendorRequestScreen.jsx#VendorRequestScreen": { cases: ["customer-edit", "onboarding-discard"], tests: ["onboarding.spec.mjs", "action-states.spec.mjs"], note: "Create/edit wizard, terms, discard confirmation, submission result and failed document upload retry." },
  "src/pages/loans/DrawdownMemo.jsx#DrawdownMemoButton": ["drawdown-memo"],
  "src/pages/loans/DrawdownModal.jsx#DrawdownModal": ["drawdown-form", "drawdown-edit"],
  "src/pages/loans/trm-deal/DealDialog.jsx#DealDialog": ["trm-deal"],
  "src/pages/loans/trm-deal/FacilityDialog.jsx#FacilityDialog": ["sap-facility"],
  "src/pages/loans/trm-deal/PartnerLink.jsx#PartnerDialog": ["partner-record"],
  "src/pages/reports/DpdAgeingReport.jsx#PenalBreakdown": ["penal-breakdown"],
  "src/pages/reports/LimitActionModal.jsx#LimitActionModal": ["limit-action"],
};

async function files(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  return (await Promise.all(entries.map(e => e.isDirectory() ? files(`${dir}/${e.name}`) : e.name.endsWith(".jsx") ? [`${dir}/${e.name}`] : []))).flat();
}
const sites = [];
for (const file of await files("src")) {
  const source = await readFile(file, "utf8"), ast = parse(source, { sourceType: "module", plugins: ["jsx"] });
  function walk(node, ancestors = []) {
    if (!node || typeof node !== "object" || !node.type) return;
    if (node.type === "JSXOpeningElement") {
      const tag = node.name.name;
      const role = node.attributes.find(a => a.name?.name === "role");
      if (["Modal", "Frame", "PdfViewer"].includes(tag) || role?.value?.value === "dialog") {
        const fn = [...ancestors].reverse().find(a => ["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(a.type));
        const owner = fn?.id?.name || [...ancestors].reverse().find(a => a.type === "VariableDeclarator")?.id?.name || "module";
        const key = `${file}#${owner}`, raw = coverage[key], mapped = Array.isArray(raw) ? { cases: raw } : raw;
        if (mapped?.cases?.some(name => !MODAL_CASES.includes(name))) throw new Error(`Unknown browser case in ${key}`);
        sites.push({ file, line: node.loc.start.line, owner, tag, coverage: mapped || null });
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (["loc", "start", "end", "comments", "tokens"].includes(key)) continue;
      if (Array.isArray(value)) value.forEach(child => walk(child, [...ancestors, node]));
      else if (value?.type) walk(value, [...ancestors, node]);
    }
  }
  walk(ast);
}
const uncovered = sites.filter(site => !site.coverage);
const report = { generatedAt: new Date().toISOString(), dialogSites: sites.length, rendererOwners: new Set(sites.map(s => `${s.file}#${s.owner}`)).size, catalogScenarios: MODAL_CASES.length, uncovered, sites };
const target = process.argv.find(a => a.startsWith("--out="))?.slice(6);
if (target) await writeFile(target, JSON.stringify(report, null, 2) + "\n");
console.log(JSON.stringify({ ...report, sites: undefined }));
if (uncovered.length) process.exitCode = 1;
