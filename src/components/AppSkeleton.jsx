/*
 * The application's own shape while the workspace is read from SAP (human, 2026-11-19: "skeleton loading in the
 * entire application in the smooth animation way"): the sidebar's rail of items, the header bar, a page title,
 * a row of KPI cards and a table card, shimmering, in place of the splash card's sentence. A failure is still
 * the splash card (App.jsx), which can say what went wrong and retry.
 */
import React from "react";
import { Skeleton } from "./Skeleton.jsx";
import "../styles/skeleton.css";

export function AppSkeleton({ label = "Loading your workspace from SAP" }) {
  return (
    <div className="sk-app" role="status" aria-busy="true" aria-label={label}>
      <aside className="sk-app-side" aria-hidden="true">
        <i className="sk-bar sk-app-brand" />
        {Array.from({ length: 11 }, (_, k) => (
          <span key={k} className="sk-app-nav" style={{ "--k": k }}>
            <i className="sk-bar sk-app-icon" />
            <i className="sk-bar" style={{ width: `${[62, 74, 54, 80, 66, 58, 72, 50, 68, 76, 60][k]}%` }} />
          </span>
        ))}
      </aside>
      <div className="sk-app-main" aria-hidden="true">
        <header className="sk-app-head">
          <i className="sk-bar" style={{ width: 180 }} />
          <span className="sk-app-head-end">
            <i className="sk-bar sk-app-dot" />
            <i className="sk-bar sk-app-dot" />
            <i className="sk-bar" style={{ width: 120 }} />
          </span>
        </header>
        <div className="sk-app-body">
          <i className="sk-bar sk-app-title" />
          <i className="sk-bar sk-app-sub" />
          <div className="sk-app-kpis">
            {Array.from({ length: 4 }, (_, k) => (
              <div key={k} className="sk-app-card" style={{ "--k": k }}>
                <i className="sk-bar" style={{ width: "46%" }} />
                <i className="sk-bar sk-app-figure" />
              </div>
            ))}
          </div>
          <div className="sk-app-card sk-app-table">
            <Skeleton variant="table" rows={7} cols={6} label={label} />
          </div>
        </div>
      </div>
    </div>
  );
}
