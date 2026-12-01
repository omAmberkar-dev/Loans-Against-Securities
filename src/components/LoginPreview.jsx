/*
 * The workspace preview on the sign-in screen: the portal's own components (KpiCard, Panel, Table,
 * StatusBadge and the Overview's bar rows) drawn with made-up figures, so the preview cannot drift
 * from the product. Nothing in it is real data and nothing in it can be used (inert).
 *
 * The four screens take turns every few seconds. The next screen is laid over the one leaving: it
 * rises and fades in while the old one fades and sinks out, and the sidebar's marker slides to the
 * new item, so the change reads as one movement. Under reduced motion the first screen stays.
 */
import React, { useEffect, useRef, useState } from "react";
import { Banknote, Gauge, Landmark, Layers, LayoutDashboard, FileText, ReceiptText, WalletCards } from "lucide-react";
import { KpiCard } from "./StatCard.jsx";
import { Panel } from "./Panel.jsx";
import { StatusBadge } from "./Badge.jsx";
import { Table } from "./Table.jsx";
import { BarRows } from "../pages/overview/OperationsCharts.jsx";
import { WorkspaceContext } from "../context/WorkspaceContext.jsx";
import { compact } from "../utils/format.js";

const ROTATE_MS = 6500;
const FADE_MS = 900;

/* What the table's toolbar reads from the workspace; nothing else is used here. */
const PREVIEW_WORKSPACE = { user: { role: "preview" }, go() {} };

const col = (key, label, extra = {}) => ({ key, label, ...extra });
const badge = (key) => ({ render: (r) => <StatusBadge>{r[key]}</StatusBadge> });

const BANDS = [
  { band: "Below 40%", exposure: 182000000, accounts: 14, tone: "ok" },
  { band: "40% – 60%", exposure: 264000000, accounts: 22, tone: "primary" },
  { band: "60% – 70%", exposure: 96000000, accounts: 9, tone: "warn" },
  { band: "70% and above", exposure: 31000000, accounts: 3, tone: "bad" },
];

const APPLICATIONS = [
  { id: "APP-2041", customer: "Meridian Family Office", requested: "5,00,00,000.00", stage: "Approved" },
  { id: "APP-2042", customer: "Kestrel Wealth Partners", requested: "2,50,00,000.00", stage: "In review" },
  { id: "APP-2043", customer: "Alder Holdings", requested: "1,20,00,000.00", stage: "Pending approval" },
  { id: "APP-2044", customer: "Northgate Investments", requested: "75,00,000.00", stage: "Returned" },
];

const DRAWDOWNS = [
  { id: "DD-7718", customer: "Meridian Family Office", amount: "1,50,00,000.00", on: "12 Nov 2026", status: "Approved" },
  { id: "DD-7719", customer: "Alder Holdings", amount: "40,00,000.00", on: "13 Nov 2026", status: "Pending approval" },
  { id: "DD-7720", customer: "Kestrel Wealth Partners", amount: "85,00,000.00", on: "14 Nov 2026", status: "Submitted" },
];

const COLLATERAL = [
  { id: "P-2041", security: "Reliance Industries", qty: "12,000", value: "3,41,40,000.00", status: "Pledged" },
  { id: "P-2042", security: "HDFC Bank", qty: "8,500", value: "1,39,40,000.00", status: "Pledged" },
  { id: "P-2043", security: "Axis Bluechip Fund", qty: "40,000", value: "21,80,000.00", status: "Pending" },
];

const RECEIPTS = [
  { id: "R-0932", customer: "Meridian Family Office", amount: "25,00,000.00", on: "15 Nov 2026", status: "Allocated" },
  { id: "R-0933", customer: "Alder Holdings", amount: "8,40,000.00", on: "15 Nov 2026", status: "Pending" },
  { id: "R-0934", customer: "Northgate Investments", amount: "12,00,000.00", on: "16 Nov 2026", status: "Partially Allocated" },
];

const kpis = (items) => (
  <div className={"stats" + (items.length === 3 ? " three" : "")}>
    {items.map(([title, value, caption, icon, tone]) => (
      <KpiCard key={title} title={title} value={value} caption={caption} icon={icon} tone={tone} />
    ))}
  </div>
);

const table = (name, cols, rows) => (
  <Table name={name} layoutId={"login-preview-" + name} cols={cols} rows={rows} rowKey={(r) => r.id} plain showSearch={false} grouping={false} units={false} />
);

const SCREENS = [
  {
    name: "Overview",
    icon: LayoutDashboard,
    body: () => (
      <>
        {kpis([
          ["Sanctioned limit", "573.00 Cr", "Across 48 facilities", Landmark, "blue"],
          ["Drawing power", "410.00 Cr", "From today's LTV", Gauge, "green"],
          ["Outstanding", "289.00 Cr", "Drawn and billed", Banknote, "navy"],
        ])}
        <Panel title="Collateral health: exposure by LTV band">
          <BarRows
            rows={BANDS}
            aria="Outstanding exposure by LTV band"
            label={(r) => r.band}
            segs={(r) => [{ v: r.exposure, tone: r.tone }]}
            right={(r) => (
              <>
                {compact(r.exposure)}
                <small>{r.accounts} a/c</small>
              </>
            )}
            tip={(r) => [r.band]}
          />
        </Panel>
      </>
    ),
  },
  {
    name: "Applications",
    icon: FileText,
    body: () => (
      <Panel title="Applications">
        {table(
          "Applications",
          [col("id", "Application", { link: true }), col("customer", "Customer"), col("requested", "Requested (₹)"), col("stage", "Stage", badge("stage"))],
          APPLICATIONS,
        )}
      </Panel>
    ),
  },
  {
    name: "Drawdowns",
    icon: WalletCards,
    body: () => (
      <>
        {kpis([
          ["Drawn this month", "27.50 Cr", "3 requests", Banknote, "blue"],
          ["Waiting for approval", "4.00 Cr", "1 request", Layers, "green"],
        ])}
        <Panel title="Drawdown requests">
          {table(
            "Drawdowns",
            [col("id", "Drawdown", { link: true }), col("customer", "Customer"), col("amount", "Amount (₹)"), col("on", "Requested"), col("status", "Status", badge("status"))],
            DRAWDOWNS,
          )}
        </Panel>
      </>
    ),
  },
  {
    name: "Collateral",
    icon: ReceiptText,
    body: () => (
      <>
        <Panel title="Pledged collateral">
          {table(
            "Collateral",
            [col("id", "Pledge", { link: true }), col("security", "Security"), col("qty", "Quantity"), col("value", "Value (₹)"), col("status", "Status", badge("status"))],
            COLLATERAL,
          )}
        </Panel>
        <Panel title="Receipts">
          {table(
            "Receipts",
            [col("id", "Receipt", { link: true }), col("customer", "Customer"), col("amount", "Amount (₹)"), col("on", "Received"), col("status", "Status", badge("status"))],
            RECEIPTS,
          )}
        </Panel>
      </>
    ),
  },
];

const reducedMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

export function LoginPreview() {
  const [now, setNow] = useState(0),
    [leaving, setLeaving] = useState(null);
  const clear = useRef(0);

  useEffect(() => {
    if (reducedMotion()) return undefined;
    const tick = setInterval(() => {
      setNow((current) => {
        setLeaving(current);
        clearTimeout(clear.current);
        clear.current = setTimeout(() => setLeaving(null), FADE_MS);
        return (current + 1) % SCREENS.length;
      });
    }, ROTATE_MS);
    return () => {
      clearInterval(tick);
      clearTimeout(clear.current);
    };
  }, []);

  const layer = (i, role) => {
    const Body = SCREENS[i].body;
    return (
      <div key={i} className={"lp-screen " + role}>
        <div className="lp-screen-page">
          <Body />
        </div>
      </div>
    );
  };

  return (
    <WorkspaceContext.Provider value={PREVIEW_WORKSPACE}>
      <div className="lp-preview" aria-hidden="true" inert>
        <div className="lp-preview-bar">
          <span />
          <span />
          <span />
          <em>{SCREENS[now].name}</em>
        </div>
        <div className="lp-preview-body">
          <aside className="lp-preview-side" style={{ "--at": now }}>
            <i className="lp-preview-marker" />
            {SCREENS.map(({ name, icon: Icon }, i) => (
              <b key={name} className={i === now ? "is-active" : ""}>
                <Icon size={13} /> {name}
              </b>
            ))}
          </aside>
          <div className="lp-screens">
            {leaving !== null && layer(leaving, "out")}
            {layer(now, "in")}
          </div>
        </div>
        <i className="lp-preview-progress" key={now} style={{ "--ms": ROTATE_MS + "ms" }} />
      </div>
    </WorkspaceContext.Provider>
  );
}
