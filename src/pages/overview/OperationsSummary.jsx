/*
 * The Overview's headline (the LAS Operations Dashboard v2 design, human 2026-11-24): the sentence that says where
 * the book stands, typed out as it opens, and the KPI strip under it. LAS's own figures, no sample data.
 *
 * Not on the dashboard because LAS has no data for them: each figure's change against the previous day (no
 * history is kept) and "open items past SLA" (no SLA is set); the sentence says how many applications are
 * awaiting a decision instead.
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { overviewPortfolio } from "../../state/portfolioExposure.js";
import { pledgedCollateral } from "../../state/portfolioAnalytics.js";
import { MARGIN_CALL_LTV, portfolioLtv, todaysFigures } from "../../state/operationsAnalytics.js";
import { compact, localDay } from "../../utils/format.js";
import { goFiltered } from "../../utils/navFilter.js";
import { useFacilities } from "./OperationsCharts.jsx";
import "../../styles/overview-analytics.css";

const rupees = (n) => (n ? `₹${compact(n)}` : "₹0");
const plural = (n, one, many) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/* How many characters of the sentence are showing: typed one by one the first time the page opens, then always all
   of them (a refresh of the figures must not type the sentence again). */
function useTypewriter(total, perChar = 18) {
  const [n, setN] = useState(0);
  const done = useRef(false);
  useEffect(() => {
    if (done.current || reducedMotion()) {
      done.current = true;
      setN(total);
      return undefined;
    }
    if (!total) return undefined;
    const id = setInterval(() => {
      setN((x) => {
        if (x + 1 >= total) {
          clearInterval(id);
          done.current = true;
          return total;
        }
        return x + 1;
      });
    }, perChar);
    return () => clearInterval(id);
  }, [total, perChar]);
  return Math.min(n, total);
}

/* `parts`: [{ t: text, b?: true }], the bold ones being the figures. The letters not typed yet are in the line
   already (hidden), so the centred sentence keeps its place and its width while it is typed. */
export function TypedTake({ parts }) {
  const total = parts.reduce((s, p) => s + p.t.length, 0);
  const shown = useTypewriter(total);
  let left = shown;
  let placed = false;
  return (
    <div className="op-take-box">
      <p className="op-take" aria-label={parts.map((p) => p.t).join("")}>
        <span aria-hidden="true">
          {parts.map((p, i) => {
            const typed = p.t.slice(0, Math.max(0, left));
            const rest = p.t.slice(typed.length);
            left -= p.t.length;
            const caret = !placed && rest && shown < total;
            if (caret) placed = true;
            const inner = (
              <>
                {typed}
                {caret && <i className="op-caret" />}
                {rest && <span className="op-untyped">{rest}</span>}
              </>
            );
            return p.b ? <b key={i}>{inner}</b> : <React.Fragment key={i}>{inner}</React.Fragment>;
          })}
        </span>
      </p>
    </div>
  );
}

/* Same size every card: the short label on top, the figure at the bottom left. */
function Kpi({ label, value, tone = "", onClick, opens }) {
  const press = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onClick();
    }
  };
  return (
    <div
      className={`op-kpi${tone ? ` ${tone}` : ""}${onClick ? " clickable" : ""}`}
      onClick={onClick}
      title={opens ? `${label}: open ${opens}` : label}
      onKeyDown={onClick ? press : undefined}
      role={onClick ? "button" : undefined}
      tabIndex={onClick ? 0 : undefined}
    >
      <span className="op-kpi-l">{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

/* The cards drift left in one unbroken loop (the row is there twice, the copy hidden from the keyboard and screen
   readers); it stops while the pointer or the keyboard is on it. With reduced motion it stands still and the
   row is scrolled by hand. */
/* The KPI row drifts on its own, pauses under the pointer, and can be dragged (mouse or touch) to any card.
 * The row holds two copies of the cards; when the drift passes one copy it jumps back by one copy's width, so the
 * loop has no visible seam. A drag that moves the row does not also count as a click on a card. */
function KpiCarousel({ children }) {
  const ref = useRef(null);
  const drag = useRef({ on: false, x: 0, left: 0, moved: false });
  const paused = useRef(false);
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return undefined;
    let frame;
    const step = () => {
      if (!paused.current && !drag.current.on) {
        el.scrollLeft += 0.6;
        const half = el.scrollWidth / 2;
        if (el.scrollLeft >= half) el.scrollLeft -= half;
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, []);
  const down = (e) => {
    const el = ref.current;
    drag.current = { on: true, x: e.clientX, left: el.scrollLeft, moved: false };
    setDragging(true);
  };
  const move = (e) => {
    const d = drag.current;
    if (!d.on) return;
    const dx = e.clientX - d.x;
    if (Math.abs(dx) > 4) d.moved = true;
    ref.current.scrollLeft = d.left - dx;
  };
  const up = () => {
    drag.current.on = false;
    setDragging(false);
  };
  // After a drag, the click that ends it is swallowed so the card does not open its page.
  const click = (e) => {
    if (drag.current.moved) {
      e.preventDefault();
      e.stopPropagation();
      drag.current.moved = false;
    }
  };
  return (
    <div
      ref={ref}
      className={"op-carousel" + (dragging ? " dragging" : "")}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onPointerLeave={up}
      onMouseEnter={() => (paused.current = true)}
      onMouseLeave={() => (paused.current = false)}
      onFocus={() => (paused.current = true)}
      onBlur={() => (paused.current = false)}
      onClickCapture={click}
    >
      <div className="op-kpis">
        <div className="op-kpi-set">{children}</div>
        <div className="op-kpi-set" aria-hidden="true" inert>
          {children}
        </div>
      </div>
    </div>
  );
}

export function OperationsSummary() {
  const { data, go, total } = useWorkspace();
  const facilities = useFacilities();
  const portfolio = useMemo(() => overviewPortfolio(data), [data]);
  const today = localDay();
  const outstanding = total("outstanding");
  const active = data.loans.filter((l) => l.status === "Active").length;
  const margin = facilities.filter((f) => f.ltv >= MARGIN_CALL_LTV).length;
  const awaiting = data.proposals.filter((p) => [10, 20, 30].includes(p.stage)).length;
  const { disbursed, collected } = useMemo(() => todaysFigures(data, today), [data, today]);
  const pledged = pledgedCollateral(data.proposals);
  const marketValue = total("market") || pledged.value;
  const ltv = portfolioLtv(facilities);
  const sanctionedLimit = data.proposals.filter((p) => p.stage === 80).reduce((s, p) => s + (Number(p.sanction) || 0), 0);
  const utilisation = sanctionedLimit ? Math.round((outstanding / sanctionedLimit) * 10000) / 100 : null;
  const parts = [
    { t: "Outstanding portfolio is " },
    { t: rupees(outstanding), b: true },
    { t: " across " },
    { t: plural(active, "account", "accounts"), b: true },
    { t: ". " },
    { t: plural(margin, "account is", "accounts are"), b: true },
    { t: " in margin call or liquidation and " },
    { t: plural(awaiting, "application is", "applications are"), b: true },
    { t: " awaiting a decision." },
  ];
  return (
    <>
      <KpiCarousel>
        <Kpi label="Outstanding" value={rupees(outstanding)} tone="blue" onClick={() => go("loans")} opens="Loans & drawdowns" />
        <Kpi label="Collateral" value={rupees(marketValue)} tone="green" onClick={() => go("collateralmaster")} opens="Collateral master maintenance" />
        <Kpi label="LTV" value={ltv === null ? "—" : `${ltv}%`} tone={ltv !== null && ltv >= MARGIN_CALL_LTV ? "amber" : "blue"} onClick={() => go("limits")} opens="Limit monitoring" />
        <Kpi label="Active loans" value={active.toLocaleString("en-IN")} tone="navy" onClick={() => go("loans")} opens="Loans & drawdowns" />
        <Kpi label="Disbursed today" value={rupees(disbursed)} tone="blue" onClick={() => go("loans")} opens="Loans & drawdowns" />
        <Kpi label="Collected today" value={rupees(collected)} tone="green" onClick={() => go("collections")} opens="Collections" />
        <Kpi label="In margin call" value={margin.toLocaleString("en-IN")} tone={margin ? "red" : "green"} onClick={() => goFiltered(go, "limits", { table: "Limit monitoring", status: "action" })} opens="Limit monitoring, action required only" />
        <Kpi label="Utilisation" value={utilisation === null ? "—" : `${utilisation}%`} tone="blue" onClick={() => go("limits")} opens="Limit monitoring" />
        <Kpi label="Drawing power" value={rupees(portfolio.available)} tone="navy" onClick={() => go("loans")} opens="Loans & drawdowns" />
      </KpiCarousel>
      {/* <TypedTake parts={parts} />*/}
    </>
  );
}
