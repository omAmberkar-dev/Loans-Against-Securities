/*
 * The sidebar's pages, in order, and the one-line description under each heading.
 */
import {
  Activity,
  BarChart3,
  Building2,
  Database,
  FileText,
  Landmark,
  Layers,
  LayoutDashboard,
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
  ["collections", "Collections & invoicing", Landmark],
  ["risk", "Margin & risk monitor", Activity],
  ["masterdata", "Master data", Layers],
  ["accounting", "SAP accounting", Building2],
  ["reports", "Reports & audit", BarChart3],
  ["settings", "Settings & integrations", Settings],
];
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
  collections: "Record receipts, allocate dues and manage interest invoicing.",
  risk: "Monitor drawing power, resolve shortfalls and manage collateral sales.",
  masterdata:
    "Approved securities, and every status code this workspace runs on.",
  accounting: "Review balanced accounting entries and simulated SAP postings.",
  reports:
    "Explore portfolio reports, workflow history and workbook requirements.",
  settings: "Configure lending policies and review external service readiness.",
};
