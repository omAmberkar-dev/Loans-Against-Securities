/*
 * The sidebar's pages, in order, and the one-line description under each heading. A
 * fourth element limits a page to a role: "checker" pages are shown to checkers (and
 * admins) only, "admin" pages to admins (maker and checker both) only.
 */
import {
  Activity,
  BadgeCheck,
  BarChart3,
  Building2,
  Database,
  FileText,
  GitBranch,
  HandCoins,
  Landmark,
  Layers,
  LayoutDashboard,
  ListChecks,
  Lock,
  ReceiptText,
  Settings,
  Users,
  WalletCards,
} from "lucide-react";
export const NAV = [
  ["overview", "Overview", LayoutDashboard],
  ["lifecycle", "Application lifecycle", GitBranch],
  ["customers", "Customer onboarding", Users],
  ["collateralmaster", "Collateral master maintenance", Database],
  ["proposals", "Applications & sanctions", FileText],
  // Between the Sanction Maker and the Sanction Checker (human, 2026-11-03): TPI pledges a new
  // application's collateral. The only collateral pledging page: "Collateral & pledges" was
  // removed (human, 2026-11-03).
  ["pledging", "Collateral pledging", Lock],
  ["loans", "Loans & drawdowns", WalletCards],
  // "Collections & invoicing" until 2026-10-13, when invoicing got its own page.
  ["collections", "Collections", Landmark],
  ["allocations", "Allocations", ListChecks, "checker"],
  ["invoicing", "Invoicing", ReceiptText, "checker"],
  ["prepayment", "Prepayment", HandCoins],
  // A checker approves on Prepayment itself; an admin (maker and checker) reaches it here.
  ["prepaymentapproval", "Prepayment Approval", BadgeCheck, "admin"],
  // Replaced the "Margin & risk monitor" (human, 2026-11-03): its in-app pledges and prices are
  // never filled from SAP. The key stays "risk", so every link to it still lands here.
  ["risk", "Collateral shortfall monitoring", Activity],
  ["masterdata", "Master data", Layers],
  ["accounting", "SAP accounting", Building2],
  ["reports", "Reports & audit", BarChart3],
  ["settings", "Settings & integrations", Settings],
];
/* The sidebar's group labels, each shown above the page it names (the reference UI's
   Dashboard · Origination · Servicing · Administration). Labels only: no page moves. */
export const NAV_GROUPS = {
  overview: "Dashboard",
  customers: "Origination",
  loans: "Servicing",
  masterdata: "Administration",
};
export const DESC = {
  overview:
    "A clear view of your lending portfolio, collateral and daily operations.",
  lifecycle: "Follow every phase of the loan journey, from customer onboarding to facility closure.",
  customers: "Onboard customers, review documents and track KYC readiness.",
  collateralmaster:
    "Create and maintain the SAP security classes that collateral is recorded against.",
  proposals:
    "Guide every application from assessment to sanction and disbursement.",
  pledging:
    "Each new application's collateral, sent to TPI for pledging. The Sanction Checker sees an application once TPI has pledged it.",
  loans: "Manage facilities, approve drawdowns and track each loan tranche.",
  collections: "Record receipts, submit them for approval and track their status.",
  allocations: "Approve the allocation of approved receipts and review the allocation history.",
  prepayment: "Prepay a disbursement's principal dues from the excess of approved receipts.",
  prepaymentapproval: "Approve, push back or reject the prepayment requests the makers submitted.",
  invoicing: "A read-only report of invoices, by company code, due date and customer.",
  risk: "Each active loan's pledged securities valued daily at FSDB prices against its outstanding: shortfalls, customer notices and their resolution.",
  masterdata:
    "Approved securities and lending reference data.",
  accounting: "Review balanced accounting entries across the loan book.",
  reports:
    "Regulatory reporting: days past due and asset classification of the loan book.",
  settings: "Configure lending policies and review external service readiness.",
};
