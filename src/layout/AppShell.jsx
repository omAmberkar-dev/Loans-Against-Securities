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
import { Illustration } from "../components/Illustration.jsx";
import { Notification } from "../components/Notification.jsx";
import { PageHeader } from "../components/PageHeader.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { ModalHost } from "../modals/ModalHost.jsx";
import { VpnStatus } from "../components/VpnStatus.jsx";
import { Navbar } from "./Navbar.jsx";
import { NAV } from "./navigation.js";
import { useSidebarPrefs } from "./sidebarPrefs.js";
import { Sidebar } from "./Sidebar.jsx";

/* A small picture at the right of each page's heading (human, 2026-11-11: "add some simple
   illustrations"), from the shared set (components/Illustration.jsx). */
const PAGE_ART = {
  overview: "bank",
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
  paymentmonitor: "wallet",
  refund: "wallet",
  sale: "approval",
  masterdata: "search",
  accounting: "bank",
  reports: "analytics",
  settings: "processing",
  access: "processing",
};

/* A page's own header (for a report open on the Reports & audit page): set by the page, cleared when it leaves. */
const PageHeaderContext = React.createContext(null);
export function usePageHeaderOverride() {
  return React.useContext(PageHeaderContext) || (() => {});
}

export function AppShell({ children }) {
  const { checker, error, maker, notice, page, setError, setNotice } = useWorkspace();
  const [headerOverride, setHeaderOverride] = React.useState(null);
  const current = NAV.find((n) => n[0] === page) || NAV[0];
  const overview = page === "overview";
  /* A checker's Customer onboarding is the approvals queue alone: one heading, "Customer
     Onboarding Approval", without the shared description. The maker (and admin) keep the
     page's own heading. */
  const approvalsHeading = page === "customers" && checker && !maker;
  const [prefs, setPrefs] = useSidebarPrefs();
  // The rail opens on hover or keyboard focus; mobile keeps its menu button.
  return (
    <PageHeaderContext.Provider value={setHeaderOverride}>
    <div className={"app" + (prefs.rail === "auto" || prefs.folded ? " nav-collapsed" : "") + (prefs.rail === "manual" && prefs.folded ? " nav-rail-locked" : "")}>
      <Navbar />
      <div className="app-body">
        <Sidebar prefs={prefs} setPrefs={setPrefs} />
        <div className="main">
          <main className="content">
            <div className="surface-arches" aria-hidden="true" />
            <PageHeader
              icon={current[2]}
              breadcrumb={headerOverride?.breadcrumb || ["Workspace", current[1]]}
              titleAction={headerOverride?.onTitle}
              title={
                headerOverride
                  ? current[1]
                  : overview
                  ? "Your lending operations, at a glance."
                  : approvalsHeading
                    ? "Customer Onboarding Approval"
                    : current[1]
              }
              /* The compact heading (human, 2026-11-11): icon, breadcrumb and title on one band
                 with a small picture, and no description line, so the page's data starts higher. */
              illustration={PAGE_ART[page] && <Illustration name={PAGE_ART[page]} size={72} />}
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
    </PageHeaderContext.Provider>
  );
}
