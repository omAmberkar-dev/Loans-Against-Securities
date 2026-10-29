/* Small pieces the Customer Onboarding Approvals queue and its popup share. */
import React from "react";
import { Badge } from "../../components/Badge.jsx";

export const initials = (value) => {
  const parts = String(value).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts.length === 1 ? parts[0].slice(0, 2) : parts[0][0] + parts[1][0]).toUpperCase();
};
export const statusTone = (label) => {
  const v = String(label).toLowerCase();
  if (/(approved|verified|complete)/.test(v)) return "green";
  if (/(pending|review|draft|returned)/.test(v)) return "amber";
  if (/(reject|fail|revers)/.test(v)) return "red";
  return "blue";
};
/* The status pill every screen uses (components/Badge.jsx), in the queue's colours:
   one pill design across the application (human, 2026-10-29). */
const BADGE_TONE = { green: "green", amber: "amber", red: "red", blue: "blue" };
export function StatusBadge({ value }) {
  if (!value) return null;
  return <Badge tone={BADGE_TONE[statusTone(value)]}>{value}</Badge>;
}

/* One of a record's numbers in its pop-up's top bar (human, 2026-10-29): the label quiet, the
   number bold on its own chip, so it stands out from the text beside it. */
export function RecordId({ label, value }) {
  return (
    <span className="record-id">
      <span className="record-id-label">{label}</span>
      <b className="record-id-value">{value}</b>
    </span>
  );
}
