/*
 * Collateral Dashboard (Reports & audit tile), after the collateral-management view of SwiffyLabs' LAS page:
 * pledged securities tracked across borrower accounts, with continuous visibility over collateral value, LTV
 * and exposure. Worked out from the workspace LAS already holds (the Overview's figures); nothing new is read.
 *
 *   headline cards          pledged value, securities and facilities held, cover ratio, LTV, top security's share, shortfall
 *   collateral by security  the pledged collateral's concentration
 *   exposure by LTV band    the Overview's bands
 *   cover by facility       each valued facility's collateral value against what is outstanding on it
 */
import React, { useEffect, useMemo, useState } from "react";
import { Panel } from "../../components/Panel.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { collateralConcentration, pledgedCollateral } from "../../state/portfolioAnalytics.js";
import { overviewPortfolio } from "../../state/portfolioExposure.js";
import { LIQUIDATION_LTV, MARGIN_CALL_LTV, portfolioLtv } from "../../state/operationsAnalytics.js";
import { compact } from "../../utils/format.js";
import { goFiltered } from "../../utils/navFilter.js";
import { useFacilities } from "../overview/OperationsCharts.jsx";
import { CHART_COLORS, DonutChart, Histogram, LineChart, TONE_COLOR, VarianceBars } from "./DashboardCharts.jsx";
import { loadLimitMonitoring } from "./limitMonitoring/source.js";
import { FacilityList } from "./FacilityList.jsx";
import "../../styles/overview-analytics.css";

/* Facility LTV bands for the histogram: the margin-call and liquidation lines are band edges. */
const LTV_EDGES = [...new Set([0, 40, 50, 60, 70, MARGIN_CALL_LTV, LIQUIDATION_LTV, Infinity])].sort((a, b) => a - b);
const ltvColor = (lo) => (lo >= LIQUIDATION_LTV ? TONE_COLOR.bad : lo >= MARGIN_CALL_LTV ? TONE_COLOR.warn : TONE_COLOR.ok);

const rupees = (n) => (n ? `₹${compact(n)}` : "₹0");
const count = (n) => Number(n).toLocaleString("en-IN");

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

export function CollateralDashboard() {
  const { data, go } = useWorkspace();
  const facilities = useFacilities();
  const portfolio = useMemo(() => overviewPortfolio(data), [data]);
  const pledged = useMemo(() => pledgedCollateral(data.proposals), [data.proposals]);
  const securities = useMemo(() => collateralConcentration(data.proposals, 1), [data.proposals]);
  const ltv = portfolioLtv(facilities);
  const exposure = facilities.reduce((s, f) => s + f.outstanding, 0);
  const value = facilities.reduce((s, f) => s + f.value, 0);
  const cover = exposure ? Math.round((value / exposure) * 100) / 100 : null;
  const top = securities.rows[0];
  const rows = useMemo(() => [...facilities].sort((a, b) => b.ltv - a.ltv || b.outstanding - a.outstanding), [facilities]);
  // A chart mark clicked: the facilities behind it, listed (FacilityList.jsx).
  const [drill, setDrill] = useState(null);
  // Variance: each facility's collateral value at the last valuation against the updated one (Limit Monitoring's figures).
  const [variance, setVariance] = useState({ rows: null, error: "" });
  useEffect(() => {
    let live = true;
    loadLimitMonitoring(data).then(
      (r) => {
        if (!live) return;
        const moved = (r.records || [])
          .filter((x) => x.previousCollateralValue > 0 && x.updatedCollateralValue != null)
          .map((x) => {
            const pct = ((x.updatedCollateralValue - x.previousCollateralValue) / x.previousCollateralValue) * 100;
            const name = x.customerName || String(x.facilityId);
            return { label: name, pct, tip: `${name} · facility ${x.facilityId}: ${pct.toFixed(1)}% (${compact(x.previousCollateralValue)} → ${compact(x.updatedCollateralValue)})` };
          })
          .sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct))
          .slice(0, 10);
        setVariance({ rows: moved, error: "" });
      },
      (e) => live && setVariance({ rows: [], error: e.message }),
    );
    return () => {
      live = false;
    };
  }, [data]);
  const status = (f) => (f.ltv >= LIQUIDATION_LTV ? "Liquidation" : f.ltv >= MARGIN_CALL_LTV ? "Margin call" : "Covered");
  // Donut: the top securities by value, the rest as Others.
  const mix = useMemo(() => collateralConcentration(data.proposals, 6), [data.proposals]);
  const mixParts = useMemo(() => {
    const shown = mix.rows.map((r, i) => ({ label: r.name, value: r.value, color: CHART_COLORS[i % CHART_COLORS.length] }));
    const rest = mix.total - shown.reduce((s, p) => s + p.value, 0);
    return rest > 0 ? [...shown, { label: "Others", value: rest, color: CHART_COLORS[5] }] : shown;
  }, [mix]);
  // One point per facility in the table's order (highest LTV first), for the line chart.
  const scatter = useMemo(
    () =>
      rows.map((f) => ({
        y: f.ltv,
        item: f,
        color: f.ltv >= LIQUIDATION_LTV ? TONE_COLOR.bad : f.ltv >= MARGIN_CALL_LTV ? TONE_COLOR.warn : TONE_COLOR.ok,
        tip: `${f.account} · ${f.client}: LTV ${f.ltv}%, outstanding ${compact(f.outstanding)}, collateral ${compact(f.value)}`,
      })),
    [rows],
  );
  return (
    <>
      <div className="stats report-stats" style={{ "--kpi-count": 6 }}>
        <Card label="Pledged collateral" value={rupees(pledged.value)} detail="Value SAP holds on the collateral lines" tone="green" />
        <Card label="Securities held" value={count(pledged.lines)} detail={`Across ${count(pledged.facilities)} facilities`} tone="navy" />
        <Card label="Cover ratio" value={cover === null ? "—" : `${cover}x`} detail="Collateral value ÷ outstanding" tone="blue" />
        <Card
          label="Portfolio LTV"
          value={ltv === null ? "—" : `${ltv}%`}
          detail={`Margin call at ${MARGIN_CALL_LTV}%`}
          tone={ltv !== null && ltv >= MARGIN_CALL_LTV ? "amber" : "blue"}
        />
        <Card
          label="Top security share"
          value={top ? `${(top.share * 100).toFixed(1)}%` : "—"}
          detail={top ? top.name : "No pledged collateral"}
          tone="amber"
        />
        <Card
          label="Margin shortfall"
          value={rupees(portfolio.shortfall)}
          detail={`${count(portfolio.shortfalls)} facilities short of cover`}
          tone={portfolio.shortfall ? "red" : "green"}
        />
      </div>
      <div className="report-grid4">
        <Panel title="LTV vs Facility" subtitle="Highest first, against the margin-call and liquidation lines · click a point">
          {rows.length ? (
            <LineChart
              points={scatter}
              thresholds={[
                { y: MARGIN_CALL_LTV, label: "Margin call", color: TONE_COLOR.warn },
                { y: LIQUIDATION_LTV, label: "Liquidation", color: TONE_COLOR.bad },
              ]}
              onPoint={(p) => setDrill({ title: p.item.account, subtitle: "Facility", items: [p.item] })}
              aria="LTV by facility against the margin-call and liquidation lines"
              xLabel="Facilities (highest LTV first)"
              yLabel="LTV"
            />
          ) : (
            <p className="muted oa-empty">No valued facility with an outstanding balance.</p>
          )}
        </Panel>
        <Panel title="Collateral vs Security" subtitle="Share of pledged value, top six plus Others">
          {mixParts.length ? (
            <DonutChart solid parts={mixParts} centre={compact(mix.total)} centreLabel="pledged" aria="Pledged collateral by security" />
          ) : (
            <p className="muted oa-empty">No sanctioned collateral to display.</p>
          )}
        </Panel>
        <Panel title="Facilities vs LTV Band" subtitle="Number of facilities per LTV range · click a bar">
          {rows.length ? (
            <Histogram
              values={rows.map((r) => r.ltv)}
              items={rows}
              edges={LTV_EDGES}
              colorOf={ltvColor}
              aria="Facilities by LTV band"
              onBin={(bin, label) => setDrill({ title: `Facilities at LTV ${label}`, subtitle: "Facilities in this LTV band", items: bin.members })}
            />
          ) : (
            <p className="muted oa-empty">No valued facility with an outstanding balance.</p>
          )}
        </Panel>
        <Panel title="Updated vs Previous Collateral Value" subtitle="Change from the previous collateral value to today's, ten largest moves">
          {variance.error ? (
            <p className="muted oa-empty">The variance could not be read: {variance.error}</p>
          ) : !variance.rows ? (
            <p className="muted oa-empty">Reading the valuations…</p>
          ) : variance.rows.length ? (
            <VarianceBars rows={variance.rows} aria="Change in collateral value per facility since its last valuation" />
          ) : (
            <p className="muted oa-empty">No facility has a previous valuation to compare.</p>
          )}
        </Panel>
      </div>
      <div className="oa-full">
        <Panel title="Collateral cover by facility" subtitle="Highest LTV first">
          {!rows.length ? (
            <p className="muted oa-empty">No valued facility with an outstanding balance.</p>
          ) : (
            <div className="op-table-wrap">
              <table className="op-table">
                <thead>
                  <tr>
                    <th>Account</th>
                    <th>Client</th>
                    <th>Collateral value</th>
                    <th>Outstanding</th>
                    <th>LTV %</th>
                    <th>Shortfall</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr
                      key={r.id}
                      className="clickable"
                      onClick={() => goFiltered(go, "collateralmaster", { table: "Collateral master", search: r.client })}
                      title={`Open collateral for ${r.client}`}
                    >
                      <td>{r.account}</td>
                      <td>{r.client}</td>
                      <td>{compact(r.value)}</td>
                      <td>{compact(r.outstanding)}</td>
                      <td className={r.ltv >= LIQUIDATION_LTV ? "bad" : r.ltv >= MARGIN_CALL_LTV ? "warn" : ""}>{r.ltv}</td>
                      <td>{r.shortfall ? compact(r.shortfall) : "—"}</td>
                      <td className={r.ltv >= LIQUIDATION_LTV ? "bad" : ""}>{status(r)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <footer className="panel-summary">
            <span>Outstanding ÷ collateral value · shortfall is what is outstanding beyond the collateral's max loan</span>
          </footer>
        </Panel>
      </div>
      {drill && <FacilityList title={drill.title} subtitle={drill.subtitle} items={drill.items} onClose={() => setDrill(null)} />}
    </>
  );
}
