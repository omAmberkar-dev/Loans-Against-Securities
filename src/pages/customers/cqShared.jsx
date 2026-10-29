/* Small pieces the Customer Onboarding Approvals queue and its popup share. */
import React from "react";
import { statusText } from "../../utils/lasStatus.js";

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
export function StatusBadge({ value, bordered }) {
  if (!value) return null;
  return (
    <span className={`cq-badge ${statusTone(value)}${bordered ? " bordered" : ""}`}>
      <i />
      {statusText(value)}
    </span>
  );
}
