/*
 * The drill-down behind every chart on the Reports dashboards (human, 2026-11-30: "add the linkage on the bar or
 * the pie click of every graph"). A bar, slice or point opens this list of the facilities behind it, as the app's
 * table with its table tools (search, filter, export). The Open button opens the facility itself (FacilityDialog:
 * its drawdowns and future cash flows, from SAP). Nothing new is read here; the figures are the dashboard's own.
 */
import React, { useState } from "react";
import { Modal } from "../../components/Modal.jsx";
import { Table } from "../../components/Table.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { compact } from "../../utils/format.js";
import { FacilityDialog } from "../loans/trm-deal/FacilityDialog.jsx";

export function FacilityList({ title, subtitle, items, onClose }) {
  const { data } = useWorkspace();
  const [open, setOpen] = useState(null);
  const companyOf = (id) => data.proposals.find((p) => p.id === id)?.companyCode || "";
  const rows = [...items].sort((a, b) => b.outstanding - a.outstanding);
  const total = rows.reduce((s, f) => s + f.outstanding, 0);
  // A facility opened from the list replaces the list with its own popup (its cash flow tab first); closing it returns here.
  if (open) return <FacilityDialog target={open} onClose={() => setOpen(null)} />;
  return (
    <Modal title={title} onClose={onClose}>
        <div className="ra-modal-body">
          <p className="muted">
            {subtitle} · {rows.length} {rows.length === 1 ? "facility" : "facilities"} · {compact(total)} outstanding
          </p>
          <Table
            name="Facilities in this drill-down"
            rows={rows}
            layoutControls={false}
            initialPageSize={5}
            filterColumns={["client"]}
            cols={[
              {
                key: "account",
                label: "Account",
                render: (f) => (
                  <button
                    type="button"
                    className="text-button"
                    title="Show this facility's future cash flow"
                    onClick={() => setOpen({ companyCode: companyOf(f.id), facility: f.account, tab: "cashflow" })}
                  >
                    {f.account}
                  </button>
                ),
                export: (f) => f.account,
              },
              { key: "client", label: "Client" },
              { key: "outstanding", label: "Outstanding", numeric: true, render: (f) => compact(f.outstanding), export: (f) => f.outstanding },
              { key: "value", label: "Collateral value", numeric: true, render: (f) => compact(f.value), export: (f) => f.value },
              { key: "ltv", label: "LTV %", numeric: true, render: (f) => f.ltv, export: (f) => f.ltv },
              { key: "shortfall", label: "Shortfall", numeric: true, render: (f) => (f.shortfall ? compact(f.shortfall) : "—"), export: (f) => f.shortfall || 0 },
            ]}
          />
        </div>
    </Modal>
  );
}
