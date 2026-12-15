/*
 * The sidebar's pages, in order, and the one-line description under each heading. A
 * fourth element limits a page: "checker" pages are shown to checkers (and admins) only, "admin" pages to
 * admins (maker and checker both) only, and command keys ("userDisplay|roleDisplay") to users holding one of
 * their grants (src/utils/authorizations.js).
 */
import {
  BadgeCheck,
  BarChart3,
  Gauge,
  Building2,
  Database,
  FileText,
  GitBranch,
  HandCoins,
  Banknote,
  Landmark,
  Layers,
  LayoutDashboard,
  ListChecks,
  Lock,
  ReceiptText,
  Users,
  UserCog,
  UserCircle,
  Plug,
  Scale,
  Server,
  Settings,
  WalletCards, Undo2, FileCheck2, Gavel } from "lucide-react";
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
  ["allocations", "Allocations", ListChecks, "allocationView|allocationPost"],
  ["invoicing", "Invoicing", ReceiptText, "checker"],
  ["prepayment", "Prepayment", HandCoins],
  // A checker approves on Prepayment itself; an admin (maker and checker) reaches it here.
  ["prepaymentapproval", "Prepayment Approval", BadgeCheck, "admin"],
  // Below Prepayment (human, 2026-11-17), after the SAP program ZFS_DEMO_R010: the drawdown deals'
  // disbursement payments, To be posted and Posted (ZFS_SB_PAYMENTMONITOR_O4_API).
  ["paymentmonitor", "Payment Monitor", Banknote],
  // A receipt's excess refunded to the customer, maker then checker (human, 2026-11-17).
  ["refund", "Refund", Undo2],
  // Pledged shares sold when the collateral falls short (docs/SALE-OF-SECURITIES.md).
  ["sale", "Sale of Securities", Gavel],
  // The facilities past maturity with nothing outstanding, ready for the maker to close (human, 2026-11-17).
  // Gated by the closure grants (utils/authorizations.js): the maker and admin (closure:create) and the checker and admin (closure:approve) see it; nobody else.
  ["closure", "Loan closure", FileCheck2, "closureInitiate|closureDecide"],
  ["masterdata", "Master data", Layers],
  // Its own page (human, 2026-11-04), in the Administration section; not under Reports & audit.
  ["limits", "Limit monitoring", Gauge],
  ["accounting", "SAP accounting", Building2],
  ["reports", "Reports & audit", BarChart3],
  // User and role administration (docs/ROLE-BASED-USERS.md): shown with the userAdmin or roleAdmin display grant.
  ["access", "Users & roles", UserCog, "userDisplay|roleDisplay"],
  // Reached from the avatar menu, not the sidebar: no section lists it.
  ["profile", "My profile", UserCircle],
  // "Settings & integrations" split in three (human, 2026-12-10). Reached by their routes; the sidebar lists the tabbed Settings page.
  ["lendingpolicy", "Lending policy", Scale],
  ["integrations", "Integrations", Plug, "settingsSave"],
  ["sapconfig", "SAP configuration", Server, "settingsSave"],
  // The tabbed Settings page (Lending policy, Integrations, SAP configuration, URLs), listed in Admin & reporting.
  ["settings", "Settings", Settings],
];
/* The sidebar's sections: each is a dropdown header, and its pages sit under it, aligned with it.
   A page missing from NAV is not shown; a section with no visible page is not shown either. */
export const SECTIONS = [
  { label: "Dashboard", pages: ["overview", "lifecycle"] },
  { label: "Customers & applications", pages: ["customers", "collateralmaster", "proposals", "pledging"] },
  {
    label: "Loans & servicing",
    pages: ["loans", "collections", "allocations", "invoicing", "prepayment", "prepaymentapproval", "paymentmonitor", "refund", "sale", "closure"],
  },
  { label: "Admin & reporting", pages: ["masterdata", "limits", "accounting", "reports", "settings", "access"] },
];

/* The sidebar's group labels, each shown above the page it names (the reference UI's
   Dashboard · Origination · Servicing · Administration). Labels only: no page moves. */
export const NAV_GROUPS = {
  overview: "Dashboard",
  customers: "Origination",
  loans: "Servicing",
  masterdata: "Administration",
  lendingpolicy: "Settings",
};
export const DESC = {
  profile: "Your details, your roles and your password.",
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
  limits:
    "Each approved facility's collateral at creation and today against its sanctioned amount; act where it falls short.",
  collections: "Record receipts, submit them for approval and track their status.",
  allocations: "Approve the allocation of approved receipts and review the allocation history.",
  prepayment: "Prepay a disbursement's principal dues from the excess of approved receipts.",
  prepaymentapproval: "Approve, push back or reject the prepayment requests the makers submitted.",
  sale: "Sale requests raised from Limit Monitoring's Authority to Sell: a checker approves, then TPI changes the account holder.",
  paymentmonitor: "The drawdowns' disbursement payments in SAP: to be posted and posted.",
  refund: "Refund a receipt's excess over its dues to the customer; a checker approves, then the customer is e-mailed.",
  closure: "Facilities past maturity with nothing outstanding on the Key Date; the maker starts each closure here.",
  invoicing: "A read-only report of invoices, by company code, due date and customer.",
  masterdata:
    "Approved securities and lending reference data.",
  accounting: "Review balanced accounting entries across the loan book.",
  reports:
    "Reports on the loan book: days past due, collateral, sanctions, drawdowns, receipts, collections and allocations.",
  lendingpolicy: "The loan-to-value, margin, limit and operating rules lending runs on.",
  integrations: "How far each external service (depository, prices, KYC, e-mail, payments) is connected.",
  sapconfig: "How LAS reaches SAP, and the product mapping to the core ledger.",
  access: "Who may sign in, the roles they hold and what each role allows.",
};
