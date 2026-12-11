/*
 * Settings › SAP configuration: how LAS reaches SAP and the product mapping (split out of the old
 * "Settings & integrations" page, human, 2026-12-10). Shown only with the settings:maintain grant.
 */
import React from "react";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { SapConnectionPanel } from "../sap/SapConnectionPanel.jsx";

export function SapConfigPage() {
  const { data } = useWorkspace();
  return (
    <div className="settings-page">
      <div className="settings-bento">
        {/* The SAP local relay and the user's own SAP sign-in (human, 2026-11-12). */}
        <SapConnectionPanel className="bento-full" />

        <Panel
          className="bento-full"
          title="SAP product mapping"
          subtitle="Product and flow types mapped to the core ledger"
        >
          <Table
            cols={[
              { key: "id", label: "LAS product" },
              { key: "name", label: "Description" },
              { key: "sap", label: "Configured SAP product" },
              { key: "referenceSap", label: "Reference SAP product" },
              {
                key: "rate",
                label: "Default annual rate",
                render: (r) => r.rate + "%",
              },
            ]}
            rows={data.products}
            name="Product mappings"
          />
        </Panel>
      </div>
    </div>
  );
}
