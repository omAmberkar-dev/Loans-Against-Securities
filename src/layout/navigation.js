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
  HandCoins,
  Landmark,
  Layers,
  LayoutDashboard,
  ListChecks,
  ReceiptText,
  Settings,
  ShieldCheck,
  Users,
  WalletCards,
} from "lucide-react";
export const NAV = [
  ["overview", "Overview", LayoutDashboard],
  ["customers", "Customer onboarding", Users],
  ["collateralmaster", "Collateral master maintenance", Database],
  ["proposals", "Applications & sanctions", FileText],
  ["collateral", "Collateral & pledges", ShieldCheck],
  ["loans", "Loans & drawdowns", WalletCards],
  // "Collections & invoicing" until 2026-10-13, when invoicing got its own page.
  ["collections", "Collections", Landmark],
  ["allocations", "Allocations", ListChecks, "checker"],
  ["invoicing", "Invoicing", ReceiptText, "checker"],
  ["prepayment", "Prepayment", HandCoins],
  // A checker approves on Prepayment itself; an admin (maker and checker) reaches it here.
  ["prepaymentapproval", "Prepayment Approval", BadgeCheck, "admin"],
  ["risk", "Margin & risk monitor", Activity],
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
  collateral: "Servicing",
  masterdata: "Administration",
};
export const DESC = {
  overview:
    "A clear view of your lending portfolio, collateral and daily operations.",
  customers: "Onboard customers, review documents and track KYC readiness.",
  collateralmaster:
    "Create and maintain the SAP security classes that collateral is recorded against.",
  proposals:
    "Guide every application from assessment to sanction and disbursement.",
  collateral:
    "Manage pledged securities, confirmations, additions and releases.",
  loans: "Manage facilities, approve drawdowns and track each loan tranche.",
  collections: "Record receipts, submit them for approval and track their status.",
  allocations: "Approve the allocation of approved receipts and review the allocation history.",
  prepayment: "Prepay a disbursement's principal dues from the excess of approved receipts.",
  prepaymentapproval: "Approve, push back or reject the prepayment requests the makers submitted.",
  invoicing: "A read-only report of invoices, by company code, due date and customer.",
  risk: "Monitor drawing power, resolve shortfalls and manage collateral sales.",
  masterdata:
    "Approved securities, and every status code this workspace runs on.",
  accounting: "Review balanced accounting entries (not yet posted to SAP: no posting service is connected).",
  reports:
    "Regulatory reporting: days past due and asset classification of the loan book.",
  settings: "Configure lending policies and review external service readiness.",
};
