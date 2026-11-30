/*
 * The Overview's operations charts, after the LAS Operations Dashboard v2 (human, 2026-11-24), in place of
 * the borrower concentration, collateral donut, ageing grid and margin shortfall graphs:
 *
 *   LtvBands                 exposure by LTV band
 *   OriginationPipeline      applications in each stage
 *   SanctionsVsDisbursed     sanctions and disbursements by period (total, or per business day)
 *   OverdueAgeing            overdue principal by days-past-due band (the DPD report, read once from SAP)
 *   CollateralConcentration  share of pledged collateral by security
 *   MarginWatchlist          the facilities at or above the margin-call LTV
 *
 * Every figure is LAS's own data (state/operationsAnalytics.js, state/portfolioAnalytics.js); nothing is sample
 * data. Drawn in plain SVG and CSS, no chart library. Hover a bar for its detail.
 */
import React, { useEffect, useMemo, useState } from "react";
import { ArrowRight } from "lucide-react";
import { getDpdReport } from "../../api/endpoints.js";
import { Panel } from "../../components/Panel.jsx";
import { Skeleton } from "../../components/Skeleton.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { collateralConcentration } from "../../state/portfolioAnalytics.js";
import { overviewPortfolio } from "../../state/portfolioExposure.js";
import { facilityLtvs, ltvBands, marginWatchlist, originationPipeline, overdueAgeing, sanctionedVsDisbursed } from "../../state/operationsAnalytics.js";
import { compact, localDay } from "../../utils/format.js";
import { goFiltered } from "../../utils/navFilter.js";
import "../../styles/overview-analytics.css";

const TONE = {
  primary: "var(--chart-1)",
  second: "var(--chart-3)",
  ok: "var(--status-success)",
  muted: "var(--chart-5)",
  warn: "var(--status-warning)",
  bad: "var(--status-error-fill)",
};
const count = (n) => Number(n).toLocaleString("en-IN");
const pctOf = (share) => (share > 0 && share < 0.005 ? "<1%" : `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%`);

/* One row per item: its label, a bar made of segments (each { v, tone }) on a shared scale, and the figure at the end.
   `max`: the end of the scale (the largest row when not given). */
export function BarRows({ rows, max, label, segs, right, tip, aria, onRow, tooltip }) {
  const top = max || Math.max(1, ...rows.map((r) => segs(r).reduce((s, x) => s + x.v, 0)));
  return (
    <ol className="op-rows" aria-label={aria}>
      {rows.map((r, i) => (
        <li
          key={i}
          // title={tip(r).join("\n")}
          title={ tooltip ? tooltip(r) : tip(r).join("\n") }
          style={{ "--i": i }}
          className={onRow ? "clickable" : undefined}
          onClick={onRow ? () => onRow(r) : undefined}
          onKeyDown={onRow ? (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), onRow(r)) : undefined}
          role={onRow ? "link" : undefined}
          tabIndex={onRow ? 0 : undefined}
        >
          <span className="op-label">{label(r)}</span>
          <span className="op-track">
            {segs(r).map((s, j) =>
              s.v > 0 ? <i key={j} style={{ width: `${(s.v / top) * 100}%`, background: TONE[s.tone] || s.tone }} /> : null,
            )}
          </span>
          <b className="op-value">{right(r)}</b>
        </li>
      ))}
    </ol>
  );
}

/* The link in a graph's header to the page its figures are worked on. */
function ChartLink({ to, label }) {
  const { go } = useWorkspace();
  return (
    <button type="button" className="text-button op-link" onClick={() => go(to)}>
      {label} <ArrowRight size={13} aria-hidden="true" />
    </button>
  );
}

const Empty = ({ children }) => <p className="muted oa-empty">{children}</p>;

/* ── Exposure by LTV band ───────────────────────────────────────────── */
export function useFacilities() {
  const { data, customer } = useWorkspace();
  return useMemo(() => facilityLtvs(data, overviewPortfolio(data), (id) => customer(id)?.name), [data, customer]);
}

export function LtvBands() {
  const { go } = useWorkspace();
  const facilities = useFacilities();
  const rows = useMemo(() => ltvBands(facilities), [facilities]);
  const total = rows.reduce((s, r) => s + r.exposure, 0);
  return (
    <Panel title="Collateral health: exposure by LTV band" action={<ChartLink to="limits" label="" />}>
      {!facilities.length ? (
        <Empty>No valued facility with an outstanding balance.</Empty>
      ) : (
        <BarRows
          rows={rows}
          tooltip={(r) => r.range}
          aria="Outstanding exposure by LTV band"
          onRow={(r) => goFiltered(go, "limits", { table: "Limit monitoring", status: r.tone === "warn" || r.tone === "bad" ? "action" : "none" })}
          label={(r) => r.band}
          segs={(r) => [{ v: r.exposure, tone: r.tone }]}
          right={(r) => (
            <>
              {
                compact(r.exposure)
              }
              { r.accounts ? (<small>({count(r.accounts)})</small>) : "-" }
            </>
          )}
          tip={(r) => [r.band, `Exposure ${compact(r.exposure)}`, `Facilities ${count(r.accounts)}`, `Average LTV ${r.avgLtv}%`]}
        />
      )}
      {/* <footer className="panel-summary">
        <span>
          Outstanding ÷ collateral value · <b>{compact(total)}</b> across {facilities.length} {facilities.length === 1 ? "facility" : "facilities"} · a/c = accounts
        </span>
      </footer>*/}
    </Panel>
  );
}

/* ── Origination pipeline ───────────────────────────────────────────── */
export function OriginationPipeline() {
  const { data, go } = useWorkspace();
  const rows = useMemo(() => originationPipeline(data.proposals), [data.proposals]);
  const total = rows.reduce((s, r) => s + r.count, 0);
  return (
    <Panel title="Origination pipeline" action={<ChartLink to="proposals" label="" />}>
      <BarRows
        rows={rows}
        aria="Applications in each stage before the facility is active"
        onRow={(r) => go(r.stage === "Pledge" ? "pledging" : r.stage === "Agreement & pledging" ? "proposals/agreement" : "proposals/pending")}
        label={(r) => r.stage}
        segs={(r) => [{ v: r.count - r.returned, tone: "primary" }, { v: r.returned, tone: "warn" }]}
        right={(r) => (
          <>
            { r.count ? count(r.count) : "-"}
            {r.returned ? <small>{r.returned} returned</small> : null}
          </>
        )}
        tip={(r) => [r.stage, `In stage ${r.count}`, `Returned to the maker ${r.returned}`]}
      />
      {/* <footer className="panel-summary">
        <span>
          <b>{count(total)}</b> {total === 1 ? "application" : "applications"} before the facility is active · amber = returned to the maker
        </span>
      </footer>*/}
    </Panel>
  );
}

/* ── Sanctions vs disbursed ─────────────────────────────────────────── */
const niceStep = (max, ticks = 4) => {
  const raw = max / ticks || 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
};
const wrap = (text, maxc) => {
  const lines = [];
  let cur = "";
  for (const w of text.split(" ")) {
    if (cur && `${cur} ${w}`.length > maxc) {
      lines.push(cur);
      cur = w;
    } else cur = cur ? `${cur} ${w}` : w;
  }
  lines.push(cur);
  return lines;
};
const VW = 760,
  VH = 250,
  M = { t: 22, r: 10, b: 46, l: 58 };

export function SanctionsVsDisbursed() {
  const { data } = useWorkspace();
  const [avg, setAvg] = useState(false);
  const today = localDay();
  const rows = useMemo(() => sanctionedVsDisbursed(data, today), [data, today]);
  const keys = avg ? ["sanctionedAvg", "disbursedAvg"] : ["sanctioned", "disbursed"];
  const any = rows.some((r) => r.sanctioned || r.disbursed);
  const max = Math.max(...rows.flatMap((r) => keys.map((k) => r[k])), 0);
  const step = niceStep(max);
  const top = Math.max(step, Math.ceil(max / step) * step);
  const y = (v) => VH - M.b - (v / top) * (VH - M.b - M.t);
  const band = (VW - M.l - M.r) / rows.length;
  const bw = (band * 0.8) / 2 - 2;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  return (
    <Panel
      title="Loan sanctions vs disbursed"
      action={
        <div className="op-actions">
          <div className="op-seg" role="group" aria-label="Measure">
            {[
              [false, "Total amount"],
              [true, "Average per business day"],
            ].map(([v, label]) => (
              <button key={label} type="button" className={avg === v ? "on" : ""} aria-pressed={avg === v} onClick={() => setAvg(v)}>
                {label}
              </button>
            ))}
          </div>
          <ChartLink to="loans" label="Loans" />
        </div>
      }
    >
      {!any ? (
        <Empty>No sanction or disbursement to show yet.</Empty>
      ) : (
        <div className="op-chart">
          <div className="op-legend">
            <span>
              <i style={{ background: TONE.primary }} />
              Loan sanctions
            </span>
            <span>
              <i style={{ background: TONE.second }} />
              Disbursed
            </span>
          </div>
          <svg key={String(avg)} viewBox={`0 0 ${VW} ${VH}`} role="img" aria-label={`Loan sanctions and disbursements by period, ${avg ? "average per business day" : "total amount"}`}>
            {ticks.map((t) => (
              <g key={t}>
                <line x1={M.l} x2={VW - M.r} y1={y(t)} y2={y(t)} className="op-gridline" />
                <text x={M.l - 8} y={y(t)} dy="0.35em" textAnchor="end" className="op-axis">
                  {t ? compact(t) : "0"}
                </text>
              </g>
            ))}
            {rows.map((r, i) => {
              const x0 = M.l + band * i + band * 0.1;
              const lines = wrap(r.period, Math.max(6, Math.floor(band / 7)));
              return (
                <g key={r.period}>
                  {keys.map((k, j) => {
                    const v = r[k];
                    const x = x0 + j * (bw + 4);
                    const label = v ? compact(v) : "";
                    return (
                      <g key={k}>
                        <rect className="op-col" style={{ "--i": i * 2 + j }} x={x} y={y(v)} width={bw} height={Math.max(VH - M.b - y(v), 0)} rx="2" fill={j ? TONE.second : TONE.primary} />
                        {label.length * 6 <= bw * 1.8 && (
                          <text x={x + bw / 2} y={y(v) - 4} textAnchor="middle" className="op-val op-fade" style={{ "--i": i * 2 + j }}>
                            {label}
                          </text>
                        )}
                      </g>
                    );
                  })}
                  <text x={x0 + band * 0.4} y={VH - M.b + 16} textAnchor="middle" className="op-axis op-x">
                    {lines.map((ln, li) => (
                      <tspan key={li} x={x0 + band * 0.4} dy={li ? "1.15em" : 0}>
                        {ln}
                      </tspan>
                    ))}
                  </text>
                  <rect x={M.l + band * i} y={M.t} width={band} height={VH - M.b - M.t} fill="transparent" className="op-hit" onClick={() => go("loans")}>
                    <title>
                      {[
                        r.period,
                        `Loan sanctions ${compact(r.sanctioned)} in total (${compact(r.sanctionedAvg)} a day)`,
                        `Disbursed ${compact(r.disbursed)} in total (${compact(r.disbursedAvg)} a day)`,
                        `Disbursed ${r.disbursedPct}% of sanctioned`,
                        `Business days ${r.businessDays}`,
                      ].join("\n")}
                    </title>
                  </rect>
                </g>
              );
            })}
            <line x1={M.l} x2={VW - M.r} y1={VH - M.b} y2={VH - M.b} className="op-base" />
          </svg>
        </div>
      )}
      <footer className="panel-summary">
        <span>Today on the left, the oldest period on the right · sanctions by the date SAP approved the facility, disbursed by the drawdown date</span>
      </footer>
    </Panel>
  );
}

/* ── Overdue ageing ─────────────────────────────────────────────────── */
const AGEING_TONE = ["primary", "warn", "bad", "bad", "bad"];
export function OverdueAgeing() {
  const { go } = useWorkspace();
  const [run, setRun] = useState({ loading: true, error: "", report: null });
  useEffect(() => {
    let live = true;
    getDpdReport({ keyDate: localDay(), testRun: true })
      .then((report) => live && setRun({ loading: false, error: "", report }))
      .catch((e) => live && setRun({ loading: false, error: e?.message || "The ageing report could not be read.", report: null }));
    return () => {
      live = false;
    };
  }, []);
  const ageing = useMemo(() => (run.report ? overdueAgeing(run.report.analysis.byClass) : null), [run.report]);
  return (
    <Panel title="Overdue ageing" action={<ChartLink to="reports" label="" />}>
      {run.loading && <Skeleton variant="table" rows={4} cols={3} label="Reading the ageing report from SAP" />}
      {run.error && <p className="error oa-empty">{run.error}</p>}
      {ageing &&
        (ageing.buckets.length ? (
          <BarRows
            rows={ageing.buckets}
            aria="Overdue outstanding by days past due"
            onRow={(r) => goFiltered(go, "reports/dpd", { table: "DPD report", classification: r.bucket })}
            label={(r) => r.bucket}
            segs={(r) => [{ v: r.outstanding, tone: AGEING_TONE[ageing.buckets.indexOf(r) % AGEING_TONE.length] }]}
            right={(r) => (
              <>
                {compact(r.outstanding)}
                {
                  r.accounts ? ( <small>({count(r.accounts)})</small>) : "-"
                }
              </>
            )}
            tip={(r) => [r.bucket, r.range, `Outstanding ${compact(r.outstanding)}`, `Accounts ${count(r.accounts)}`]}
          />
        ) : (
          <Empty>No overdue bands in the policy.</Empty>
        ))}
      {/* {ageing && (
        <footer className="panel-summary">
          <span>
            <b>{compact(ageing.notDue)}</b> is not yet due · as of {run.report.keyDate} · from SAP dues
          </span>
        </footer>
      )}*/}
    </Panel>
  );
}

/* ── Collateral concentration ───────────────────────────────────────── */
export function CollateralConcentration() {
  const { data, go } = useWorkspace();
  const { rows, total } = useMemo(() => collateralConcentration(data.proposals), [data.proposals]);
  return (
    <Panel title="Collateral concentration" action={<ChartLink to="collateralmaster" label="Collateral" />}>
      {!rows.length ? (
        <Empty>No sanctioned collateral to display.</Empty>
      ) : (
        <BarRows
          rows={rows}
          max={Math.max(...rows.map((r) => r.share))}
          aria="Share of pledged collateral value by security"
          onRow={(r) => goFiltered(go, "collateralmaster", { table: "Collateral master", search: r.name })}
          label={(r) => r.name}
          segs={(r) => [{ v: r.share, tone: "primary" }]}
          right={(r) => (
            <>
              {pctOf(r.share)}
              <small>{compact(r.value)}</small>
            </>
          )}
          tip={(r) => [r.name, `Share ${(r.share * 100).toFixed(1)}%`, `Collateral value ${compact(r.value)}`]}
        />
      )}
      <footer className="panel-summary">
        <span>
          Top {rows.length} securities by share of <b>{compact(total)}</b> pledged collateral
        </span>
      </footer>
    </Panel>
  );
}

/* ── Margin call watchlist ──────────────────────────────────────────── */
export function MarginWatchlist() {
  const { go } = useWorkspace();
  const facilities = useFacilities();
  const rows = useMemo(() => marginWatchlist(facilities), [facilities]);
  return (
    <Panel title="Margin call watchlist: top 10 by LTV" action={<ChartLink to="limits" label="Limit monitoring" />}>
      {!rows.length ? (
        <Empty>No facility is at or above the margin-call LTV.</Empty>
      ) : (
        <div className="op-table-wrap">
          <table className="op-table">
            <thead>
              <tr>
                <th>Account</th>
                <th>Client</th>
                <th>Outstanding</th>
                <th>LTV %</th>
                <th>Shortfall</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="clickable" onClick={() => goFiltered(go, "limits", { table: "Limit monitoring", search: r.client })} title={`Open Limit monitoring for ${r.client}`}>
                  <td>{r.account}</td>
                  <td>{r.client}</td>
                  <td>{compact(r.outstanding)}</td>
                  <td className={r.status === "Liquidation" ? "bad" : "warn"}>{r.ltv}</td>
                  <td>{r.shortfall ? compact(r.shortfall) : "—"}</td>
                  <td className={r.status === "Liquidation" ? "bad" : ""}>{r.status}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <footer className="panel-summary">
        <span>Facilities at or above the margin-call LTV · shortfall is what is outstanding beyond the collateral's max loan</span>
      </footer>
    </Panel>
  );
}
