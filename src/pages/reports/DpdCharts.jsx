/*
 * The DPD / Ageing Report's Analysis charts (pages/reports/DpdAgeingReport.jsx), drawn as
 * plain SVG from the report's own rows and analysis, so every mark reconciles with the
 * report table and the summary cards (human, 2026-10-16: a bar chart comparing the DPD
 * buckets and a donut of the ageing distribution, in place of the overdue-by-classification
 * bars; actual report data only).
 *
 *   BucketChart    every DPD bucket (asset classification) of the policy, in its order:
 *                  outstanding principal, overdue principal and overdue interest side by
 *                  side, so the buckets compare at a glance.
 *   AgeingDonut    the share of each bucket in the report: of the outstanding principal, of
 *                  the overdue amount, or of the disbursements. The ramp darkens with age, so
 *                  the order of the buckets reads without the legend; the legend beside it
 *                  lists every bucket's figure and share (the donut's table view).
 *   CustomerChart  the customers ranked by their overdue amount (overdue principal +
 *                  overdue interest: the reference's ZPRINCIPAL + ZINTEREST), Top 3 /
 *                  5 / 10 / 15. One customer in the report: that customer's
 *                  disbursements instead, as a ranking of one says nothing.
 *
 * As in the reference: a legend entry shows or hides its series, and a bucket (column,
 * slice or donut legend entry) or a customer filters the report table to it (onPick; a
 * second click clears it).
 *
 * Each measures its own box (useWidth) and draws at that width in CSS pixels, so text is
 * never scaled and the chart follows the card as the window changes. On a phone the customer
 * chart puts each row's name above its bar, and the donut its legend under it.
 */
import React, { useLayoutEffect, useRef, useState } from "react";
import { num } from "../../utils/format.js";
// A screen reader's sentence keeps a figure of 0 ("overdue interest 0.00"): blank would leave
// it unreadable (human, 2026-11-03); what is shown on screen reads 0 as blank.
const said = (v) => num(v) || "0.00";

const FALLBACK_WIDTH = 720; // before the first measurement, and where nothing lays out (tests)
/* The customer chart's two series, stacked; the bucket chart adds the outstanding principal. */
const OVERDUE_SERIES = [
  ["principal", "Overdue principal"],
  ["interest", "Overdue interest"],
];
const BUCKET_SERIES = [["outstanding", "Outstanding principal"], ...OVERDUE_SERIES];

/* The element's content width, kept current as it resizes (or is shown, from display: none). */
function useWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => setWidth(Math.floor(el.clientWidth));
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width || FALLBACK_WIDTH];
}

/* Round axis ticks from 0 to just above max: 1, 2, 2.5 or 5 × a power of ten. */
function linearTicks(max, count = 5) {
  if (!(max > 0)) return [0, 1];
  const raw = max / count,
    p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw);
  const ticks = [];
  for (let t = 0; t < max + step / 2; t += step) ticks.push(+t.toFixed(10));
  if (ticks.at(-1) < max) ticks.push(+(ticks.at(-1) + step).toFixed(10));
  return ticks;
}
/* An axis figure: Indian grouping, decimals only as fine as the ticks need. */
const tickLabel = (v) => {
  const abs = Math.abs(v);
  const digits = abs === 0 || abs >= 100 ? 0 : abs >= 1 ? 1 : 2;
  return new Intl.NumberFormat("en-IN", { maximumFractionDigits: digits }).format(v);
};
/* Along an axis `span` px long: label every k-th tick so no two labels touch. */
const labelStep = (ticks, span) => {
  const widest = Math.max(...ticks.map((t) => tickLabel(t).length)) * 6.6 + 20;
  return Math.max(1, Math.ceil(widest / (span / Math.max(1, ticks.length - 1))));
};
/* A horizontal bar whose right end (the data end) is rounded, or square when `square`. */
function barPath(x, y, w, h, square = false, r = 4) {
  if (w <= 0 || h <= 0) return "";
  if (square) return `M${x},${y}h${w}v${h}h${-w}z`;
  r = Math.min(r, w, h / 2);
  return `M${x},${y}h${w - r}a${r},${r} 0 0 1 ${r},${r}v${h - 2 * r}a${r},${r} 0 0 1 ${-r},${r}h${r - w}z`;
}
const cut = (text, max) => (text.length > max ? text.slice(0, Math.max(1, max - 1)) + "…" : text);
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/* A column whose top end (the data end) is rounded. */
function columnPath(x, y, w, h, r = 4) {
  if (w <= 0 || h <= 0) return "";
  r = Math.min(r, w / 2, h);
  return `M${x},${y + h}v${r - h}a${r},${r} 0 0 1 ${r},${-r}h${w - 2 * r}a${r},${r} 0 0 1 ${r},${r}v${h - r}z`;
}

/* The legend: one switch per series ([key, label]), as the reference's legend items toggle theirs. */
function Legend({ series, shown, onToggle }) {
  return (
    <div className="dpd-legend" role="group" aria-label="Series">
      {series.map(([k, label]) => (
        <button key={k} type="button" aria-pressed={shown[k]} className={shown[k] ? "" : "off"} onClick={() => onToggle(k)} title={`${shown[k] ? "Hide" : "Show"} ${label}`}>
          <i className={k} aria-hidden="true" />
          {label}
        </button>
      ))}
    </div>
  );
}
/* A row of mutually exclusive choices (Top N). */
function Choice({ label, options, value, onChange }) {
  return (
    <div className="dpd-seg" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={value === v} className={value === v ? "active" : ""} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}
function ChartHead({ title, subtitle, children }) {
  return (
    <header className="dpd-chart-head">
      <div>
        <h4>{title}</h4>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {children && <div className="dpd-chart-tools">{children}</div>}
    </header>
  );
}
/* The hover / focus card: title, then label–value lines. Kept inside the chart's box:
   centred on tip.x, or at tip.left when the chart places it itself. */
function Tip({ tip, width }) {
  if (!tip) return null;
  const left = Math.max(0, Math.min(tip.left ?? tip.x - 130, width - 262));
  return (
    <div className="dpd-tip" role="status" style={{ left, top: tip.y }}>
      <strong>{tip.title}</strong>
      {tip.sub && <small>{tip.sub}</small>}
      <dl>
        {tip.lines.map(([k, v, cls]) => (
          <div key={k}>
            <dt>
              {cls && <i className={cls} aria-hidden="true" />}
              {k}
            </dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {tip.hint && <small className="dpd-tip-hint">{tip.hint}</small>}
    </div>
  );
}

/*
 * Stacked horizontal bars. `items`: [{ id, name, sub, principal, interest, aria, tip }] in
 * the order to draw, amounts in the report's currency; `unit` names it ("₹"). `shown`: which
 * series are drawn. `active` / `onPick`: the item filtering the report, and how to pick one.
 */
function StackedBars({ items, unit, label, shown, active, onPick }) {
  const [box, width] = useWidth();
  const [tip, setTip] = useState(null);
  const p0 = (it) => (shown.principal ? it.principal : 0),
    i0 = (it) => (shown.interest ? it.interest : 0);
  const total = (it) => p0(it) + i0(it);
  const max = Math.max(...items.map(total));
  const narrow = width < 520;
  const valueW = Math.round(Math.max(...items.map((it) => num(total(it)).length)) * 6.8 + 18);
  // Beside the bars, wide enough for the longest name up to 40% of the chart; above them on a phone.
  const longest = Math.max(...items.map((it) => it.name.length));
  const labelW = narrow ? 0 : Math.round(Math.max(110, Math.min(width * 0.4, longest * 6.6 + 18)));
  const m = { top: 6, right: valueW, bottom: 30, left: labelW };
  const plotW = Math.max(80, width - m.left - m.right);
  const rowH = narrow ? 54 : 44,
    barH = narrow ? 16 : 18;
  const plotH = items.length * rowH;
  const height = plotH + m.top + m.bottom;
  const ticks = linearTicks(max, Math.max(1, Math.min(6, Math.floor(plotW / 95))));
  const every = labelStep(ticks, plotW);
  const x = (v) => (v / ticks.at(-1)) * plotW;
  const nameChars = Math.max(8, Math.floor(((narrow ? width : labelW) - 14) / 6.6));
  const pick = (it) => onPick && onPick(it.id);

  const show = (it, i) => {
    const below = m.top + (i + 1) * rowH;
    const hint = onPick && (active === it.id ? "Click again to show the whole report." : "Click to filter the report to this.");
    setTip({ id: it.id, x: m.left + Math.min(plotW, x(total(it)) / 2), y: below + 170 > height ? Math.max(0, m.top + i * rowH - 170) : below, hint, ...it.tip });
  };

  return (
    <div className="dpd-chart" ref={box} onMouseLeave={() => setTip(null)}>
      <svg width={width} height={height} role="img" aria-label={label}>
        <g transform={`translate(${m.left},${m.top})`}>
          {ticks.map((t, i) => (
            <g key={t} className="dpd-grid" transform={`translate(${x(t)},0)`}>
              <line y2={plotH} />
              {i % every === 0 && (
                <text y={plotH + 17} textAnchor={narrow && i === 0 ? "start" : "middle"}>
                  {tickLabel(t)}
                </text>
              )}
            </g>
          ))}
          {items.map((it, i) => {
            const ry = i * rowH,
              by = narrow ? ry + rowH - barH - 9 : ry + (rowH - barH) / 2;
            // At least 2px, so a small but real amount is never invisible; 2px apart.
            const p = p0(it) > 0 ? Math.max(2, x(p0(it))) : 0,
              q = i0(it) > 0 ? Math.max(2, x(i0(it))) : 0;
            const qx = p ? p + 2 : 0;
            return (
              <g
                key={it.id}
                className={
                  "dpd-group" + (tip?.id === it.id ? " hot" : "") + (active === it.id ? " picked" : "") + (active && active !== it.id ? " dim" : "") + (onPick ? " pickable" : "")
                }
                tabIndex={0}
                role={onPick ? "button" : undefined}
                aria-pressed={onPick ? active === it.id : undefined}
                aria-label={it.aria}
                onMouseEnter={() => show(it, i)}
                onFocus={() => show(it, i)}
                onBlur={() => setTip(null)}
                onClick={() => pick(it)}
                onKeyDown={(e) => {
                  if (onPick && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    pick(it);
                  }
                }}
              >
                <rect className="dpd-hit" x={-m.left} y={ry} width={width} height={rowH} />
                {narrow ? (
                  <text className="dpd-ylabel" x={0} y={ry + 12} dy="0.32em">
                    {cut(it.name, nameChars - (it.sub ? 14 : 0))}
                    {it.sub && <tspan className="dpd-ylabel sub">{"   " + it.sub}</tspan>}
                  </text>
                ) : (
                  <>
                    <text className="dpd-ylabel" x={-12} y={ry + rowH / 2 - (it.sub ? 7 : 0)} textAnchor="end" dy="0.32em">
                      {cut(it.name, nameChars)}
                    </text>
                    {it.sub && (
                      <text className="dpd-ylabel sub" x={-12} y={ry + rowH / 2 + 8} textAnchor="end" dy="0.32em">
                        {cut(it.sub, nameChars + 4)}
                      </text>
                    )}
                  </>
                )}
                {p > 0 && <path className="dpd-bar principal" d={barPath(0, by, p, barH, q > 0)} />}
                {q > 0 && <path className="dpd-bar interest" d={barPath(qx, by, q, barH)} />}
                <text className="dpd-value" x={(q ? qx + q : p) + 8} y={by + barH / 2} dy="0.32em">
                  {num(total(it))}
                </text>
              </g>
            );
          })}
          <line className="dpd-baseline" x1={0} x2={0} y1={0} y2={plotH} />
        </g>
      </svg>
      <Tip tip={tip} width={width} />
      <p className="dpd-axis-note">Amounts in {unit}</p>
    </div>
  );
}

/* Which series show, switched from the legend. */
function useSeries() {
  const [shown, setShown] = useState({ principal: true, interest: true });
  return [shown, (k) => setShown((s) => ({ ...s, [k]: !s[k] }))];
}
/* How a disbursement no band covers is named (the server sends its classification as ""). */
export const UNCLASSIFIED = "Unclassified";
/* Two amounts added as the server adds them, to the paisa. */
const add = (a, b) => Math.round(((Number(a) || 0) + (Number(b) || 0)) * 100) / 100;
/* A bucket of the report's analysis.byClass, as the charts name it. */
const bucketOf = (c) => {
  const name = c.classification || UNCLASSIFIED;
  return { id: name, name, sub: c.classification ? `DPD ${c.range}` : "No band", accounts: c.accounts };
};

/*
 * Grouped columns: a group per item, a column per shown series, side by side on one axis.
 * `items`: [{ id, name, sub, accounts, aria, tip, ...amounts by series key }]; a group with
 * no disbursements is drawn (the comparison needs every bucket) but filters nothing.
 */
function GroupedColumns({ items, series, unit, label, shown, active, onPick }) {
  const [box, width] = useWidth();
  const [tip, setTip] = useState(null);
  const keys = series.map(([k]) => k).filter((k) => shown[k]);
  const max = Math.max(0, ...items.flatMap((it) => keys.map((k) => it[k])));
  const plotH = 180;
  const ticks = linearTicks(max, 4);
  const m = { top: 8, right: 6, bottom: 38, left: Math.round(Math.max(...ticks.map((t) => tickLabel(t).length)) * 6.4 + 12) };
  const plotW = Math.max(60, width - m.left - m.right);
  const band = plotW / items.length;
  const gap = 2;
  const barW = keys.length ? Math.max(4, Math.min(26, (band * 0.72 - gap * (keys.length - 1)) / keys.length)) : 0;
  const groupW = keys.length * barW + gap * Math.max(0, keys.length - 1);
  const y = (v) => plotH - (v / ticks.at(-1)) * plotH;
  const chars = Math.max(3, Math.floor((band - 4) / 6.4));
  const pickable = (it) => onPick && it.accounts > 0;

  const show = (it, i) => {
    const right = m.left + (i + 1) * band + 6;
    const hint = pickable(it) && (active === it.id ? "Click again to show the whole report." : "Click to filter the report to this.");
    setTip({ id: it.id, left: right + 240 <= width ? right : m.left + i * band - 246, y: m.top, hint, ...it.tip });
  };

  return (
    <div className="dpd-chart" ref={box} onMouseLeave={() => setTip(null)}>
      <svg width={width} height={m.top + plotH + m.bottom} role="img" aria-label={label}>
        <g transform={`translate(${m.left},${m.top})`}>
          {ticks.map((t) => (
            <g key={t} className="dpd-grid" transform={`translate(0,${y(t)})`}>
              <line x2={plotW} />
              <text x={-8} textAnchor="end" dy="0.32em">
                {tickLabel(t)}
              </text>
            </g>
          ))}
          {items.map((it, i) => {
            const x0 = i * band + (band - groupW) / 2;
            const can = pickable(it);
            return (
              <g
                key={it.id}
                className={"dpd-group" + (tip?.id === it.id ? " hot" : "") + (active === it.id ? " picked" : "") + (active && active !== it.id ? " dim" : "") + (can ? " pickable" : "")}
                tabIndex={0}
                role={can ? "button" : undefined}
                aria-pressed={can ? active === it.id : undefined}
                aria-label={it.aria}
                onMouseEnter={() => show(it, i)}
                onFocus={() => show(it, i)}
                onBlur={() => setTip(null)}
                onClick={() => can && onPick(it.id)}
                onKeyDown={(e) => {
                  if (can && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    onPick(it.id);
                  }
                }}
              >
                <rect className="dpd-hit" x={i * band} y={0} width={band} height={plotH + m.bottom - 4} rx={4} />
                {keys.map((k, j) => {
                  // At least 2px, so a small but real amount is never invisible.
                  const h = it[k] > 0 ? Math.max(2, plotH - y(it[k])) : 0;
                  return h > 0 && <path key={k} className={"dpd-bar " + k} d={columnPath(x0 + j * (barW + gap), plotH - h, barW, h)} />;
                })}
                <text className="dpd-xlabel" x={i * band + band / 2} y={plotH + 15} textAnchor="middle">
                  {cut(it.name, chars)}
                </text>
                <text className="dpd-xlabel sub" x={i * band + band / 2} y={plotH + 29} textAnchor="middle">
                  {cut(it.sub, chars + 1)}
                </text>
              </g>
            );
          })}
          <line className="dpd-baseline" x1={0} x2={plotW} y1={plotH} y2={plotH} />
        </g>
      </svg>
      <Tip tip={tip} width={width} />
      <p className="dpd-axis-note">Amounts in {unit}</p>
    </div>
  );
}

/* Every DPD bucket compared: outstanding, overdue principal and overdue interest. `byClass`: the report's analysis.byClass. */
export function BucketChart({ byClass, unit, active, onPick }) {
  const [shown, setShown] = useState({ outstanding: true, principal: true, interest: true });
  const items = byClass.map((c) => {
    const b = bucketOf(c);
    const overdue = add(c.overduePrincipal, c.interest);
    return {
      ...b,
      outstanding: c.principal,
      principal: c.overduePrincipal,
      interest: c.interest,
      aria: `${b.name}: ${plural(c.accounts, "disbursement")}, outstanding principal ${said(c.principal)}, overdue principal ${said(c.overduePrincipal)}, overdue interest ${said(c.interest)} ${unit}`,
      tip: {
        title: b.name,
        sub: `${b.sub} · ${plural(c.accounts, "disbursement")}`,
        lines: [
          [`Outstanding principal (${unit})`, num(c.principal), "outstanding"],
          [`Overdue principal (${unit})`, num(c.overduePrincipal), "principal"],
          [`Overdue interest (${unit})`, num(c.interest), "interest"],
          [`Overdue amount (${unit})`, num(overdue)],
        ],
      },
    };
  });
  const held = byClass.some((c) => c.accounts > 0);
  const anything = items.some((it) => it.outstanding + it.principal + it.interest > 0);
  return (
    <div className="dpd-chart-card">
      <ChartHead title="DPD Bucket Comparison" subtitle="Outstanding principal, overdue principal and overdue interest per DPD bucket, in the classification order" />
      {!held ? (
        <p className="panel-note dpd-chart-empty">No disbursements match the selection.</p>
      ) : !anything ? (
        <p className="panel-note dpd-chart-empty">Nothing is outstanding or overdue on the key date in any bucket.</p>
      ) : (
        <>
          <Legend series={BUCKET_SERIES} shown={shown} onToggle={(k) => setShown((s) => ({ ...s, [k]: !s[k] }))} />
          <GroupedColumns items={items} series={BUCKET_SERIES} unit={unit} label={`DPD bucket comparison, in ${unit}`} shown={shown} active={active} onPick={onPick} />
        </>
      )}
    </div>
  );
}

/* What the donut shares out: [key, button text, centre label, value of a bucket, nothing-to-show message]. */
const MEASURES = [
  ["principal", "Outstanding", (u) => `Outstanding (${u})`, (c) => c.principal, "No principal is outstanding on the key date."],
  ["overdue", "Overdue", (u) => `Overdue amount (${u})`, (c) => add(c.overduePrincipal, c.interest), "Nothing is overdue on the key date in any bucket."],
  ["accounts", "Disbursements", () => "Disbursements", (c) => c.accounts, ""],
];
/* A bucket's colour: its place on the ageing ramp (light to dark with age, the policy's
   order), so a bucket keeps its colour whatever the measure; no band is the neutral grey. */
const rampOf = (i, bands) => `color-mix(in oklab, var(--dpd-age-old) ${bands > 1 ? Math.round((i / (bands - 1)) * 100) : 100}%, var(--dpd-age-new))`;
/* A ring segment from angle a0 to a1 (radians, clockwise from the top). */
function arcPath(cx, cy, r0, r1, a0, a1) {
  const p = (r, a) => `${(cx + r * Math.sin(a)).toFixed(2)},${(cy - r * Math.cos(a)).toFixed(2)}`;
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M${p(r1, a0)}A${r1},${r1} 0 ${large} 1 ${p(r1, a1)}L${p(r0, a1)}A${r0},${r0} 0 ${large} 0 ${p(r0, a0)}Z`;
}
const share = (v, total) => (total > 0 ? `${((v / total) * 100).toFixed(1)}%` : "0.0%");

/* The ageing distribution: each bucket's share of the report, as a donut and its legend. */
export function AgeingDonut({ byClass, unit, active, onPick }) {
  const [box, width] = useWidth();
  const [measure, setMeasure] = useState("principal");
  const [hot, setHot] = useState("");
  const [, , centre, valueOf, nothing] = MEASURES.find(([k]) => k === measure);
  const fmt = (v) => (measure === "accounts" ? String(v) : num(v));
  const bands = byClass.filter((c) => c.classification).length;
  const buckets = byClass.map((c, i) => ({ ...bucketOf(c), value: valueOf(c), color: c.classification ? rampOf(i, bands) : "var(--dpd-age-none)" }));
  const total = buckets.reduce((s, b) => add(s, b.value), 0);
  const held = byClass.some((c) => c.accounts > 0);
  const size = Math.max(150, Math.min(196, width < 420 ? width : width * 0.42));
  const r1 = size / 2,
    r0 = r1 * 0.68;
  // The slices, clockwise from the top in the policy's order; one alone is a full ring.
  const shown = buckets.filter((b) => b.value > 0);
  let at = 0;
  const slices = shown.map((b) => {
    const a0 = at;
    at += (b.value / total) * 2 * Math.PI;
    return { ...b, d: arcPath(r1, r1, r0, r1, a0, shown.length === 1 ? a0 + 2 * Math.PI - 1e-4 : at) };
  });
  const focus = buckets.find((b) => b.id === hot);
  const pickable = (b) => onPick && b.accounts > 0;
  // The centre figure, sized to clear the ring (a figure in crores is fourteen characters).
  const figure = focus ? share(focus.value, total) : fmt(total);
  const figureSize = Math.min(15, Math.floor((r0 * 2 * 0.84) / (figure.length * 0.6)));

  return (
    <div className="dpd-chart-card" ref={box}>
      <ChartHead title="Ageing Distribution" subtitle="Each DPD bucket's share of the report">
        <Choice label="Share of" value={measure} onChange={setMeasure} options={MEASURES.map(([k, text]) => [k, text])} />
      </ChartHead>
      {!held ? (
        <p className="panel-note dpd-chart-empty">No disbursements match the selection.</p>
      ) : !(total > 0) ? (
        <p className="panel-note dpd-chart-empty">{nothing}</p>
      ) : (
        <div className={"dpd-donut" + (width < 420 ? " stacked" : "")}>
          <svg width={size} height={size} role="img" aria-label={`Ageing distribution by ${centre(unit).toLowerCase()}`} onMouseLeave={() => setHot("")}>
            {slices.map((s) => (
              <path
                key={s.id}
                className={"dpd-slice" + (hot === s.id ? " hot" : "") + (active === s.id ? " picked" : "") + (active && active !== s.id ? " dim" : "") + (pickable(s) ? " pickable" : "")}
                d={s.d}
                style={{ fill: s.color }}
                onMouseEnter={() => setHot(s.id)}
                onClick={() => pickable(s) && onPick(s.id)}
              />
            ))}
            <text className="dpd-donut-value" x={r1} y={r1 - 4} textAnchor="middle" style={{ fontSize: figureSize }}>
              {figure}
            </text>
            <text className="dpd-donut-label" x={r1} y={r1 + 14} textAnchor="middle">
              {focus ? cut(focus.name, 16) : centre(unit)}
            </text>
          </svg>
          <ul className="dpd-donut-legend" aria-label="Ageing distribution">
            {buckets.map((b) => (
              <li key={b.id} className={(b.value > 0 ? "" : "zero") + (active && active !== b.id ? " dim" : "")}>
                <button
                  type="button"
                  disabled={!pickable(b)}
                  aria-pressed={pickable(b) ? active === b.id : undefined}
                  title={pickable(b) ? (active === b.id ? "Click again to show the whole report" : "Filter the report to this bucket") : undefined}
                  onMouseEnter={() => setHot(b.id)}
                  onMouseLeave={() => setHot("")}
                  onFocus={() => setHot(b.id)}
                  onBlur={() => setHot("")}
                  onClick={() => onPick(b.id)}
                >
                  <i style={{ background: b.color }} aria-hidden="true" />
                  <span className="dpd-donut-name">
                    {b.name}
                    <small>{b.sub}</small>
                  </span>
                  <span className="dpd-donut-figure">{fmt(b.value)}</span>
                  <span className="dpd-donut-share">{share(b.value, total)}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

const TOPS = [3, 5, 10, 15];
/* The customers ranked by overdue amount, or one customer's disbursements. `rows`: the report's rows. */
export function CustomerChart({ rows, unit, active, onPick }) {
  const [shown, toggle] = useSeries();
  const [topN, setTopN] = useState(5);
  // One entry per customer; each row is one disbursement, so nothing is counted twice.
  const byCustomer = new Map();
  for (const r of rows) {
    const c = byCustomer.get(r.customerNo) || { customerNo: r.customerNo, name: "", accounts: [] };
    c.name ||= r.customerName;
    c.accounts.push(r);
    byCustomer.set(r.customerNo, c);
  }
  const customers = [...byCustomer.values()];
  const single = customers.length === 1 ? customers[0] : null;
  const line = (p, i) => [
    [`Overdue principal (${unit})`, num(p), "principal"],
    [`Overdue interest (${unit})`, num(i), "interest"],
    [`Overdue amount (${unit})`, num(p + i)],
  ];
  const amounts = (list) => [list.reduce((s, r) => s + (Number(r.overduePrincipal) || 0), 0), list.reduce((s, r) => s + (Number(r.interest) || 0), 0)];

  let entries, subtitle;
  if (single) {
    // One customer: its disbursements with something overdue, largest first.
    const who = single.name || `Customer No. ${single.customerNo}`;
    entries = single.accounts
      .map((r) => {
        const [p, i] = amounts([r]);
        return {
          id: r.disbursementNo,
          name: `Disbursement No. ${r.disbursementNo}`,
          sub: `${r.classification || UNCLASSIFIED} · DPD ${r.dpd}`,
          principal: p,
          interest: i,
          aria: `Disbursement No. ${r.disbursementNo}: overdue principal ${said(p)}, overdue interest ${said(i)}, overdue amount ${said(p + i)} ${unit}`,
          tip: { title: `Disbursement No. ${r.disbursementNo}`, sub: `${who} · ${r.classification || UNCLASSIFIED} · DPD ${r.dpd}`, lines: line(p, i) },
        };
      })
      .filter((e) => e.principal + e.interest > 0)
      .sort((a, b) => b.principal + b.interest - (a.principal + a.interest) || a.id.localeCompare(b.id));
    subtitle = `${who} (${single.customerNo}) · ${plural(single.accounts.length, "disbursement")} · overdue principal + overdue interest`;
  } else {
    const all = customers
      .map((c) => {
        const [p, i] = amounts(c.accounts);
        return { ...c, p, i };
      })
      .filter((c) => c.p + c.i > 0)
      .sort((a, b) => b.p + b.i - (a.p + a.i) || a.customerNo.localeCompare(b.customerNo));
    const book = all.reduce((s, c) => s + c.p + c.i, 0);
    entries = all.slice(0, topN).map((c) => {
      const name = c.name || `Customer No. ${c.customerNo}`;
      return {
        id: c.customerNo,
        name,
        sub: c.name ? c.customerNo : "",
        principal: c.p,
        interest: c.i,
        aria: `${name} (${c.customerNo}): overdue principal ${said(c.p)}, overdue interest ${said(c.i)}, overdue amount ${said(c.p + c.i)} ${unit}`,
        tip: {
          title: name,
          sub: `Customer No. ${c.customerNo} · ${plural(c.accounts.length, "disbursement")} · ${(((c.p + c.i) / book) * 100).toFixed(1)}% of the overdue amount`,
          lines: line(c.p, c.i),
        },
      };
    });
    subtitle = all.length
      ? `Customers ranked by overdue amount (overdue principal + overdue interest) · top ${Math.min(topN, all.length)} of ${plural(all.length, "customer")} with an overdue amount`
      : "Customers ranked by overdue amount (overdue principal + overdue interest)";
  }

  return (
    <div className="dpd-chart-card">
      <ChartHead title="Loan Distribution by Customer" subtitle={rows.length ? subtitle : undefined}>
        {!single && <Choice label="Customers shown" value={topN} onChange={setTopN} options={TOPS.map((n) => [n, `Top ${n}`])} />}
      </ChartHead>
      {!rows.length ? (
        <p className="panel-note dpd-chart-empty">No disbursements match the selection.</p>
      ) : !entries.length ? (
        <p className="panel-note dpd-chart-empty">
          {single ? "Nothing of this customer's is overdue on the key date." : "No customers with an overdue amount as of this key date."}
        </p>
      ) : (
        <>
          <Legend series={OVERDUE_SERIES} shown={shown} onToggle={toggle} />
          <StackedBars
            items={entries}
            unit={unit}
            label={single ? `Loan distribution of customer ${single.customerNo} by disbursement, in ${unit}` : `Loan distribution by customer, top ${entries.length}, in ${unit}`}
            shown={shown}
            active={single ? undefined : active}
            onPick={single ? undefined : onPick}
          />
        </>
      )}
    </div>
  );
}
