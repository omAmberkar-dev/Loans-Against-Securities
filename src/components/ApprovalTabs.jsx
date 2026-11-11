import React, { useState } from "react";

/*
 * The two sub-tabs of an approval pop-up (human, 2026-11-05: "drawdown details in 1st subtab and
 * fees and charges in 2nd subtab ... implement this in entire application for approval screen"):
 * the record's details first, its Fees & Charges second (no count badge on it: human, 2026-11-09,
 * "fees and charges tab always have a popup of 1 in notification remove it"). On Fees &
 * Charges the whole pop-up shrinks to the fee table (styles/components.css .approval-fees), and
 * grows back on the details. The remarks for Reject / Pushback are never here: those buttons
 * open components/RemarksDialog.jsx.
 *
 *   label     the first tab's title ("Application Details")
 *   details   what the first tab shows
 *   fees      what the second tab shows (the fee table, or a line saying there is none)
 *   extra     optional { title, content }: one more tab after Fees & Charges (the drawdown's
 *             Repayment Schedule, human 2026-11-06); none by default
 */
export function ApprovalTabs({ label, details, fees, extra }) {
  const [tab, setTab] = useState("details");
  const tabs = [
    ["details", label],
    ["fees", "Fees & Charges"],
    ...(extra ? [["extra", extra.title]] : []),
  ];
  return (
    <div className="approval-tabs">
      <div className="tabs sub approval-tab-bar" role="tablist" aria-label={`${label} sections`}>
        {tabs.map(([id, title]) => (
          <button
            type="button"
            key={id}
            role="tab"
            aria-selected={tab === id}
            className={tab === id ? "active" : ""}
            onClick={() => setTab(id)}
          >
            {title}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={label} hidden={tab !== "details"} className="approval-panel">
        {details}
      </div>
      {extra && (
        <div role="tabpanel" aria-label={extra.title} hidden={tab !== "extra"} className="approval-panel">
          {extra.content}
        </div>
      )}
      <div role="tabpanel" aria-label="Fees & Charges" hidden={tab !== "fees"} className="approval-panel approval-fees">
        {fees}
      </div>
    </div>
  );
}
