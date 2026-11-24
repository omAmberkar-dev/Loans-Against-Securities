/*
 * Overview: the portfolio's headline and KPIs, the operations charts and the latest applications.
 * The headline sentence, KPI strip and charts follow the LAS Operations Dashboard v2 (human, 2026-11-24):
 * pages/overview/OperationsSummary.jsx and OperationsCharts.jsx.
 */
import React from "react";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { CollateralConcentration, LtvBands, MarginWatchlist, OriginationPipeline, OverdueAgeing, SanctionsVsDisbursed } from "./overview/OperationsCharts.jsx";
import { OperationsSummary } from "./overview/OperationsSummary.jsx";

export function OverviewPage() {
  const { mc, proposalRows, setModal } = useWorkspace();
  return (
    <>
      <OperationsSummary />
      <div className="op-grid three">
        <LtvBands />
        <OriginationPipeline />
        <OverdueAgeing />
      </div>
      <div className="op-grid wide">
        <SanctionsVsDisbursed />
        <CollateralConcentration />
      </div>
      <div className="oa-full">
        <MarginWatchlist />
      </div>
      <Panel
        title="Recent applications"
        subtitle="Track your latest lending opportunities"
      >
        <Table
          cols={mc}
          rows={proposalRows.slice(0, 6)}
          name="Applications"
          onRow={(r) => setModal({ type: "proposal", id: r.id })}
        />
      </Panel>
    </>
  );
}
