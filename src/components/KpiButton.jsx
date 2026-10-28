import React, { useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { Modal } from "./Modal.jsx";
import { Table } from "./Table.jsx";

/* Each metric carries the exact records used to calculate it, including zero results. */
export function KpiButton({
  title,
  value,
  drill,
  className = "",
  children,
  disabled = false,
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={`kpi-button ${className}`}
        aria-label={`View data for ${title}`}
        data-tip="View the records behind this KPI"
        onClick={() => setOpen(true)}
        disabled={disabled}
      >
        {children}
        <ArrowUpRight size={13} className="kpi-drill-icon" aria-hidden="true" />
      </button>
      {open && (
        <Modal
          title={title}
          subtitle={drill?.subtitle || "Records contributing to this KPI"}
          wide
          onClose={() => setOpen(false)}
          className="kpi-dialog"
        >
          <div className="modal-body kpi-drill-body">
            <div className="kpi-drill-summary">
              <b>{value}</b>
              <span>{drill?.rows.length || 0} records</span>
            </div>
            <Table
              name={title}
              rows={drill?.rows || []}
              cols={drill?.cols || []}
              onRow={
                drill?.onRow
                  ? (row) => {
                      setOpen(false);
                      drill.onRow(row);
                    }
                  : undefined
              }
            />
          </div>
        </Modal>
      )}
    </>
  );
}
