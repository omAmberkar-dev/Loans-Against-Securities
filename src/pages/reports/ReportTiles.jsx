/*
 * Reports & audit's landing (human, 2026-11-04): one tile per report, its icon, name and a line on
 * what it is for; a tile opens its report. And the breadcrumb every report shows above it, whose
 * first crumb returns here.
 */
import React from "react";
import { ChevronRight } from "lucide-react";

/* `reports`: [{ id, title, description, icon, tone }], in the order shown; the tone (blue, green,
   amber, red, navy) tints the icon tile only, so the tiles tell apart at a glance. */
export function ReportTiles({ reports, onOpen }) {
  return (
    <ul className="report-tiles" aria-label="Reports">
      {reports.map(({ id, title, description, icon: Icon, tone = "blue" }) => (
        <li key={id}>
          <button type="button" className={"report-tile tone-" + tone} data-report={id} onClick={() => onOpen(id)}>
            <span className="report-tile-icon" aria-hidden="true">
              <Icon size={20} />
            </span>
            <span className="report-tile-text">
              <strong>{title}</strong>
              <small>{description}</small>
              <span className="report-tile-go" aria-hidden="true">
                Open report <ChevronRight size={14} />
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
