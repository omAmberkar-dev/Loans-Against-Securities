/*
 * The sidebar (the reference UI): the pages under the navbar, grouped Dashboard ·
 * Origination · Servicing · Administration. The current page has a soft blue fill, a
 * left indicator and a filled icon tile. Each item's description (DESC) is its tooltip,
 * which is all the icon rail shows on a tablet. Which pages a role sees is as it was. No item
 * carries a count badge (human, 2026-11-19: removed again; the navbar's bell says what waits).
 */
import React from "react";
import { CreatorBrand } from "../components/CreatorBrand.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { DESC, NAV, NAV_GROUPS } from "./navigation.js";

export function Sidebar() {
  const { can, checker, go, maker, page, setSidebarOpen, sidebarOpen } = useWorkspace();
  const pages = NAV.filter(([, , , need]) =>
    need === "checker" ? checker : need === "admin" ? checker && maker : need ? need.split("|").some(can) : true,
  );
  return (
    <>
      {sidebarOpen && (
        <button className="sidebar-backdrop" aria-label="Close navigation" onClick={() => setSidebarOpen(false)} />
      )}
      <aside id="workspace-navigation" className={"sidebar" + (sidebarOpen ? " open" : "")}>
        <nav aria-label="Workspace">
          {pages.map(([id, label, Icon]) => (
            <React.Fragment key={id}>
              {NAV_GROUPS[id] && (
                <span className="nav-group">
                  <span>{NAV_GROUPS[id]}</span>
                </span>
              )}
              <button
                data-tip={DESC[id]}
                className={page === id ? "active" : ""}
                aria-current={page === id ? "page" : undefined}
                onClick={() => go(id)}
              >
                <i className="nav-icon">
                  <Icon size={16} aria-hidden="true" />
                </i>
                <span>{label}</span>
              </button>
            </React.Fragment>
          ))}
        </nav>
        <CreatorBrand />
      </aside>
    </>
  );
}
