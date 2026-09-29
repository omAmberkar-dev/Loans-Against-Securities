import React from "react";

/* Label/value pairs as a definition grid; an empty value shows as a dash. */
export const details = (entries) => (
  <dl className="details-grid">
    {entries.map(([a, b]) => (
      <div key={a}>
        <dt>{a}</dt>
        <dd>{b || "—"}</dd>
      </div>
    ))}
  </dl>
);
