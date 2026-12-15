/*
 * Settings › Integrations: how far each external service is connected (split out of the old
 * "Settings & integrations" page, human, 2026-12-10). Shown only with the settings:maintain grant.
 */
import React from "react";
import { Badge } from "../components/Badge.jsx";
import { Panel } from "../components/Panel.jsx";

/* The external services: what each covers and how far it is connected. */
export const SERVICES = [
  ["SAP S/4HANA", "Business partners, loan contracts & accounting", "Live"],
  ["NSDL / CDSL", "Pledge confirmation, invocation & release", "Not connected"],
  ["FS DataBridge", "NSE prices and AMFI NAV valuations", "Manual sample prices"],
  ["Posidex / CCC", "Customer deduplication & common customer code", "Local dedupe only"],
  ["KYC verification", "PAN, GST, TAN and LEI validation", "Document review"],
  ["DocuSign & DMS", "Signed agreements & document management", "Local references"],
  ["Email gateway", "Margin calls, expiry and broker instructions", "Drafts only"],
  ["Payments & brokers", "Disbursement, refunds and sale realization", "Not connected"],
];

export function IntegrationsPage() {
  return (
    <div className="settings-page">
      <div className="settings-bento">
        <Panel
          className="bento-full"
          title="Integration readiness"
          subtitle="Connected banking, depository and core-ledger services"
        >
          {/* One chip per service: its name and status, what it covers under them. */}
          <ul className="bento-services">
            {SERVICES.map(([service, covers, status]) => (
              <li key={service}>
                <b>{service}</b>
                <Badge>{status}</Badge>
                <small>{covers}</small>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </div>
  );
}
