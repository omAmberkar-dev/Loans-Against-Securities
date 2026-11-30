/*
 * The drill-down behind every chart on the Reports dashboards (human, 2026-11-30: "add the linkage on the bar or
 * the pie click of every graph"). A bar, slice or point opens this list of the facilities behind it: a column chart
 * of their outstanding and a table. A row opens the facility itself (FacilityDialog: its drawdowns and future cash
 * flows, from SAP). Nothing new is read here; the figures are the dashboard's own.
 */
import React, { useState } from "react";
import { Modal } from "../../components/Modal.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { compact } from "../../utils/format.js";
import { FacilityDialog } from "../loans/trm-deal/FacilityDialog.jsx";
import { BarRows } from "../overview/OperationsCharts.jsx";

export function FacilityList({ title, subtitle, items, onClose }) {
  const { data } = useWorkspace();
  const [open, setOpen] = useState(null);
  const companyOf = (id) => data.proposals.find((p) => p.id === id)?.companyCode || "";
  const rows = [...items].sort((a, b) => b.outstanding - a.outstanding);
  const total = rows.reduce((s, f) => s + f.outstanding, 0);
  const peak = Math.max(1, ...rows.map((f) => f.outstanding));
  return (
    <>
      <Modal title={title} onClose={onClose}>
        <div className="ra-modal-body">
          <p className="muted">
            {subtitle} · {rows.length} {rows.length === 1 ? "facility" : "facilities"} · {compact(total)} outstanding
          </p>
          {rows.length > 0 && (
            <BarRows
              rows={rows}
              max={peak}
              aria="Outstanding by facility"
              label={(f) => (
                <>
                  <span style={{ display: "block" }}>{f.account}</span>
                  <small style={{ display: "block", opacity: 0.7, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.client}</small>
                </>
              )}
              segs={(f) => [{ v: f.outstanding, tone: "primary" }]}
              right={(f) => (
                <>
                  {compact(f.outstanding)}
                  <small>LTV {f.ltv}%</small>
                </>
              )}
              tip={(f) => [f.account, f.client, `Outstanding ${compact(f.outstanding)}`, `LTV ${f.ltv}%`]}
            />
          )}
          <div className="op-table-wrap">
            <table className="op-table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Client</th>
                  <th>Outstanding</th>
                  <th>Collateral value</th>
                  <th>LTV %</th>
                  <th>Shortfall</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((f) => (
                  <tr
                    key={f.id}
                    className="clickable"
                    title={`Open facility ${f.account}`}
                    onClick={() => setOpen({ companyCode: companyOf(f.id), facility: f.account })}
                  >
                    <td>{f.account}</td>
                    <td>{f.client}</td>
                    <td>{compact(f.outstanding)}</td>
                    <td>{compact(f.value)}</td>
                    <td>{f.ltv}</td>
                    <td>{f.shortfall ? compact(f.shortfall) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Modal>
      {open && <FacilityDialog target={open} onClose={() => setOpen(null)} />}
    </>
  );
}
