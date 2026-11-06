import React, { useState } from "react";

/*
 * The two sub-tabs of an approval pop-up (human, 2026-11-05: "drawdown details in 1st subtab and
 * fees and charges in 2nd subtab ... implement this in entire application for approval screen"):
 * the record's details first, its Fees & Charges second, the fee count on that tab. On Fees &
 * Charges the whole pop-up shrinks to the fee table (styles/components.css .approval-fees), and
 * grows back on the details. The remarks for Reject / Pushback are never here: those buttons
 * open components/RemarksDialog.jsx.
 *
 *   label     the first tab's title ("Application Details")
 *   details   what the first tab shows
 *   fees      what the second tab shows (the fee table, or a line saying there is none)
 *   feeCount  the number shown on the second tab (none when 0)
 */
export function ApprovalTabs({ label, details, fees, feeCount = 0 }) {
  const [tab, setTab] = useState("details");
  const tabs = [
    ["details", label],
    ["fees", "Fees & Charges"],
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
            {id === "fees" && feeCount > 0 && <span className="tab-count">{feeCount}</span>}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={label} hidden={tab !== "details"} className="approval-panel">
        {details}
      </div>
      <div role="tabpanel" aria-label="Fees & Charges" hidden={tab !== "fees"} className="approval-panel approval-fees">
        {fees}
      </div>
    </div>
  );
}
