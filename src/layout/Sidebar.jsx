/*
 * The sidebar (the reference UI): the pages under the navbar, grouped Dashboard ·
 * Origination · Servicing · Administration. The current page has a soft blue fill, a
 * left indicator and a filled icon tile. Each item's description (DESC) is its tooltip,
 * which is all the icon rail shows on a tablet. Which pages a role sees, and the Loans
 * count, are as they were.
 */
import React from "react";
import { ShieldCheck } from "lucide-react";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { DESC, NAV, NAV_GROUPS } from "./navigation.js";

export function Sidebar() {
  const { checker, go, maker, page, pending, setSidebarOpen, sidebarOpen, user } = useWorkspace();
  /* The Loans count: requests waiting on this user. Only a checker (or admin) decides
     them, and never their own (maker and checker must differ), so a maker sees none. */
  const waiting = checker ? pending.filter((r) => r.createdBy !== user.username).length : 0;
  const pages = NAV.filter(([, , , role]) => (role === "checker" ? checker : role === "admin" ? checker && maker : true));
  return (
    <>
      {sidebarOpen && (
        <button className="sidebar-backdrop" aria-label="Close navigation" onClick={() => setSidebarOpen(false)} />
      )}
      <aside id="workspace-navigation" className={"sidebar" + (sidebarOpen ? " open" : "")}>
        <nav aria-label="Workspace">
          {pages.map(([id, label, Icon]) => (
            <React.Fragment key={id}>
              {NAV_GROUPS[id] && <span className="nav-group">{NAV_GROUPS[id]}</span>}
              <button
                data-tip={DESC[id]}
                className={page === id ? "active" : ""}
                aria-current={page === id ? "page" : undefined}
                onClick={() => go(id)}
              >
                <i className="nav-icon">
                  <Icon size={17} aria-hidden="true" />
                </i>
                <span>{label}</span>
                {id === "loans" && waiting > 0 && (
                  <b aria-label={`${waiting} request${waiting === 1 ? "" : "s"} waiting for your approval`}>{waiting}</b>
                )}
              </button>
            </React.Fragment>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="workspace-state">
            <ShieldCheck size={16} aria-hidden="true" />
            <span>
              <b>SAP live</b>
              <small>SAP S/4HANA · INR</small>
            </span>
          </div>
        </div>
      </aside>
    </>
  );
}
