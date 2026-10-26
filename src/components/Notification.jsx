import React from "react";
import { AlertTriangle, CheckCircle2, Info } from "lucide-react";
/*
 * A transient message in the corner (the "saved" toast). The tone colours its left
 * edge and icon — green success, yellow warning, blue information — never its words.
 */
const ICONS = { success: CheckCircle2, warning: AlertTriangle, info: Info };
export function Notification({ children, tone = "success" }) {
  const Icon = ICONS[tone] || Info;
  return (
    <div className={"toast " + tone} role="status">
      <i className="toast-icon">
        <Icon size={18} aria-hidden="true" />
      </i>
      <span>{children}</span>
    </div>
  );
}
