/*
 * The navbar: the white bar across the top of every signed-in page (the reference UI).
 * Brand, the lending entity, refresh, day/night, notifications and the signed-in user
 * with sign-out. The controls are the ones the top bar and sidebar always had; only
 * where they sit and how they look changed.
 */
import React, { useState } from "react";
import { Bell, Building2, LogOut, Menu, Moon, PanelLeftClose, PanelLeftOpen, RefreshCw, Sun } from "lucide-react";
import logo from "../assets/fs-logo.png";
import { useWorkspace } from "../context/WorkspaceContext.jsx";

/* `collapsed` / `onToggleSidebar`: the desktop sidebar folded to its icon rail (AppShell.jsx). */
export function Navbar({ collapsed = false, onToggleSidebar }) {
  const { busy, data, go, reload, setSidebarOpen, setTab, setTheme, sidebarOpen, signOut, theme, user } =
    useWorkspace();
  const name = user.username[0].toUpperCase() + user.username.slice(1);
  /* The refresh icon turns while this button's own reload runs (as it did before the
     restyle), not for every save elsewhere, which shows its own loader. */
  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    Promise.resolve(reload()).finally(() => setRefreshing(false));
  };
  return (
    <header className="topbar">
      <button
        className="icon-button mobile-menu"
        aria-label="Toggle navigation"
        data-tip="Show or hide the menu"
        aria-controls="workspace-navigation"
        aria-expanded={sidebarOpen}
        onClick={() => setSidebarOpen(!sidebarOpen)}
      >
        <Menu size={20} />
      </button>
      <button
        className="icon-button sidebar-toggle"
        aria-label={collapsed ? "Pin the sidebar open" : "Collapse the sidebar"}
        aria-controls="workspace-navigation"
        aria-expanded={!collapsed}
        data-tip={collapsed ? "Keep the menu open" : "Fold the menu to icons; it opens when you point at it"}
        onClick={onToggleSidebar}
      >
        {collapsed ? <PanelLeftOpen size={19} /> : <PanelLeftClose size={19} />}
      </button>
      <a className="brand" href="#overview">
        <span className="brand-mark">
          <img src={logo} alt="Fourth Signal" />
        </span>
        <div>
          <strong>LAS Central</strong>
          <small>Loan against securities</small>
        </div>
      </a>
      <div className="topbar-tools">
        <span className="topbar-company" data-tip="Lending entity">
          <Building2 size={15} aria-hidden="true" />
          {data.settings.company}
        </span>
        <i className="topbar-divider" />
        <button
          aria-label="Refresh workspace"
          data-tip="Reload the latest workspace data"
          className="icon-button"
          aria-busy={refreshing || busy || undefined}
          onClick={refresh}
        >
          <RefreshCw size={17} className={refreshing ? "spin" : ""} />
        </button>
        {/* The icon shows what you GET by pressing it; its name says the same, and
            aria-pressed reports whether night is on. */}
        <button
          className="icon-button theme-toggle"
          aria-pressed={theme === "dark"}
          aria-label={theme === "light" ? "Night" : "Day"}
          data-tip={theme === "light" ? "Switch to night mode" : "Switch to day mode"}
          onClick={() => setTheme(theme === "light" ? "dark" : "light")}
        >
          {theme === "light" ? <Moon size={17} /> : <Sun size={17} />}
        </button>
        <button
          aria-label="Open notifications"
          data-tip="Notifications"
          className="icon-button notify"
          onClick={() => {
            go("reports");
            setTab("notifications");
          }}
        >
          <Bell size={17} />
        </button>
        <div className="topbar-user">
          <span className="avatar" aria-hidden="true">
            {user.username[0].toUpperCase()}
          </span>
          <div>
            <b>{name}</b>
            <small>Operations {user.role}</small>
          </div>
          <button className="icon-button" aria-label="Sign out" data-tip="Sign out" onClick={signOut}>
            <LogOut size={17} />
          </button>
        </div>
      </div>
    </header>
  );
}
