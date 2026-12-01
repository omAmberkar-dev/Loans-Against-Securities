/*
 * Loan Exposure Dashboard (Reports & audit tile): where the lending book is exposed, worked out from the
 * workspace LAS already holds (the same figures as the Overview; nothing new is read or stored):
 *
 *   headline cards       sanctioned, outstanding, drawing power, collateral, LTV, utilisation, in margin call, shortfall
 *   exposure by LTV band the Overview's bands
 *   borrower-wise        active loans' outstanding principal by customer, with share of the book
 *   collateral by security  the pledged collateral's concentration
 *   margin watchlist     facilities at or above the margin-call LTV
 */
import React, { useMemo, useState } from "react";
import { Modal } from "../../components/Modal.jsx";
import { Panel } from "../../components/Panel.jsx";
import { FacilityDialog } from "../loans/trm-deal/FacilityDialog.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { borrowerConcentration, pledgedCollateral } from "../../state/portfolioAnalytics.js";
import { overviewPortfolio } from "../../state/portfolioExposure.js";
import { MARGIN_CALL_LTV, portfolioLtv, ltvBands } from "../../state/operationsAnalytics.js";
import { compact } from "../../utils/format.js";
import { MarginWatchlist, useFacilities } from "../overview/OperationsCharts.jsx";
import { CHART_COLORS, ColumnChart, DonutChart, Histogram, TONE_COLOR } from "./DashboardCharts.jsx";
import { FacilityList } from "./FacilityList.jsx";
import "../../styles/overview-analytics.css";

const rupees = (n) => (n ? `₹${compact(n)}` : "₹0");
const count = (n) => Number(n).toLocaleString("en-IN");
const pct = (share) => (share > 0 && share < 0.005 ? "<1%" : `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%`);

function Card({ label, value, detail, tone = "blue" }) {
  return (
    <div className={"stat report-stat tone-" + tone}>
      <div>
        <span>{label}</span>
      </div>
      <strong>{value}</strong>
      <small>{detail}</small>
    </div>
  );
}

export function LoanExposureDashboard() {
  const { data, customer, total, go } = useWorkspace();
  const facilities = useFacilities();
  // A chart mark clicked: the facilities behind it, listed (FacilityList.jsx).
  const [drill, setDrill] = useState(null);
  const portfolio = useMemo(() => overviewPortfolio(data), [data]);
  const active = useMemo(() => data.proposals.filter((p) => p.stage === 80), [data.proposals]);
  const sanctioned = active.reduce((s, p) => s + (Number(p.sanction) || 0), 0);
  const outstanding = total("outstanding");
  const pledged = useMemo(() => pledgedCollateral(data.proposals), [data.proposals]);
  const collateral = total("market") || pledged.value;
  const ltv = portfolioLtv(facilities);
  const utilisation = sanctioned ? Math.round((outstanding / sanctioned) * 1000) / 10 : null;
  const inMargin = facilities.filter((f) => f.ltv >= MARGIN_CALL_LTV).length;
  const borrowers = useMemo(
    () => borrowerConcentration(data.loans, data.proposals, (id) => customer(id)?.name),
    [data.loans, data.proposals, customer],
  );
  const bands = useMemo(() => ltvBands(facilities), [facilities]);
  // Donut: the top five borrowers by outstanding principal, the rest as Others.
  const borrowerParts = useMemo(() => {
    const shown = borrowers.rows.slice(0, 5).map((r, i) => ({
      label: r.name,
      value: r.value,
      color: CHART_COLORS[i],
      items: facilities.filter((f) => f.client === r.name),
    }));
    const rest = borrowers.total - shown.reduce((s, p) => s + p.value, 0);
    const named = new Set(shown.map((p) => p.label));
    const others = facilities.filter((f) => !named.has(f.client));
    return rest > 0 ? [...shown, { label: "Others", value: rest, color: CHART_COLORS[5], items: others }] : shown;
  }, [borrowers, facilities]);
  return (
    <>
      <div className="stats report-stats" style={{ "--kpi-count": 8 }}>
        <Card label="Sanctioned limit" value={rupees(sanctioned)} detail={`${count(active.length)} active facilities`} tone="navy" />
        <Card label="Outstanding" value={rupees(outstanding)} detail="Principal, interest and accruals" tone="blue" />
        <Card
          label="Utilisation"
          value={utilisation === null ? "—" : `${utilisation}%`}
          detail="Outstanding ÷ sanctioned limit"
          tone="blue"
        />
        <Card label="Drawing power available" value={rupees(portfolio.available)} detail="Still drawable across facilities" tone="green" />
        <Card label="Collateral value" value={rupees(collateral)} detail={`${count(pledged.lines)} pledged lines`} tone="green" />
        <Card
          label="Portfolio LTV"
          value={ltv === null ? "—" : `${ltv}%`}
          detail={`Margin call at ${MARGIN_CALL_LTV}%`}
          tone={ltv !== null && ltv >= MARGIN_CALL_LTV ? "amber" : "blue"}
        />
        <Card label="In margin call" value={count(inMargin)} detail="Facilities at or above margin-call LTV" tone={inMargin ? "red" : "green"} />
        <Card
          label="Margin shortfall"
          value={rupees(portfolio.shortfall)}
          detail={`${count(portfolio.shortfalls)} facilities short of cover`}
          tone={portfolio.shortfall ? "red" : "green"}
        />
      </div>
      <div className="report-grid3">
        <Panel title="Outstanding by LTV Band" subtitle="Total outstanding per loan-to-value range · click a bar">
          {bands.length ? (
            <ColumnChart
              aria="Outstanding exposure by LTV band"
              rows={bands.map((r) => ({ label: r.band, value: r.exposure, color: TONE_COLOR[r.tone] || CHART_COLORS[0], sub: `${r.accounts} a/c`, items: r.facilities }))}
              onBar={(r) => setDrill({ title: `LTV band ${r.label}`, subtitle: "Facilities in this LTV band", items: r.items })}
            />
          ) : (
            <p className="muted oa-empty">No valued facility with an outstanding balance.</p>
          )}
        </Panel>
        <Panel title="Outstanding by BP" subtitle="Top five business partners' share of active principal · click a slice">
          {borrowerParts.length ? (
            <DonutChart
              parts={borrowerParts}
              centre={compact(borrowers.total)}
              centreLabel="active principal"
              aria="Outstanding principal by borrower"
              onSlice={(p) => setDrill({ title: p.label, subtitle: "Facilities of this borrower", items: p.items })}
            />
          ) : (
            <p className="muted oa-empty">No active loan to show.</p>
          )}
        </Panel>
        <Panel title="Outstanding by Facility Size" subtitle="Number of facilities per outstanding band (₹ lakh) · click a bar">
          {facilities.length ? (
            <Histogram
              values={facilities.map((f) => f.outstanding / 1e5)}
              items={facilities}
              edges={[0, 10, 25, 50, 100, 500, Infinity]}
              colorOf={() => CHART_COLORS[0]}
              unit=" L"
              aria="Facilities by outstanding amount"
              onBin={(bin, label) => setDrill({ title: `Facilities with ${label} outstanding`, subtitle: "Facilities in this outstanding band", items: bin.members })}
            />
          ) : (
            <p className="muted oa-empty">No active loan to show.</p>
          )}
        </Panel>
      </div>
      <div className="oa-full">
        <MarginWatchlist />
      </div>
      {drill && <FacilityList title={drill.title} subtitle={drill.subtitle} items={drill.items} onClose={() => setDrill(null)} />}
    </>
  );
}
