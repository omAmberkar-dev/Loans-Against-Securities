import React from "react";
import { CircleCheck, CircleDashed, CircleMinus, CircleX, Clock3, Info, SearchCheck, Send, TriangleAlert } from "lucide-react";
import { statusText } from "../utils/lasStatus.js";
/*
 * A status pill (human, 2026-11-19, after the business's reference: a rounded pill, a soft tint, the words
 * and the icon in the status's own colour, an icon that says what kind of status it is):
 *
 *   kind        icon            tone     e.g.
 *   partial     dashed circle   amber    Partially Paid, Partly Paid, Partially Allocated
 *   expiring    clock           amber    Expiring soon
 *   success     ✓ in a circle   green    Approved, Active, Paid, Completed, Settled, Verified
 *   failed      ✕ in a circle   red      Rejected, Failed, Overdue, Shortfall, Duplicate
 *   expired     clock           grey     Expired, Expiring, Lapsed
 *   review      magnifier       amber    In review, Approving, Under assessment, Sale Raised
 *   progress    dashed circle   blue     In progress, Initiated, Transferred, Sold, Processing
 *   submitted   paper plane     purple   Submitted, Sent, Raised, Recorded, Uploaded
 *   pending     ⚠ triangle      amber    Pending, Awaiting, Unpaid, Returned, To sign, Not uploaded
 *   neutral     –  in a circle  grey     Draft, Closed, Cancelled, Reversed, Released, Not invoiced
 *   info        i               blue     anything else
 *
 * Tested in this order, so "Approved" wins over anything else in the same text. A `tone` given by the
 * screen sets the colour; the icon still follows the words, else the tone. `variant="outline"`: the
 * outlined pill of the reference (a white face, a coloured border).
 */
const KINDS = [
  // Part of the way (before success, so "Partially Paid" is not read as "Paid").
  ["partial", "amber", CircleDashed, /Partial|Partly/],
  // About to lapse (before expired): amber, the clock.
  ["expiring", "amber", Clock3, /Expiring/i],
  ["success", "green", CircleCheck, /Verified|Active|Approved|approved|Paid|Pledged|Resolved|Completed|Clear|Ready|Regular|Posted|Fully covered|Settled|Allocated|Success|Done|Accepted|Signed/],
  ["failed", "red", CircleX, /Rejected|Failed|Shortfall|shortfall|Duplicate|Overdue|Margin call|Error|Exhausted/],
  ["expired", "grey", Clock3, /Expir|Lapsed|Timed out/i],
  ["neutral", "grey", CircleMinus, /^Draft|Closed|Inactive|Cancelled|Reversed|Released|Not Invoiced|Unchanged|Withdrawn|No Action/],
  ["review", "amber", SearchCheck, /[Rr]eview|Approving|assessment|Sale Raised|Checking/],
  ["progress", "blue", CircleDashed, /[Pp]rogress|Initiated|Transferred|Processing|Running|Sold|Invoiced|Queued|In flight/],
  ["submitted", "purple", Send, /Submitted|Sent|Raised|Recorded|Uploaded|Offered/],
  ["pending", "amber", TriangleAlert, /Pending|Awaiting|Waiting|Notice|Draft|approval|Unpaid|Returned|Pushed back|To sign|Not uploaded|Action Required|Due/],
];
const BY_TONE = { green: CircleCheck, red: CircleX, amber: TriangleAlert, grey: CircleMinus, blue: Info, purple: Send };

const kindOf = (text) => KINDS.find(([, , , pattern]) => pattern.test(String(text ?? "")));
/* The colour a status's words carry: green, red, grey, amber, blue or purple. */
export const toneOf = (text) => kindOf(text)?.[1] || "blue";

export function StatusBadge({ children, tone, variant = "soft", icon }) {
  const kind = kindOf(children);
  const t = tone || kind?.[1] || "blue";
  // The words' own icon when their colour is the one shown; else the tone's.
  const Icon = icon || (kind && kind[1] === t ? kind[2] : BY_TONE[t] || Info);
  return (
    <span className={`badge ${t}${variant === "outline" ? " outline" : ""}`}>
      <Icon size={13} strokeWidth={2.2} aria-hidden="true" />
      {statusText(children)}
    </span>
  );
}
/* The name every screen already uses. */
export const Badge = StatusBadge;
