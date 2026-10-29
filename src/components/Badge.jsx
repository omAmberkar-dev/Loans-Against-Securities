import React from "react";
import { AlertCircle, CheckCircle2, Clock, Info, MinusCircle } from "lucide-react";
import { statusText } from "../utils/lasStatus.js";
/*
 * A status pill. The colour lives in the pill's tint and its icon; the words stay black
 * (light) or white (dark), and the icon repeats the meaning for anyone who cannot tell
 * the colours apart:
 *   green  ✓  approved, active, paid…       amber  ◷  pending, in review, unpaid…
 *   red    !  rejected, shortfall, overdue   grey   –  draft, closed, released
 *   blue   i  anything else (informational)
 * Tested in this order, so "Approved" wins over anything else in the same text.
 */
const TONES = [
  ["green", /Verified|Active|Approved|approved|Paid|Pledged|Resolved|Completed|Clear|Ready|Regular|Posted|Fully covered/],
  ["red", /Rejected|Shortfall|shortfall|Duplicate|Overdue|Margin call/],
  ["grey", /^Draft|Closed|Inactive|Cancelled|Reversed|Released/],
  ["amber", /Pending|review|Notice|Draft|approval|Unpaid|assessment|Returned/],
];
const ICONS = {
  green: CheckCircle2,
  amber: Clock,
  red: AlertCircle,
  grey: MinusCircle,
  blue: Info,
};
export const toneOf = (text) =>
  TONES.find(([, pattern]) => pattern.test(String(text)))?.[0] || "blue";

export function StatusBadge({ children, tone }) {
  const t = tone || toneOf(children);
  const Icon = ICONS[t] || Info;
  return (
    <span className={"badge " + t}>
      <Icon size={12} strokeWidth={2.4} aria-hidden="true" />
      {statusText(children)}
    </span>
  );
}
/* The name every screen already uses. */
export const Badge = StatusBadge;
