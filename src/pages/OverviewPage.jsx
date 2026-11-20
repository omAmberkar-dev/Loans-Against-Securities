/*
 * Overview: portfolio totals, work queues and asset mix.
 */
import React from "react";
import { ArrowRight, Gauge, ShieldCheck, TrendingUp, WalletCards } from "lucide-react";
import { Panel } from "../components/Panel.jsx";
import { KpiCard, stat } from "../components/StatCard.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { compact } from "../utils/format.js";
import { SANCTION_COLLATERAL_TYPES } from "../forms/collateralMaster.js";
import { overviewPortfolio } from "../state/portfolioExposure.js";
import { pledgedCollateral } from "../state/portfolioAnalytics.js";
import { AgeingByProduct, BorrowerConcentration, CollateralConcentration } from "./overview/OverviewAnalytics.jsx";
/* Margin shortfall by facility (2026-11-21, in place of the Margin shortfalls card): the facilities short of cover,
   largest first, drawn as the Borrower concentration bars. `awaiting`: facilities not valued yet, not counted here. */
function ShortfallByFacility({ rows, total, awaiting }) {
  const max = rows[0]?.value || 1;
  return (
    <Panel title="Margin shortfall" subtitle="Facilities short of cover, largest first">
      {!rows.length ? (
        <p className="muted oa-empty">No facility is short of cover.</p>
      ) : (
        <ol className="oa-bars">
          {rows.map((r) => (
            <li key={r.id} title={`${r.name}: ${compact(r.value)}`}>
              <span className="oa-name">{r.name}</span>
              <span className="oa-track">
                <i style={{ width: `${(r.value / max) * 100}%` }} />
              </span>
              <b>{compact(r.value)}</b>
            </li>
          ))}
        </ol>
      )}
      <footer className="panel-summary">
        <span>
          {rows.length} {rows.length === 1 ? "facility" : "facilities"} short of cover · <b>{compact(total)}</b>
          {awaiting ? ` · ${awaiting} awaiting valuation` : ""}
        </span>
      </footer>
    </Panel>
  );
}

export function OverviewPage() {
  const {
    customer,
    data,
    go,
    mc,
    product,
    proposalRows,
    setModal,
    total,
  } = useWorkspace();
  const portfolio = overviewPortfolio(data);
  /* Utilisation (2026-11-21): the principal drawn on the active facilities, as a share of the limits they were sanctioned for. */
  const sanctionedLimit = data.proposals.filter((p) => p.stage === 80).reduce((sum, p) => sum + (Number(p.sanction) || 0), 0);
  const drawn = total("outstanding");
  const utilisation = sanctionedLimit ? Math.round((drawn / sanctionedLimit) * 10000) / 100 : null;
  const awaitingValuation = portfolio.unvalued.size > 0;
  /* The total collateral value pledged with us (human, 2026-11-19): today's market value of the pledged
     holdings when LAS has it, otherwise the value SAP holds on the sanctioned collateral lines. */
  const pledged = pledgedCollateral(data.proposals);
  const marketValue = total("market");
  const pledgedValue = marketValue || pledged.value;
  /* Collateral composition (human, 2026-10-28): the collateral lines of the sanctioned
     facilities (SAP Status 02), by product type as the forms name them: 23C Equity and 23B
     Mutual Fund (forms/collateralMaster.js SANCTION_COLLATERAL_TYPES). */
  const sanctionedLines = data.proposals.filter((p) => p.agreement).flatMap((p) => p.collateralLines || []);
  const distribution = SANCTION_COLLATERAL_TYPES.map(({ code, label }) => ({
    type: `${label} (${code})`,
    value: sanctionedLines.filter((l) => l.productType === code).reduce((a, l) => a + (l.value || 0), 0),
  }));
  const collateralTotal = distribution.reduce((a, d) => a + d.value, 0);
  const share = (n) => (collateralTotal ? (n / collateralTotal) * 100 : 0);
  return (
    <>
      <div className="stats">
        {stat(
          "Outstanding portfolio",
          compact(total("outstanding")),
          `${data.loans.filter((l) => l.status === "Active").length} active loans & tranches`,
          WalletCards,
        )}
        {/* Each card opens the page where its figure is worked (2026-11-20). */}
        <KpiCard
          title="Utilisation"
          value={utilisation === null ? "" : `${utilisation}%`}
          caption={sanctionedLimit ? `${compact(drawn)} drawn of ${compact(sanctionedLimit)} sanctioned` : "No active facilities yet"}
          icon={Gauge}
          tone="blue"
        />
        <KpiCard
          title="Pledged collateral"
          value={compact(pledgedValue)}
          caption={
            pledged.lines
              ? `${pledged.lines} securities across ${pledged.facilities} ${pledged.facilities === 1 ? "facility" : "facilities"}${marketValue ? "" : " · at sanction value"}`
              : "No collateral pledged yet"
          }
          icon={ShieldCheck}
          tone="green"
          onClick={() => go("collateralmaster")}
        />
        <KpiCard
          title="Available drawing power"
          value={compact(portfolio.available)}
          caption="Net of utilisation and pending drawdowns"
          icon={TrendingUp}
          tone="navy"
          onClick={() => go("loans")}
        />
      </div>
      <div className="oa-grid-2">
        <BorrowerConcentration />
        <CollateralConcentration />
      </div>
      <div className="oa-grid-2">
        <AgeingByProduct />
        <ShortfallByFacility
          rows={portfolio.shortfallList.map((r) => {
            const p = data.proposals.find((x) => x.id === r.id);
            return { ...r, name: customer(p?.customerId)?.name || r.id };
          })}
          total={portfolio.shortfall}
          awaiting={portfolio.unvalued.size}
        />
      </div>
      {/* Application pipeline and the product-type collateral pie, commented out (human, 2026-11-17):
          the concentration charts above replace them.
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
          subtitle="Collateral value of sanctioned facilities by product type"
        >
          <div className="composition">
            <div
              className="donut"
              style={{
                background: collateralTotal
                  ? `conic-gradient(var(--chart-1) 0 ${share(distribution[0].value)}%, var(--chart-2) 0 100%)`
                  : "var(--divider)",
              }}
            >
              <div>
                <b>{compact(collateralTotal)}</b>
                <small>Collateral value</small>
              </div>
            </div>
            <div>
              {distribution.map((d, i) => (
                <p key={d.type}>
                  <i
                    style={{
                      background: ["var(--chart-1)", "var(--chart-2)"][i],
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
      */}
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
