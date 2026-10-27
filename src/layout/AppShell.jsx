/*
 * The signed-in frame around every page (the reference UI's layout): the navbar
 * (Navbar.jsx) across the top, the sidebar (Sidebar.jsx) under it, then the page
 * header, the modal slot and the save notification. The page itself
 * is `children`, laid on the grey canvas.
 *
 * Desktop shows the sidebar with its labels; a tablet folds it to an icon rail (each
 * item's description is its tooltip); a phone hides it behind the menu button.
 */
import React, { useEffect, useState } from "react";
import { Clock, Plus } from "lucide-react";
import { Badge } from "../components/Badge.jsx";
import { Button } from "../components/Button.jsx";
import { Illustration } from "../components/Illustration.jsx";
import { Notification } from "../components/Notification.jsx";
import { PageHeader } from "../components/PageHeader.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { ModalHost } from "../modals/ModalHost.jsx";
import { Navbar } from "./Navbar.jsx";
import { DESC, NAV } from "./navigation.js";
import { Sidebar } from "./Sidebar.jsx";

/* The picture beside a page title, on the main workflow pages only. */
const PAGE_ART = {
  customers: "customers",
  proposals: "approval",
  collateral: "collateral",
  loans: "wallet",
  reports: "analytics",
};

export function AppShell({ children }) {
  const { checker, error, maker, newProposal, notice, page, setError, user } = useWorkspace();
  const current = NAV.find((n) => n[0] === page) || NAV[0];
  const overview = page === "overview";
  /* A checker's Customer onboarding is the approvals queue alone: one heading, "Customer
     Onboarding Approval", without the shared description. The maker (and admin) keep the
     page's own heading. */
  const approvalsHeading = page === "customers" && checker && !maker;
  /* The sidebar folded to its icon rail, for more room on the page (human, 2026-10-26), and
     opening by itself while pointed at (app.css): the default (human, 2026-10-27). Pinned
     open with the navbar's fold button; the choice is remembered in this browser. Each icon
     keeps its page's description as its tooltip. */
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem("las-sidebar") !== "open";
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem("las-sidebar", collapsed ? "collapsed" : "open");
    } catch {
      // Storage refused (a private window): the choice lasts for this visit only.
    }
  }, [collapsed]);
  return (
    <div className={"app" + (collapsed ? " nav-collapsed" : "")}>
      <Navbar collapsed={collapsed} onToggleSidebar={() => setCollapsed(!collapsed)} />
      <div className="app-body">
        <Sidebar />
        <div className="main">
          <main className="content">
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
                  <Illustration name="bank" size={170} />
                ) : PAGE_ART[page] ? (
                  <Illustration name={PAGE_ART[page]} size={118} />
                ) : undefined
              }
              actions={
                overview ? (
                  <>
                    <span className="date-chip">
                      <Clock size={14} aria-hidden="true" />
                      {new Date().toLocaleDateString("en-IN", {
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                      })}
                    </span>
                    {maker && (
                      <Button onClick={newProposal}>
                        <Plus size={16} />
                        New application
                      </Button>
                    )}
                  </>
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
      {notice && <Notification>{notice}</Notification>}
    </div>
  );
}
