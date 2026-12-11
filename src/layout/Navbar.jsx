/*
 * The navbar: the white bar across the top of every signed-in page (the reference UI).
 * Brand, the lending entity, refresh, day/night, notifications and the signed-in user.
 * The user is an avatar: clicking it opens a small menu with who is signed in (name and
 * role) and Logout (human, 2026-11-17).
 */
import React, { useEffect, useRef, useState } from "react";
import { Building2, LogOut, Menu, Moon, RefreshCw, Sun, UserCircle } from "lucide-react";
import { SapBridgeChip } from "../sap/SapBridgeChip.jsx";
import logo from "../assets/fs-logo.png";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { switchTheme } from "../utils/themeTransition.js";
import { NotificationBell } from "./NotificationBell.jsx";

/* The avatar and its menu: the signed-in user's name and role first, then Logout. Closed by a click
   elsewhere, Escape, or choosing Logout; Escape returns the focus to the avatar. */
function UserMenu({ name, role, initial, signOut, openProfile }) {
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const trigger = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => !box.current?.contains(e.target) && setOpen(false);
    const esc = (e) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div className="topbar-user" ref={box}>
      <button
        ref={trigger}
        type="button"
        className="avatar user-trigger"
        aria-label={`Account menu for ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {initial}
      </button>
      {open && (
        <div className="user-menu" role="menu" aria-label="Account">
          <div className="user-menu-who" role="presentation">
            <span className="avatar" aria-hidden="true">
              {initial}
            </span>
            <div>
              <b>{name}</b>
              <small>{role}</small>
            </div>
          </div>
          <button
            type="button"
            role="menuitem"
            className="user-menu-item"
            autoFocus
            onClick={() => {
              setOpen(false);
              openProfile();
            }}
          >
            <UserCircle size={17} aria-hidden="true" />
            Profile
          </button>
          <button
            type="button"
            role="menuitem"
            className="user-menu-item"
            onClick={() => {
              setOpen(false);
              signOut();
            }}
          >
            <LogOut size={17} aria-hidden="true" />
            Logout
          </button>
        </div>
      )}
    </div>
  );
}

export function Navbar() {
  const { busy, data, go, reload, setSidebarOpen, setTheme, sidebarOpen, signOut, theme, user } =
    useWorkspace();
  /* The full name and designation from the SAP users table; a user without them (the demo roles) shows
     the user id and the role, as before. */
  const name = user.name || user.username[0].toUpperCase() + user.username.slice(1);
  const designation = user.designation || (user.roles || [user.role]).join(", ");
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
      <a className="brand" href="#overview">
        <span className="brand-mark">
          <img src={logo} alt="Fourth Signal" />
        </span>
        <div>
          <strong>LAS Central</strong>
          <small><b>L</b>oan <b>A</b>gainst <b>S</b>ecurities</small>
        </div>
      </a>
      <div className="topbar-tools">
        <span className="topbar-company" data-tip="Lending entity">
          <Building2 size={15} aria-hidden="true" />
          {data.settings.company}
        </span>
        <SapBridgeChip />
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
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            switchTheme(theme === "light" ? "dark" : "light", setTheme, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
          }}
        >
          {theme === "light" ? <Moon size={17} /> : <Sun size={17} />}
        </button>
        <NotificationBell />
        <UserMenu name={name} role={designation} initial={name[0].toUpperCase()} signOut={signOut} openProfile={() => go("profile")} />
      </div>
    </header>
  );
}
