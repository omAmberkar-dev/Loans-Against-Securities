import React from "react";
import { AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import { alphaOut } from "../utils/sapNumber.js";
/*
 * A transient message in the corner (the "saved" toast). The tone colours its left
 * edge and icon — green success, yellow warning, blue information — never its words.
 * An SAP number in the message ("Successfully created — Drawdown No. 10000112") is set apart so it can
 * be read and copied; it is shown as SAP's own screens show it, without ALPHA zeros.
 * `onClose`: a close button, for a message the user is done with.
 */
const ICONS = { success: CheckCircle2, warning: AlertTriangle, info: Info };
/* "… Customer No. 0700000693" / "SAP Drawdown No.: 0000001234": the number after "No." */
const SAP_NUMBER = /((?:[A-Z][A-Za-z]* )+(?:No\.:?|Id) )([A-Za-z0-9/-]+)/;
function withNumber(text) {
  if (typeof text !== "string") return text;
  const m = text.match(SAP_NUMBER);
  if (!m) return text;
  return (
    <>
      {text.slice(0, m.index)}
      {m[1]}
      <b className="toast-number">{alphaOut(m[2])}</b>
      {text.slice(m.index + m[0].length)}
    </>
  );
}
export function Notification({ children, tone = "success", onClose }) {
  const Icon = ICONS[tone] || Info;
  return (
    <div className={"toast " + tone} role="status">
      <i className="toast-icon">
        <Icon size={16} aria-hidden="true" />
      </i>
      <span>{withNumber(children)}</span>
      {onClose && (
        <button type="button" className="toast-close" aria-label="Dismiss" onClick={onClose}>
          <X size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
