import React from "react";
import { Illustration } from "./Illustration.jsx";
/*
 * What a card shows when it has nothing to list: a small illustration, a title, one
 * line on what to do next, and optionally the action that does it.
 * `illustration`: a name from Illustration.jsx (empty, search, customers, collateral…).
 * `compact`: a smaller illustration, for an empty table inside a dialog.
 */
export function EmptyState({
  illustration = "empty",
  title,
  children,
  action,
  compact = false,
  className = "",
}) {
  return (
    <div className={["empty", "empty-state", compact && "compact", className].filter(Boolean).join(" ")}>
      <Illustration name={illustration} size={compact ? 112 : 150} />
      {title && <strong className="empty-title">{title}</strong>}
      {children && <small>{children}</small>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}
