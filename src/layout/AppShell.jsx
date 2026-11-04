/*
 * The signed-in frame around every page (the reference UI's layout): the navbar
 * (Navbar.jsx) across the top, the sidebar (Sidebar.jsx) under it, then the page
 * header, the modal slot and the save notification. The page itself
 * is `children`, laid on the grey canvas.
 *
 * Desktop shows the sidebar with its labels; a tablet folds it to an icon rail (each
 * item's description is its tooltip); a phone hides it behind the menu button.
 */
import React from "react";
import { localDate } from "../utils/format.js";
import { Clock } from "lucide-react";
import { Badge } from "../components/Badge.jsx";
import { Illustration } from "../components/Illustration.jsx";
import { Notification } from "../components/Notification.jsx";
import { PageHeader } from "../components/PageHeader.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { ModalHost } from "../modals/ModalHost.jsx";
import { VpnStatus } from "../components/VpnStatus.jsx";
import { Navbar } from "./Navbar.jsx";
import { DESC, NAV } from "./navigation.js";
import { Sidebar } from "./Sidebar.jsx";

/* The picture beside a page title, on the main workflow pages only. */
/* A picture beside every page's heading (human, 2026-10-29: illustrations in the heading
   sections), each from the shared set (components/Illustration.jsx). */
const PAGE_ART = {
  lifecycle: "processing",
  customers: "onboarding",
  collateralmaster: "collateral",
  proposals: "approval",
  pledging: "collateral",
  loans: "drawdown",
  limits: "analytics",
  collections: "wallet",
  allocations: "wallet",
  invoicing: "analytics",
  prepayment: "wallet",
  prepaymentapproval: "approval",
  masterdata: "search",
  accounting: "bank",
  reports: "analytics",
  settings: "processing",
};

export function AppShell({ children }) {
  const { checker, error, maker, notice, page, setError, setNotice, user } = useWorkspace();
  const current = NAV.find((n) => n[0] === page) || NAV[0];
  const overview = page === "overview";
  /* A checker's Customer onboarding is the approvals queue alone: one heading, "Customer
     Onboarding Approval", without the shared description. The maker (and admin) keep the
     page's own heading. */
  const approvalsHeading = page === "customers" && checker && !maker;
  // The rail opens on hover or keyboard focus; mobile keeps its menu button.
  return (
    <div className="app nav-collapsed">
      <Navbar />
      <div className="app-body">
        <Sidebar />
        <div className="main">
          <main className="content">
            <div className="surface-arches" aria-hidden="true" />
            <PageHeader
              icon={overview ? undefined : current[2]}
              breadcrumb={["Workspace", current[1]]}
              title={
                overview
                  ? "Your lending operations, at a glance."
                  : approvalsHeading
                    ? "Customer Onboarding Approval"
                    : current[1]
              }
              description={approvalsHeading ? undefined : DESC[page] || DESC.overview}
              illustration={
                overview ? (
                  <Illustration name="bank" size={110} />
                ) : PAGE_ART[page] ? (
                  <Illustration name={PAGE_ART[page]} size={88} />
                ) : undefined
              }
              actions={
                overview ? (
                  // No New application here (human, 2026-10-27): it is on Applications & sanctions.
                  <span className="date-chip">
                    <Clock size={14} aria-hidden="true" />
                    {localDate(new Date())}
                  </span>
                ) : (
                  <Badge>{user.role + " workspace"}</Badge>
                )
              }
            />
            {error && (
              <div className="error global-error" role="alert">
                <span>{error}</span>
                <button onClick={() => setError("")} aria-label="Dismiss error">
                  ×
                </button>
              </div>
            )}
            {children}
            <footer className="page-footer">
              <span>LAS Central · Fourth Signal</span>
              <span>Local demonstration · INR</span>
            </footer>
          </main>
        </div>
      </div>
      <ModalHost />
      <VpnStatus />
      {notice && <Notification onClose={() => setNotice("")}>{notice}</Notification>}
    </div>
  );
}
