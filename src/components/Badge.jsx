import React from "react";
export function Badge({ children }) {
  const t = String(children);
  const tone =
    /Verified|Active|Approved|Paid|Pledged|Resolved|Completed|Clear|Ready|Regular|Posted/.test(
      t,
    )
      ? "green"
      : /Rejected|Shortfall|Duplicate|Overdue|Margin call/.test(t)
        ? "red"
        : /Pending|review|Notice|Draft|approval|Unpaid|assessment|Returned/.test(t)
          ? "amber"
          : "blue";
  return (
    <span className={"badge " + tone}>
      <i />
      {children}
    </span>
  );
}
