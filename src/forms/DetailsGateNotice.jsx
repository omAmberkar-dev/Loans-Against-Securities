import React from "react";
import { AlertTriangle } from "lucide-react";
import "./detailsGate.css";

/*
 * The banner a held form or drawdown shows while the customer's Demat or Bank details are missing (forms/detailsGate.js):
 * what is missing, named one per line, and whether the customer's portal has been asked for it. Renders nothing otherwise.
 */
export function DetailsGateNotice({ details }) {
  if (!details?.message) return null;
  return (
    <div className="details-gate" role="alert">
      <AlertTriangle size={18} aria-hidden="true" />
      <div>
        <strong>Save is held: the customer's details are missing</strong>
        <p>{details.message}</p>
        <ul>
          {details.missing.map((m) => (
            <li key={m.key}>{m.label}</li>
          ))}
        </ul>
        {details.asked && <p className="details-gate-asked">The customer's portal has been asked for them.</p>}
      </div>
    </div>
  );
}
