/*
 * Limit monitoring, a page of its own in the sidebar (human, 2026-11-04: "take the limit monitoring
 * report as the main tab in the sidebar"). The report itself (reports/LimitMonitoringReport.jsx);
 * the page's heading and description come from the app shell (layout/navigation.js), so the
 * report leaves out its own. Reports & audit's tile and the old #risk and #reports/limit-monitoring
 * links open this page (App.jsx).
 */
import React from "react";
import { LimitMonitoringReport } from "./reports/LimitMonitoringReport.jsx";

export function LimitMonitoringPage() {
  // The report layout the other reports use, so its compact styles apply (styles/reports.css).
  return (
    <div className="report-layout single">
      <div className="report-body">
        <LimitMonitoringReport standalone />
      </div>
    </div>
  );
}
