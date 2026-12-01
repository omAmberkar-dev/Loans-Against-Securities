/*
 * The Reports dashboards' charts (Collateral and Loan Exposure), drawn in plain SVG like the Overview's
 * (overview/OperationsCharts.jsx): a donut, a histogram, a scatter with LTV guide lines, a column chart and a
 * waterfall. Each takes LAS's own figures already computed for the page; nothing is read or stored here.
 * Hover a mark for its detail (a <title>).
 */
import React from "react";
import { compact } from "../../utils/format.js";

export const CHART_COLORS = [
  "var(--chart-1, #4f6df5)",
  "var(--chart-2, #2bb3a3)",
  "var(--chart-3, #8e7cf0)",
  "var(--chart-4, #f0a33a)",
  "var(--chart-5, #9aa5b1)",
  "var(--chart-6, #e0627a)",
];
export const TONE_COLOR = {
  ok: "var(--status-success, #2e9e5b)",
  warn: "var(--status-warning, #e0a020)",
  bad: "var(--status-error-fill, #d64545)",
  primary: CHART_COLORS[0],
  muted: CHART_COLORS[4],
};
/* Charts keep a modest size, centred in their panel, rather than stretching to the panel's full width. */
const SVG_STYLE = { width: "100%", maxWidth: 520, height: "auto", display: "block", margin: "0 auto" };
/* Centres a chart in its panel; the labels under the bars are centred on each bar. */
const Centre = ({ children }) => <div style={{ display: "flex", justifyContent: "center", width: "100%" }}>{children}</div>;
const pct = (share) => `${(share * 100).toFixed(1)}%`;

/* A legend row under a chart: swatch, label and figure. */
function Legend({ items }) {
  return (
    <ul className="dc-legend" style={{ listStyle: "none", margin: "6px auto 0", padding: 0, maxWidth: 300, fontSize: 11 }}>
      {items.map((x) => (
        <li key={x.label} style={{ display: "flex", alignItems: "center", gap: 6, padding: "2px 0" }}>
          <span style={{ width: 10, height: 10, borderRadius: 2, background: x.color, flex: "none" }} />
          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{x.label}</span>
          <b>{x.figure}</b>
        </li>
      ))}
    </ul>
  );
}

/* ── Donut: share of a whole (pie with a hole) ───────────────────────── */
export function DonutChart({ parts, centre, centreLabel, aria, onSlice, solid = false }) {
  const shown = parts.filter((p) => p.value > 0);
  const total = shown.reduce((s, p) => s + p.value, 0);
  if (!total) return null;
  // solid: a full pie (the stroke reaches the centre); otherwise a donut with its figure in the hole.
  const rho = solid ? 50 : 65;
  const sw = solid ? 100 : 30;
  const circ = 2 * Math.PI * rho;
  let acc = 0;
  return (
    <div style={{ display: "flex", flexWrap: "nowrap", gap: 60, alignItems: "center", justifyContent: "center", width: "100%", minWidth: 0, minHeight: 200 }}>
      <svg viewBox="0 0 200 200" role="img" aria-label={aria} style={{ width: solid ? 150 : 220, maxWidth: "45%", height: "auto", display: "block", flex: "none" }}>
        {shown.map((p) => {
          const len = (p.value / total) * circ;
          const off = acc;
          acc += len;
          return (
            <circle key={p.label} cx="100" cy="100" r={rho} fill="none" stroke={p.color} strokeWidth={sw} strokeDasharray={`${len} ${circ - len}`} strokeDashoffset={-off} transform="rotate(-90 100 100)" style={onSlice && p.items ? { cursor: "pointer" } : undefined} onClick={onSlice && p.items ? () => onSlice(p) : undefined}>
              <title>{`${p.label}: ${compact(p.value)} (${pct(p.value / total)})`}</title>
            </circle>
          );
        })}
        {!solid && <text x="100" y="98" textAnchor="middle" fontSize="16" fontWeight="700" fill="currentColor">{centre}</text>}
        {!solid && <text x="100" y="116" textAnchor="middle" fontSize="10" fill="currentColor" fillOpacity="0.6">{centreLabel}</text>}
      </svg>
      <div style={{ flex: "0 1 230px", minWidth: 0 }}>
        <Legend items={shown.map((p) => ({ label: p.label, color: p.color, figure: pct(p.value / total) }))} />
      </div>
    </div>
  );
}

/* ── Histogram: how many facilities fall in each band of a value ─────── */
export function Histogram({ values, edges, colorOf, aria, unit = "%", items = [], onBin }) {
  const bins = edges.slice(0, -1).map((lo, i) => ({ lo, hi: edges[i + 1], count: 0, members: [] }));
  values.forEach((v, k) => {
    const b = bins.find((x) => v >= x.lo && v < x.hi) || (v >= bins[bins.length - 1].lo ? bins[bins.length - 1] : null);
    if (b) {
      b.count += 1;
      b.members.push(items[k]);
    }
  });
  const max = Math.max(1, ...bins.map((b) => b.count));
  const W = 360;
  const H = 200;
  const left = 24;
  const bottom = 166;
  const top = 14;
  const slot = (W - left - 6) / bins.length;
  const label = (b) => (b.hi === Infinity ? `${b.lo}${unit}+` : `${b.lo}–${b.hi}${unit}`);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria} style={SVG_STYLE}>
      <line x1={left} x2={W - 6} y1={bottom} y2={bottom} stroke="currentColor" strokeOpacity="0.25" />
      {bins.map((b, i) => {
        const h = (b.count / max) * (bottom - top - 10);
        const x = left + i * slot + 4;
        return (
          <g key={i}>
            <rect
              x={x}
              y={bottom - h}
              width={slot - 8}
              height={h}
              rx="3"
              fill={colorOf(b.lo)}
              fillOpacity="0.85"
              style={onBin && b.count ? { cursor: "pointer" } : undefined}
              onClick={onBin && b.count ? () => onBin(b, label(b)) : undefined}
            >
              <title>{`${label(b)}: ${b.count} ${b.count === 1 ? "facility" : "facilities"}${onBin && b.count ? " · click to list" : ""}`}</title>
            </rect>
            <text x={x + (slot - 8) / 2} y={bottom - h - 4} textAnchor="middle" fontSize="10" fill="currentColor">{b.count || ""}</text>
            <text x={x + (slot - 8) / 2} y={bottom + 14} textAnchor="middle" fontSize="9" fill="currentColor" fillOpacity="0.7">{label(b)}</text>
          </g>
        );
      })}
    </svg>
  );
}

/* ── Scatter: each facility's collateral against what is outstanding, with LTV guide lines ── */
export function ScatterPlot({ points, lines, aria, xLabel, yLabel }) {
  const W = 360;
  const H = 230;
  const L = 52;
  const B = 190;
  const T = 10;
  const R = 350;
  const maxX = Math.max(1, ...points.map((p) => p.x)) * 1.1;
  const maxY = Math.max(1, ...points.map((p) => p.y), ...lines.map((l) => maxX * l.slope)) * 1.05;
  const sx = (x) => L + (x / maxX) * (R - L);
  const sy = (y) => B - (y / maxY) * (B - T);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria} style={SVG_STYLE}>
      <line x1={L} x2={R} y1={B} y2={B} stroke="currentColor" strokeOpacity="0.25" />
      <line x1={L} x2={L} y1={T} y2={B} stroke="currentColor" strokeOpacity="0.25" />
      <text x={(L + R) / 2} y={H - 4} textAnchor="middle" fontSize="10" fill="currentColor" fillOpacity="0.7">{xLabel}</text>
      <text x={12} y={(T + B) / 2} textAnchor="middle" fontSize="10" fill="currentColor" fillOpacity="0.7" transform={`rotate(-90 12 ${(T + B) / 2})`}>{yLabel}</text>
      {lines.map((l, i) => {
        const xEnd = Math.min(maxX, maxY / l.slope);
        return (
          <g key={l.label}>
            <line x1={sx(0)} y1={sy(0)} x2={sx(xEnd)} y2={sy(xEnd * l.slope)} stroke={l.color} strokeWidth="1.5" strokeDasharray="5 4" />
            <text x={sx(xEnd) - 4} y={sy(xEnd * l.slope) + (i ? 12 : -4)} textAnchor="end" fontSize="9" fill={l.color}>{l.label}</text>
          </g>
        );
      })}
      {points.map((p, i) => (
        <circle key={i} cx={sx(p.x)} cy={sy(p.y)} r="4" fill={p.color} fillOpacity="0.8" stroke="#fff" strokeWidth="0.8">
          <title>{p.tip}</title>
        </circle>
      ))}
    </svg>
  );
}

/* ── Line: a value per facility, left to right, against threshold lines ── */
export function LineChart({ points, thresholds, aria, yLabel, xLabel, unit = "%", onPoint }) {
  const W = 360;
  const H = 230;
  const L = 40;
  const R = 350;
  const T = 12;
  const B = 190;
  const top = Math.max(10, ...points.map((p) => p.y), ...thresholds.map((t) => t.y)) * 1.1;
  const sy = (v) => B - (v / top) * (B - T);
  const sx = (i) => (points.length <= 1 ? (L + R) / 2 : L + (i / (points.length - 1)) * (R - L));
  const path = points.map((p, i) => `${i ? "L" : "M"}${sx(i).toFixed(1)},${sy(p.y).toFixed(1)}`).join(" ");
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * top);
  return (
    <Centre>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria} style={SVG_STYLE}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={R} y1={sy(v)} y2={sy(v)} stroke="currentColor" strokeOpacity="0.1" />
            <text x={L - 5} y={sy(v) + 3} textAnchor="end" fontSize="9" fill="currentColor" fillOpacity="0.6">{`${Math.round(v)}${unit}`}</text>
          </g>
        ))}
        <text x={12} y={(T + B) / 2} textAnchor="middle" fontSize="10" fill="currentColor" fillOpacity="0.7" transform={`rotate(-90 12 ${(T + B) / 2})`}>{yLabel}</text>
        <text x={(L + R) / 2} y={H - 4} textAnchor="middle" fontSize="10" fill="currentColor" fillOpacity="0.7">{xLabel}</text>
        {thresholds.map((t) => (
          <g key={t.label}>
            <line x1={L} x2={R} y1={sy(t.y)} y2={sy(t.y)} stroke={t.color} strokeWidth="1.5" strokeDasharray="5 4" />
            <text x={R} y={sy(t.y) - 4} textAnchor="end" fontSize="9" fill={t.color}>{`${t.label} ${t.y}${unit}`}</text>
          </g>
        ))}
        {points.length > 1 && <path d={path} fill="none" stroke={CHART_COLORS[0]} strokeWidth="2" strokeLinejoin="round" />}
        {points.map((p, i) => (
          <circle key={i} cx={sx(i)} cy={sy(p.y)} r="3.5" fill={p.color} stroke="#fff" strokeWidth="0.8" style={onPoint && p.item ? { cursor: "pointer" } : undefined} onClick={onPoint && p.item ? () => onPoint(p) : undefined}>
            <title>{p.tip}</title>
          </circle>
        ))}
      </svg>
    </Centre>
  );
}

/* ── Box plot: the spread of a value (median, middle half, and the whiskers to the lowest and highest) ── */
const quantile = (sorted, p) => {
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo);
};
export function BoxPlot({ values, thresholds = [], aria, unit = "%" }) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const stats = { min: s[0], q1: quantile(s, 0.25), median: quantile(s, 0.5), q3: quantile(s, 0.75), max: s[s.length - 1] };
  const W = 360;
  const H = 150;
  const L = 24;
  const R = 340;
  const top = Math.max(10, stats.max, ...thresholds.map((t) => t.y)) * 1.1;
  const sx = (v) => L + (v / top) * (R - L);
  const mid = 70;
  const bh = 34;
  return (
    <Centre>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria} style={SVG_STYLE}>
        <line x1={L} x2={R} y1={H - 26} y2={H - 26} stroke="currentColor" strokeOpacity="0.25" />
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <text key={f} x={sx(f * top)} y={H - 12} textAnchor="middle" fontSize="9" fill="currentColor" fillOpacity="0.6">{`${Math.round(f * top)}${unit}`}</text>
        ))}
        {thresholds.map((t) => (
          <g key={t.label}>
            <line x1={sx(t.y)} x2={sx(t.y)} y1={mid - bh} y2={mid + bh} stroke={t.color} strokeWidth="1.5" strokeDasharray="5 4" />
            <text x={sx(t.y)} y={mid - bh - 5} textAnchor="middle" fontSize="9" fill={t.color}>{`${t.label} ${t.y}${unit}`}</text>
          </g>
        ))}
        {/* whiskers: lowest to highest, with end caps */}
        <line x1={sx(stats.min)} x2={sx(stats.q1)} y1={mid} y2={mid} stroke="currentColor" strokeOpacity="0.6" />
        <line x1={sx(stats.q3)} x2={sx(stats.max)} y1={mid} y2={mid} stroke="currentColor" strokeOpacity="0.6" />
        <line x1={sx(stats.min)} x2={sx(stats.min)} y1={mid - 10} y2={mid + 10} stroke="currentColor" strokeOpacity="0.6" />
        <line x1={sx(stats.max)} x2={sx(stats.max)} y1={mid - 10} y2={mid + 10} stroke="currentColor" strokeOpacity="0.6" />
        {/* the box: middle half of the facilities */}
        <rect x={sx(stats.q1)} y={mid - bh / 2} width={Math.max(2, sx(stats.q3) - sx(stats.q1))} height={bh} rx="3" fill={CHART_COLORS[0]} fillOpacity="0.35" stroke={CHART_COLORS[0]} strokeWidth="1.5">
          <title>{`Middle half: ${stats.q1.toFixed(1)}${unit} to ${stats.q3.toFixed(1)}${unit}`}</title>
        </rect>
        <line x1={sx(stats.median)} x2={sx(stats.median)} y1={mid - bh / 2} y2={mid + bh / 2} stroke={CHART_COLORS[0]} strokeWidth="2.5">
          <title>{`Median: ${stats.median.toFixed(1)}${unit}`}</title>
        </line>
        {[
          ["Lowest", stats.min, sx(stats.min), "start"],
          ["Median", stats.median, sx(stats.median), "middle"],
          ["Highest", stats.max, sx(stats.max), "end"],
        ].map(([label, v, x, anchor]) => (
          <text key={label} x={x} y={mid + bh / 2 + 16} textAnchor={anchor} fontSize="9" fill="currentColor" fillOpacity="0.8">{`${label} ${v.toFixed(1)}${unit}`}</text>
        ))}
      </svg>
    </Centre>
  );
}

/* ── Variance: how far each facility's collateral value moved, as bars either side of zero ── */
export function VarianceBars({ rows, aria }) {
  // rows: { label, pct, tip } with pct the change in %, positive or negative. Vertical columns either side of zero.
  const W = 360;
  const H = 290;
  const zero = 115; // the zero line's height
  const half = 85; // the longest column's length each way
  // The names are angled up and to the right from under each bar, so the bars stop short of the right edge to leave them room.
  const room = 80;
  const slot = (W - 12 - room) / Math.max(1, rows.length);
  const peak = Math.max(1, ...rows.map((r) => Math.abs(r.pct)));
  return (
    <Centre>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria} style={{ ...SVG_STYLE, overflow: "visible" }}>
        <line x1="6" x2={W - 6 - room} y1={zero} y2={zero} stroke="currentColor" strokeOpacity="0.35" />
        {rows.map((r, i) => {
          const x = 6 + i * slot + slot * 0.2;
          const w = slot * 0.6;
          const h = Math.max((Math.abs(r.pct) / peak) * half, 1);
          const up = r.pct >= 0;
          return (
            <g key={r.label + i}>
              <rect x={x} y={up ? zero - h : zero} width={w} height={h} rx="2" fill={up ? TONE_COLOR.ok : TONE_COLOR.bad}>
                <title>{r.tip}</title>
              </rect>
              <text x={x + w / 2} y={up ? zero - h - 4 : zero + h + 11} textAnchor="middle" fontSize="9" fill="currentColor">{`${r.pct > 0 ? "+" : ""}${r.pct.toFixed(1)}%`}</text>
              <text
                x={x + w / 2}
                y={H - 8}
                textAnchor="start"
                transform={`rotate(-35 ${x + w / 2 - 3} ${H - 8})`}
                fontSize="8"
                fill="currentColor"
                fillOpacity="0.75"
              >
                {r.label.length > 16 ? `${r.label.slice(0, 15)}…` : r.label}
              </text>
            </g>
          );
        })}
      </svg>
    </Centre>
  );
}

/* ── Column chart: one vertical bar per row ──────────────────────────── */
/* "Healthy (<45%)" → name "Healthy", range "(<45%)", the range printed under the name. */
const bandName = (label) => String(label).replace(/\s*\(.*\)\s*$/, "");
const bandRange = (label) => /\((.*)\)\s*$/.exec(String(label))?.[0] || "";
export function ColumnChart({ rows, aria, onBar }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  const W = 360;
  const H = 200;
  const bottom = 160;
  const top = 18;
  const slot = (W - 12) / Math.max(1, rows.length);
  return (
    <Centre><svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria} style={SVG_STYLE}>
      <line x1="6" x2={W - 6} y1={bottom} y2={bottom} stroke="currentColor" strokeOpacity="0.25" />
      {rows.map((r, i) => {
        const h = (r.value / max) * (bottom - top - 6);
        const x = 6 + i * slot + slot * 0.31;
        const w = slot * 0.38;
        return (
          <g key={r.label}>
            <rect x={x} y={bottom - h} width={w} height={Math.max(h, r.value ? 1 : 0)} rx="3" fill={r.color} style={onBar && r.items ? { cursor: "pointer" } : undefined} onClick={onBar && r.items ? () => onBar(r) : undefined}>
              <title>{`${r.label}: ${compact(r.value)} · ${r.sub}`}</title>
            </rect>
            <text x={x + w / 2} y={bottom - h - 4} textAnchor="middle" fontSize="10" fill="currentColor">{compact(r.value)}</text>
            <text x={x + w / 2} y={bottom + 13} textAnchor="middle" fontSize="9" fill="currentColor" fillOpacity="0.7">{bandName(r.label)}</text>
            {bandRange(r.label) && (
              <text x={x + w / 2} y={bottom + 25} textAnchor="middle" fontSize="9" fill="currentColor" fillOpacity="0.55">{bandRange(r.label)}</text>
            )}
          </g>
        );
      })}
    </svg></Centre>
  );
}

/* ── Limit bar: the sanctioned limit as one bar, split into what is outstanding and what is undrawn ── */
export function LimitBar({ total, segments, aria }) {
  const shown = segments.filter((s) => s.value > 0);
  const sum = shown.reduce((s, x) => s + x.value, 0) || 1;
  return (
    <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", gap: 14, minHeight: 200, width: "100%" }} role="img" aria-label={aria}>
      <div style={{ textAlign: "center" }}>
        <div style={{ fontSize: 22, fontWeight: 700 }}>{compact(total)}</div>
        <div style={{ fontSize: 11, opacity: 0.6 }}>sanctioned limit</div>
      </div>
      <div style={{ display: "flex", height: 26, borderRadius: 13, overflow: "hidden", background: "var(--surface-muted, rgba(0,0,0,0.06))" }}>
        {shown.map((s) => (
          <div key={s.label} title={`${s.label}: ${compact(s.value)}`} style={{ width: `${(s.value / sum) * 100}%`, background: s.color }} />
        ))}
      </div>
      <ul style={{ listStyle: "none", margin: 0, padding: 0, fontSize: 12 }}>
        {segments.map((s) => (
          <li key={s.label} style={{ display: "flex", alignItems: "center", gap: 8, padding: "3px 0" }}>
            <span style={{ width: 10, height: 10, borderRadius: 2, background: s.color, flex: "none" }} />
            <span style={{ flex: 1 }}>{s.label}</span>
            <b>{compact(s.value)}</b>
            <span style={{ width: 52, textAlign: "right", opacity: 0.7 }}>{total ? `${((s.value / total) * 100).toFixed(1)}%` : "—"}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ── Waterfall: a total, what comes off it, and what is left ─────────── */
export function Waterfall({ steps, aria }) {
  const W = 360;
  const H = 200;
  const bottom = 160;
  const top = 18;
  const peak = Math.max(1, ...steps.map((s) => s.value));
  const scale = (v) => (v / peak) * (bottom - top - 6);
  const slot = (W - 12) / steps.length;
  let running = 0;
  // Narrower than the panel, so the three bars sit close together rather than spread across it.
  return (
    <Centre><svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria} style={{ ...SVG_STYLE, maxWidth: 240 }}>
      <line x1="6" x2={W - 6} y1={bottom} y2={bottom} stroke="currentColor" strokeOpacity="0.25" />
      {steps.map((s, i) => {
        const x = 6 + i * slot + slot * 0.31;
        const w = slot * 0.38;
        let from;
        let to;
        if (s.kind === "total") {
          from = 0;
          to = s.value;
          running = s.value;
        } else {
          to = running;
          from = running - s.value;
          running = from;
        }
        const y = bottom - scale(Math.max(from, to));
        const h = Math.max(1, scale(Math.abs(to - from)));
        return (
          <g key={s.label}>
            <rect x={x} y={y} width={w} height={h} rx="3" fill={s.color}>
              <title>{`${s.label}: ${s.kind === "minus" ? "−" : ""}${compact(s.value)}`}</title>
            </rect>
            <text x={x + w / 2} y={y - 4} textAnchor="middle" fontSize="10" fill="currentColor">{`${s.kind === "minus" ? "−" : ""}${compact(s.value)}`}</text>
            <text x={x + w / 2} y={bottom + 13} textAnchor="middle" fontSize="9" fill="currentColor" fillOpacity="0.7">{s.label}</text>
          </g>
        );
      })}
    </svg></Centre>
  );
}

export { Legend };
