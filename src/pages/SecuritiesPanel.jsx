/*
 * The approved-securities table, shown as one view of the Master data page.
 */
import React from "react";
import { Plus, ShieldCheck } from "lucide-react";
import { Badge } from "../components/Badge.jsx";
import { Button } from "../components/Button.jsx";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { date, num } from "../utils/format.js";
export function SecuritiesPanel() {
  const { admin, data, securityForm, setModal } = useWorkspace();
  return (
    <>
      <div className="notice info">
        <ShieldCheck size={18} />
        <span>
          Prices are local sample valuations. Update the valuation date and
          price before lending. Fixed deposits and bank guarantees have no
          configured lending value.
        </span>
      </div>
      <Panel
        title="Approved securities"
        subtitle="Security eligibility and valuation master"
        action={
          admin && (
            <Button onClick={() => securityForm()}>
              <Plus size={16} />
              Add security
            </Button>
          )
        }
      >
        <Table
          cols={[
            { key: "classId", label: "Class ID" },
            {
              key: "name",
              label: "Security",
              render: (r) => (
                <>
                  <b>{r.name}</b>
                  <small>{r.isin}</small>
                </>
              ),
            },
            { key: "type", label: "Asset class" },
            {
              key: "price",
              label: "Price / NAV (₹)",
              render: (r) => num(r.price),
            },
            {
              key: "priceDate",
              label: "Valuation date",
              render: (r) => date(r.priceDate),
              export: (r) => date(r.priceDate),
            },
            { key: "issuer", label: "Issuer" },
            {
              key: "ltv",
              label: "Lending value",
              render: (r) => r.ltv + "%",
            },
            {
              key: "maintenance",
              label: "Maintenance",
              render: (r) => r.maintenance + "%",
            },
            { key: "group", label: "SEBI group" },
            {
              key: "status",
              label: "Eligibility",
              render: (r) => <Badge>{r.status}</Badge>,
            },
          ]}
          rows={data.securities.map((s) => {
            const ltv =
              {
                Equity: data.settings.equityLtv,
                "Equity MF": data.settings.equityMfLtv,
                "Debt MF": data.settings.debtLtv,
                Insurance: data.settings.insuranceLtv,
              }[s.type] || 0;
            return {
              ...s,
              ltv,
              maintenance: ltv
                ? Math.min(95, ltv + data.settings.maintenanceBuffer)
                : 0,
              status: s.eligible ? "Approved" : "Inactive",
            };
          })}
          name="Securities"
          onRow={
            admin
              ? securityForm
              : (r) => setModal({ type: "security", id: r.id })
          }
        />
      </Panel>
    </>
  );
}
