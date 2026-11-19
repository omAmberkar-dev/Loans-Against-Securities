/*
 * The navbar's bell (human, 2026-10-27): what needs this user, across every stage, read from
 * the workspace as SAP holds it (each refresh reads it again), so nothing is stored. The items
 * themselves are notifications.js's.
 *
 * The badge counts what needs action. Each item opens its record (an application) or its
 * screen.
 */
import React, { useEffect, useRef, useState } from "react";
import { Bell, CheckCircle2, Clock, Undo2, XCircle } from "lucide-react";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { date } from "../utils/format.js";
import { RECENT_DAYS, notificationsOf } from "./notifications.js";

export { notificationsOf };
const ICONS = { pending: Clock, back: Undo2, rejected: XCircle, approved: CheckCircle2 };

export function NotificationBell() {
  const workspace = useWorkspace();
  const { go, setModal, setTab } = workspace;
  const [open, setOpen] = useState(false);
  const box = useRef(null);
  const items = notificationsOf(workspace);
  const actions = items.filter((i) => i.kind === "action"),
    updates = items.filter((i) => i.kind === "update");

  // Closed by a click elsewhere or Escape.
  useEffect(() => {
    if (!open) return;
    const away = (e) => !box.current?.contains(e.target) && setOpen(false);
    const esc = (e) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const follow = (item) => {
    setOpen(false);
    go(item.open.page);
    if (item.open.tab) setTab(item.open.tab);
    if (item.open.modal) setModal(item.open.modal);
  };
  const list = (title, rows, empty) => (
    <section>
      <h4>
        {title} <span>{rows.length}</span>
      </h4>
      {rows.length ? (
        <ul>
          {rows.map((i) => {
            const Icon = ICONS[i.tone];
            return (
              <li key={i.id}>
                <button type="button" onClick={() => follow(i)}>
                  <i className={"nb-icon " + i.tone}>
                    <Icon size={15} aria-hidden="true" />
                  </i>
                  <span>
                    <b>{i.title}</b>
                    {i.detail.filter(Boolean).length > 0 && <small>{i.detail.filter(Boolean).join(" · ")}</small>}
                  </span>
                  {i.on && <time>{date(i.on)}</time>}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="nb-empty">{empty}</p>
      )}
    </section>
  );

  return (
    <div className="nb" ref={box}>
      <button
        aria-label={actions.length ? `Notifications: ${actions.length} need your attention` : "Notifications"}
        aria-expanded={open}
        data-tip="Notifications"
        className="icon-button notify"
        onClick={() => setOpen(!open)}
      >
        <Bell size={17} />
        {actions.length > 0 && <b className="nb-count">{actions.length > 99 ? "99+" : actions.length}</b>}
      </button>
      {open && (
        <div className="nb-panel" role="dialog" aria-label="Notifications">
          <header>
            <h3>Notifications</h3>
          </header>
          <div className="nb-body">
            {list(workspace.checker && !workspace.maker ? "Waiting for your decision" : workspace.maker && !workspace.checker ? "Sent back to you" : "Needs your attention", actions, "Nothing needs you right now.")}
            {list(`Recent decisions · last ${RECENT_DAYS} days`, updates, "No approvals or rejections in the last week.")}
          </div>
        </div>
      )}
    </div>
  );
}
