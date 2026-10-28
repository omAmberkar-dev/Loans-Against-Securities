/*
 * Overview: portfolio totals, work queues and asset mix.
 */
import React from "react";
import {
  AlertTriangle,
  ArrowRight,
  ChevronRight,
  FileText,
  ShieldCheck,
  TrendingUp,
  WalletCards,
} from "lucide-react";
import { Panel } from "../components/Panel.jsx";
import { stat } from "../components/StatCard.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { compact, money } from "../utils/format.js";
import { topPortfolioExposures } from "../state/portfolioExposure.js";
export function OverviewPage() {
  const {
    colRows,
    customer,
    data,
    go,
    mc,
    pending,
    product,
    proposalRows,
    setModal,
    total,
  } = useWorkspace();
  const assets = ["Equity", "Debt MF", "Equity MF"];
  const exposures = topPortfolioExposures(data.proposals, data.valuations);
  const exposureMax = Math.max(1, ...exposures.map(({ valuation: v }) => Math.max(v.eligible || 0, v.outstanding || 0)));
  const distribution = assets.map((type) => ({
    type,
    value: colRows
      .filter((c) => c.type === type && c.status === "Pledged")
      .reduce((a, c) => a + c.value, 0),
  }));
  return (
    <>
      <div className="stats">
        {stat(
          "Outstanding portfolio",
          compact(total("outstanding")),
          `${data.loans.filter((l) => l.status === "Active").length} active loans & tranches`,
          WalletCards,
        )}
        {stat(
          "Pledged collateral",
          compact(total("market")),
          "Across approved securities",
          ShieldCheck,
          "green",
        )}
        {stat(
          "Available drawing power",
          compact(total("available")),
          "Net of utilized facility limits",
          TrendingUp,
          "navy",
        )}
        {stat(
          "Margin shortfalls",
          data.proposals.filter((p) => data.valuations[p.id].shortfall > 0)
            .length,
          `${compact(total("shortfall"))} requires attention`,
          AlertTriangle,
          "amber",
        )}
      </div>
      <div className="dashboard-grid">
        <Panel
          title="Portfolio exposure"
          subtitle="Top 5 facilities by outstanding · by customer"
          action={
            <span className="legend">
              <i />
              Outstanding <i />
              Drawing power
            </span>
          }
        >
          <div className="exposure-chart">
            {!exposures.length && <p className="muted exposure-empty">No active facilities to display.</p>}
            {exposures.map(({ proposal: p, valuation: v }) => {
                return (
                  <button
                    key={p.id}
                    className="exposure-row"
                    onClick={() => setModal({ type: "proposal", id: p.id })}
                  >
                    <span>
                      {customer(p.customerId)?.name}
                      <small>{product(p.productId)?.name}</small>
                    </span>
                    <div className="bar-pair">
                      <i
                        style={{ width: `${((v.outstanding || 0) / exposureMax) * 100}%` }}
                      />
                      <i style={{ width: `${((v.eligible || 0) / exposureMax) * 100}%` }} />
                    </div>
                    <b>
                      {compact(v.outstanding)}
                      <small>{v.ltv}% LTV</small>
                    </b>
                  </button>
                );
              })}
          </div>
          <footer className="panel-summary">
            Total portfolio outstanding <b>{money(total("outstanding"))}</b>
          </footer>
        </Panel>
        <Panel
          title="Needs your attention"
          subtitle="Pending actions across the loan book"
        >
          {[
            [
              data.proposals.filter((p) => p.stage === 30).length +
                " sanctions to review",
              "Check eligibility and approve limits",
              "proposals",
              FileText,
              "blue",
            ],
            [
              data.proposals.filter(
                (p) => data.valuations[p.id].shortfall > 0,
              ).length + " facilities with shortfalls",
              "Run EOD and review margin calls",
              "risk",
              AlertTriangle,
              "amber",
            ],
            [
              pending.length + " requests awaiting approval",
              "Review drawdowns and servicing requests",
              "loans",
              WalletCards,
              "navy",
            ],
          ].map(([title, sub, target, Icon, tone]) => (
            <button
              className="attention"
              key={title}
              onClick={() => go(target)}
            >
              <i className={tone}>
                <Icon size={19} />
              </i>
              <span>
                <b>{title}</b>
                <small>{sub}</small>
              </span>
              <ChevronRight size={17} />
            </button>
          ))}
        </Panel>
      </div>
      <div className="dashboard-grid lower">
        <Panel
          title="Application pipeline"
          subtitle="From application to disbursement"
          action={
            <button className="text-button" onClick={() => go("proposals")}>
              View applications <ArrowRight size={14} />
            </button>
          }
        >
          <div className="pipeline">
            {[
              [10, "Application"],
              [20, "Assessment"],
              [30, "Sanction"],
              [60, "Pledge"],
              [80, "Active"],
            ].map(([n, t], i) => (
              <div key={n}>
                <span className={n === 80 ? "last" : ""}>0{i + 1}</span>
                <strong>
                  {data.proposals.filter((p) => p.stage === n).length}
                </strong>
                <small>{t}</small>
              </div>
            ))}
          </div>
        </Panel>
        <Panel
          title="Collateral composition"
          subtitle="Pledged market value by asset class"
        >
          <div className="composition">
            <div
              className="donut"
              style={{
                background: `conic-gradient(var(--chart-1) 0 ${(distribution[0].value / (total("market") || 1)) * 100}%, var(--chart-2) 0 ${((distribution[0].value + distribution[1].value) / (total("market") || 1)) * 100}%, var(--chart-3) 0 100%)`,
              }}
            >
              <div>
                <b>{compact(total("market"))}</b>
                <small>Market value</small>
              </div>
            </div>
            <div>
              {distribution.map((d, i) => (
                <p key={d.type}>
                  <i
                    style={{
                      background: ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)"][i],
                    }}
                  />
                  {d.type}
                  <b>{compact(d.value)}</b>
                </p>
              ))}
            </div>
          </div>
        </Panel>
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
