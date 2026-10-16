/*
 * The signed-in frame around every page: sidebar navigation, top bar, the SAP-mode
 * banner, the page heading, the modal slot and the save toast. The page itself is
 * `children`.
 */
import React from "react";
import {
  AlertTriangle,
  ArrowUpRight,
  Bell,
  Building2,
  CheckCircle2,
  ChevronRight,
  Clock,
  LogOut,
  Menu,
  Moon,
  Plus,
  RefreshCw,
  Sun,
} from "lucide-react";
import logo from "../assets/fs-logo.png";
import { Badge } from "../components/Badge.jsx";
import { Button } from "../components/Button.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { ModalHost } from "../modals/ModalHost.jsx";
import { DESC, NAV } from "./navigation.js";

export function AppShell({ children }) {
  const {
    busy,
    data,
    error,
    go,
    checker,
    maker,
    newProposal,
    notice,
    page,
    pending,
    reload,
    setError,
    setSidebarOpen,
    setTab,
    setTheme,
    sidebarOpen,
    signOut,
    theme,
    user,
  } = useWorkspace();
  const current = NAV.find((n) => n[0] === page) || NAV[0];
  /* A checker's Customer onboarding is the approvals queue alone: one heading, "Customer
     Onboarding Approval", without the shared eyebrow and description. The maker (and admin)
     keep the page's own heading. */
  const approvalsHeading = page === "customers" && checker && !maker;
  /* The Loans badge: requests waiting on this user. Only a checker (or admin) decides
     them, and never their own (maker and checker must differ), so a maker sees none. */
  const waiting = checker ? pending.filter((r) => r.createdBy !== user.username).length : 0;
  return (
    <div className="app">
      {sidebarOpen && (
        <button
          className="sidebar-backdrop"
          aria-label="Close navigation"
          onClick={() => setSidebarOpen(false)}
        />
      )}
      <aside
        id="workspace-navigation"
        className={"sidebar" + (sidebarOpen ? " open" : "")}
      >
        <a className="brand" href="#overview">
          <img src={logo} alt="Fourth Signal" />
          <div>
            <strong>LAS Central</strong>
            <small>Lending & collateral operations</small>
          </div>
        </a>
        <span className="workspace-label">Workspace</span>
        <nav>
          {NAV.filter(([, , , role]) => (role === "checker" ? checker : role === "admin" ? checker && maker : true)).map(([id, label, Icon]) => (
            <button
              key={id}
              data-tip={DESC[id]}
              className={page === id ? "active" : ""}
              onClick={() => go(id)}
            >
              <Icon size={16} />
              <span>{label}</span>
              {id === "loans" && waiting > 0 && (
                <b aria-label={`${waiting} request${waiting === 1 ? "" : "s"} waiting for your approval`}>{waiting}</b>
              )}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="workspace-state">
            <span>
              <i />
              SAP S/4HANA
            </span>
            <Badge>Live</Badge>
          </div>
          <p>
            From customer onboarding
            <br />
            to secured lending.
          </p>
          <div className="profile">
            <span className="avatar">{user.username[0].toUpperCase()}</span>
            <div>
              <b>{user.username[0].toUpperCase() + user.username.slice(1)}</b>
              <small>Operations {user.role}</small>
            </div>
            <button
              className="icon-button"
              aria-label="Sign out"
              data-tip="Sign out"
              onClick={signOut}
            >
              <LogOut size={17} />
            </button>
          </div>
        </div>
      </aside>
      <div className="main">
        <header className="topbar">
          <button
            className="icon-button mobile-menu"
            aria-label="Toggle navigation" data-tip="Show or hide the menu"
            aria-controls="workspace-navigation"
            aria-expanded={sidebarOpen}
            onClick={() => setSidebarOpen(!sidebarOpen)}
          >
            <Menu size={20} />
          </button>
          <div className="breadcrumb">
            Workspace
            <ChevronRight size={14} />
            <b>{current[1]}</b>
          </div>
          <div className="topbar-tools">
            <span>
              <Building2 size={15} />
              {data.settings.company}
            </span>
            <i />
            <button
              aria-label="Refresh workspace"
              data-tip="Reload the latest workspace data"
              className="icon-button"
              onClick={reload}
            >
              <RefreshCw size={16} className={busy ? "spin" : ""} />
            </button>
            {/* DSA's day/night switch: the icon shows what you GET by pressing it,
                and the word says the same thing, since an icon on its own leaves the
                current state ambiguous. aria-pressed reports whether dark is active. */}
            <button
              className="button secondary small theme-toggle"
              aria-pressed={theme === "dark"}
              data-tip={
                theme === "light"
                  ? "Switch to night mode"
                  : "Switch to day mode"
              }
              onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            >
              {theme === "light" ? <Moon size={15} /> : <Sun size={15} />}
              {theme === "light" ? "Night" : "Day"}
            </button>
            <button
              aria-label="Open notifications" data-tip="Notifications"
              className="icon-button"
              onClick={() => {
                go("reports");
                setTab("notifications");
              }}
            >
              <Bell size={17} />
            </button>
            <span className="avatar">{user.username[0].toUpperCase()}</span>
          </div>
        </header>
        {/* What this workspace does to the world outside it: LAS always works against
            SAP (no simulation, human 2026-10-13), and an approval creates real records
            there, so the banner says so rather than reassuring the reader. */}
        <div className="simulation live">
          <AlertTriangle size={14} />
          <span>
            <b>SAP live</b> · Approvals create real records in S/4HANA; a business
            partner can be blocked but never deleted. Depositories, market feeds and
            payments are not connected.
          </span>
          <button onClick={() => go("settings")} data-tip="See which external services are connected">
            View setup <ArrowUpRight size={13} />
          </button>
        </div>
        <main className="content">
          <header className="page-heading">
            <div>
              {!approvalsHeading && (
                <span className="eyebrow">
                  {page === "overview"
                    ? "Operations overview"
                    : "Lending & collateral management"}
                </span>
              )}
              <h1>
                {page === "overview"
                  ? "Your lending operations, at a glance."
                  : approvalsHeading
                    ? "Customer Onboarding Approval"
                    : current[1]}
              </h1>
              {!approvalsHeading && <p>{DESC[page] || DESC.overview}</p>}
            </div>
            <div className="heading-actions">
              {page === "overview" ? (
                <>
                  <span className="date-chip">
                    <Clock size={14} />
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
              )}
            </div>
          </header>
          {error && (
            <div className="error global-error" role="alert">
              {error}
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
      <ModalHost />
      {notice && (
        <div className="toast" role="status">
          <CheckCircle2 size={18} />
          {notice}
        </div>
      )}
    </div>
  );
}
