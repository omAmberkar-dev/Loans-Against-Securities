/*
 * The portal review screens' shared pieces, kept here because the customer change request screens
 * import them from this path (pages/customers/PortalChangeRequests.jsx, PortalChangeRequestDialog.jsx).
 * The portal loan application dialog that was here is retired (human, 2026-11-16): a customer's loan
 * application is now SAP's T001 row in the maker's queue (modals/details/portalOrigin.jsx).
 */
import React from "react";
import { section } from "../../modals/details/detailsGrid.jsx";
import { localDate } from "../../utils/format.js";
import "../../styles/portalReview.css";

export const stamp = (v, time = true) => {
  const d = new Date(String(v || "").replace(" ", "T"));
  return v && !Number.isNaN(d.getTime()) ? localDate(d, time) : v || "";
};
/* The portal's history of a record: [{ action, actor, before_value, after_value, created_at }], oldest first. */
export function PortalHistory({ history }) {
  return section(
    "History",
    !history?.length ? (
      <p className="muted">No history yet.</p>
    ) : (
      <div className="prv-table-wrap">
        <table className="prv-table" aria-label="History">
          <thead>
            <tr>
              <th>When</th>
              <th>Action</th>
              <th>By</th>
              <th>From</th>
              <th>To</th>
            </tr>
          </thead>
          <tbody>
            {history.map((h, i) => (
              <tr key={`${h.created_at}-${i}`}>
                <td>{stamp(h.created_at)}</td>
                <td>{h.action}</td>
                <td>{h.actor}</td>
                <td>{historyValue(h.before_value)}</td>
                <td>{historyValue(h.after_value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    ),
  );
}
const historyValue = (v) => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
