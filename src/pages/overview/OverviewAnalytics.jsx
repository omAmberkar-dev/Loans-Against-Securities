/*
 * The Overview's concentration and ageing charts (human, 2026-11-17), from the workspace LAS
 * already holds; the ageing grid reads the DPD report once, as of today.
 *
 *   BorrowerConcentration    the Top 10 customers by outstanding principal
 *   CollateralConcentration  the Top 10 securities by pledged value, as DSA Central's donut
 *                            (hand-built SVG, ring + elbow leader-line labels)
 *   AgeingByProduct          outstanding principal by product and DPD bucket
 *
 * Maths lives in state/portfolioAnalytics.js; this file only draws.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { getDpdReport } from "../../api/endpoints.js";
import { Panel } from "../../components/Panel.jsx";
import { loadProductTypes } from "../loans/loanService.js";
import { PartnerLink } from "../loans/trm-deal/PartnerLink.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { donutLayout } from "../../state/donutLayout.js";
import { PENDING_COLUMN, ageingByProduct, borrowerConcentration, collateralConcentration, drawdownProducts, pendingDrawdowns } from "../../state/portfolioAnalytics.js";
import { compact, localDay } from "../../utils/format.js";
import { DRAWDOWN_PRODUCT_TYPE_CODE, productOfDrawdownType } from "../../utils/productTypes.js";
import "../../styles/overview-analytics.css";
import { Skeleton } from "../../components/Skeleton.jsx";

const pct = (share) => (share > 0 && share < 0.005 ? "<1%" : `${Math.round(share * 100)}%`);
const unpadded = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");

/* ── Borrower concentration ─────────────────────────────────────────── */
export function BorrowerConcentration() {
  const { data, customer } = useWorkspace();
  const { rows, total } = useMemo(
    () => borrowerConcentration(data.loans, data.proposals, (id) => customer(id)?.name),
    [data.loans, data.proposals, customer],
  );
  const max = rows[0]?.value || 1;
  // The customer's SAP Business Partner number (the proposal's partner), for its pop-up.
  const partnerOf = (customerId) => data.proposals.find((p) => p.customerId === customerId)?.partner || "";
  return (
    <Panel title="Borrower concentration" subtitle="Top 10 customers by outstanding">
      {!rows.length ? (
        <p className="muted oa-empty">No active loans to display.</p>
      ) : (
        <ol className="oa-bars">
          {rows.map((r) => (
            <li key={r.key} title={`${r.name}: ${compact(r.value)} · ${(r.share * 100).toFixed(1)}% of the book`}>
              <span className="oa-name">
                {/* The customer's Business Partner, as the partner pop-up shows it (PartnerLink.jsx). */}
                {partnerOf(r.key) ? <PartnerLink partner={partnerOf(r.key)}>{r.name}</PartnerLink> : r.name}
              </span>
              <span className="oa-track">
                <i style={{ width: `${(r.value / max) * 100}%` }} />
              </span>
              <b>
                {compact(r.value)}
                <small>{pct(r.share)}</small>
              </b>
            </li>
          ))}
        </ol>
      )}
      <footer className="panel-summary">
        <span>
          Top {rows.length} hold <b>{pct(rows.reduce((s, r) => s + r.share, 0))}</b> of {compact(total)} outstanding
        </span>
      </footer>
    </Panel>
  );
}

/* ── Collateral concentration: DSA Central's donut ───────────────────── */
const W = 680,
  H = 440,
  CX = 340,
  CY = 225,
  R = 100,
  HOLE = 72,
  GAP = 0.012,
  ELBOW = 22,
  REACH = 52,
  MIN_GAP = 36,
  // The label columns need the full height only when a bunch of small slices fans out; the empty bands are cropped.
  TOP = 30,
  BOTTOM = 20;
const at = (rad, t) => [CX + rad * Math.cos(t), CY + rad * Math.sin(t)];
const ring = (s, e) => {
  const [p0, q0] = at(R, s + GAP),
    [p1, q1] = at(R, e - GAP),
    [p2, q2] = at(HOLE, e - GAP),
    [p3, q3] = at(HOLE, s + GAP),
    large = e - s - 2 * GAP > Math.PI ? 1 : 0;
  return `M${p0} ${q0}A${R} ${R} 0 ${large} 1 ${p1} ${q1}L${p2} ${q2}A${HOLE} ${HOLE} 0 ${large} 0 ${p3} ${q3}Z`;
};

export function CollateralConcentration() {
  const { data } = useWorkspace();
  const { rows, total } = useMemo(() => collateralConcentration(data.proposals), [data.proposals]);
  const slices = useMemo(() => donutLayout(rows, total, { cy: CY, radius: R, elbow: ELBOW, height: H, minGap: MIN_GAP }), [rows, total]);
  return (
    <Panel title="Collateral concentration" subtitle="Top 10 securities by pledged value" className="oa-donut-card">
      {!rows.length ? (
        <p className="muted oa-empty">No sanctioned collateral to display.</p>
      ) : (
        <svg className="oa-donut" viewBox={`0 ${TOP} ${W} ${H - TOP - BOTTOM}`} role="img" aria-label="Collateral concentration by security">
          {slices.map((x) => {
            const [x0, y0] = at(R + 4, x.m),
              x1 = CX + (R + ELBOW) * Math.cos(x.m),
              x2 = CX + x.side * (R + REACH),
              // A label moved well off its slice (a bunch of small ones) is reached by a straight run
              // out to a common elbow, so the lines fan out instead of sharing one vertical.
              moved = Math.abs(x.y - x.ey) > 14,
              path = moved
                ? `${x0},${y0} ${CX + x.side * (R + ELBOW)},${x.y} ${x2},${x.y}`
                : `${x0},${y0} ${x1},${x.ey} ${x1},${x.y} ${x2},${x.y}`,
              tx = x2 + x.side * 18,
              anchor = x.side > 0 ? "start" : "end",
              name = x.r.name.length > 22 ? `${x.r.name.slice(0, 21)}…` : x.r.name;
            return (
              <g key={x.r.key} className="oa-slice" style={{ "--oa": `var(--oa-${(x.i % 10) + 1})` }}>
                <path d={rows.length === 1 ? undefined : ring(x.s, x.e)} className="oa-fill">
                  <title>{`${x.r.name}: ${(x.share * 100).toFixed(1)}% · ${compact(x.r.value)}`}</title>
                </path>
                <polyline points={path} className="oa-leader" />
                <rect x={x2 + (x.side > 0 ? 4 : -12)} y={x.y - 5} width="8" height="8" rx="2" className="oa-fill" />
                <text x={tx} y={x.y - 2} textAnchor={anchor} className="oa-label">
                  {name}
                </text>
                <text x={tx} y={x.y + 14} textAnchor={anchor} className="oa-sub">
                  {pct(x.share)} · {compact(x.r.value)}
                </text>
              </g>
            );
          })}
          {rows.length === 1 && <circle cx={CX} cy={CY} r={(R + HOLE) / 2} strokeWidth={R - HOLE} className="oa-solo" />}
          <text x={CX} y={CY - 2} textAnchor="middle" className="oa-total">
            {compact(total)}
          </text>
          <text x={CX} y={CY + 18} textAnchor="middle" className="oa-sub">
            Collateral value
          </text>
        </svg>
      )}
    </Panel>
  );
}

/* ── Ageing × product ───────────────────────────────────────────────── */
export function AgeingByProduct() {
  const { data } = useWorkspace();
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
  /* The product's name, never its three-character SAP code: LAS's own name for the three product types
     it makes drawdowns with; any other code by SAP's text for it (the TRM product type master); a
     drawdown with no product type recorded is a Term Loan (23A), as everywhere else in LAS. */
  const [types, setTypes] = useState(null);
  useEffect(() => {
    let live = true;
    loadProductTypes().then(
      (list) => live && setTypes(new Map(list.map((p) => [String(p.value ?? "").trim(), String(p.description ?? "").trim()]))),
      () => live && setTypes(new Map()),
    );
    return () => {
      live = false;
    };
  }, []);
  const labelOf = useCallback(
    (code) => (code ? productOfDrawdownType(code)?.label || types?.get(code) || "Other product" : productOfDrawdownType(DRAWDOWN_PRODUCT_TYPE_CODE)?.label || "Term Loan"),
    [types],
  );
  /* A disbursement's product: its drawdown's (by deal, else its sanction's drawdowns), else the facility's own product
     (the application's product, from the workspace), else Term Loan, LAS's default for a drawdown with no product type. */
  const { product } = useWorkspace();
  const sanctionProduct = useMemo(
    () => new Map(data.proposals.filter((p) => p.sanctionNo).map((p) => [unpadded(p.sanctionNo), product(p.productId)?.name || ""])),
    [data.proposals, product],
  );
  const productOf = useMemo(() => {
    const byDrawdown = drawdownProducts(data.requests, labelOf);
    return (deal, row) => byDrawdown(deal, row) || sanctionProduct.get(unpadded(row?.sanctionNo)) || labelOf("");
  }, [data.requests, labelOf, sanctionProduct]);
  /* Unapproved drawdowns (human, 2026-11-20: for the demo), shown or hidden by the switch. */
  const [withPending, setWithPending] = useState(true);
  const pending = useMemo(() => pendingDrawdowns(data.requests, labelOf), [data.requests, labelOf]);
  const shown = withPending ? pending : [];
  const grid = useMemo(() => (run.report ? ageingByProduct(run.report.rows, run.report.analysis.byClass, productOf, shown) : null), [run.report, productOf, withPending, pending]);
  // Current dues and overdue buckets are shaded on their own scales: a large Standard book must not wash out a small NPA.
  const pendingAt = grid ? grid.columns.indexOf(PENDING_COLUMN) : -1;
  const overdueCells = (p) => p.cells.filter((_, i) => i > 0 && i !== pendingAt);
  const max = Math.max(1, ...(grid?.products.flatMap(overdueCells) ?? []));
  const maxCurrent = Math.max(1, ...(grid?.products.map((p) => p.cells[0]) ?? []));
  const maxPending = Math.max(1, ...(grid && pendingAt >= 0 ? grid.products.map((p) => p.cells[pendingAt]) : []));
  return (
    <Panel
      title="Ageing by product"
      subtitle="Outstanding principal by product and days past due"
      action={
        <label className="oa-switch">
          <input type="checkbox" role="switch" checked={withPending} onChange={(e) => setWithPending(e.target.checked)} />
          <i aria-hidden="true" />
          Include unapproved drawdowns
        </label>
      }
    >
      {run.loading && <Skeleton variant="table" rows={4} cols={7} label="Reading the ageing report from SAP" />}
      {run.error && <p className="error oa-empty">{run.error}</p>}
      {grid && !grid.products.length && <p className="muted oa-empty">No disbursements to age.</p>}
      {grid?.products.length > 0 && (
        <div className="oa-heat-wrap">
          <table className="oa-heat">
            <thead>
              <tr>
                <th>Product</th>
                {grid.columns.map((c) => (
                  <th key={c}>{c}</th>
                ))}
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {grid.products.map((p) => (
                <tr key={p.name}>
                  <th>{p.name}</th>
                  {p.cells.map((v, i) => {
                    const scale = i === pendingAt ? maxPending : i === 0 ? maxCurrent : max;
                    const k = v ? 0.15 + 0.75 * (v / scale) : 0;
                    return (
                      <td key={i} className={`${i === pendingAt ? "pend" : i === 0 ? "ok" : "late"}${k > 0.55 ? " dark" : ""}`} style={{ "--k": k }} title={`${p.name} · ${grid.columns[i]}: ${compact(v)}`}>
                        {v ? compact(v) : ""}
                      </td>
                    );
                  })}
                  <td className="total">{compact(p.total)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th>All products</th>
                {grid.totals.map((v, i) => (
                  <td key={i}>{v ? compact(v) : ""}</td>
                ))}
                <td className="total">{compact(grid.totals.reduce((s, v) => s + v, 0))}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      {run.report && (
        <footer className="panel-summary">
          <span>
            As of {run.report.keyDate} · from SAP dues
            {pendingAt >= 0 ? ` · plus ${shown.length} unapproved ${shown.length === 1 ? "drawdown" : "drawdowns"} awaiting approval` : ""}
          </span>
        </footer>
      )}
    </Panel>
  );
}
