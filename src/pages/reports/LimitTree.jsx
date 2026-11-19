/*
 * The Limit Monitoring Report's table as a tree (human, 2026-11-04: "the collateral value is to be
 * shown per security, then a total of it, in a simple tree dropdown"): one row per facility with
 * its totals, its status and its Action, opening to one row per security with its own figures.
 *
 * Columns, in the business's order for comparison: Facility ID, Class ID, Quantity; at creation
 * (light blue): Actual Price, LTV, Total Amount, Max Loan Amount, Sanctioned Amount; now (light
 * orange): Updated Price, Updated Total Amount, Updated Max Loan Amount; Status, Action. A figure now
 * carries its change from the same figure at creation. The rule (model.js limitCheck): the Action
 * is enabled when the facility's Updated Max Loan Amount is below its Outstanding (Os Amt), i.e. its
 * Current LTV (outstanding ÷ market value × 100) is above the LTV allowed (human, 2026-11-19).
 */
import React, { useMemo, useState } from "react";
import { ArrowDownRight, ArrowUpRight, Bell, BellOff, BellRing, ChevronDown, ChevronRight, Search } from "lucide-react";
import { StatusBadge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { dateText, num, pctText } from "../../utils/format.js";
import { SecurityClassLink } from "../CollateralMasterPage.jsx";
import { FacilityLink } from "../loans/trm-deal/FacilityLink.jsx";
import { PartnerLink } from "../loans/trm-deal/PartnerLink.jsx";
import { STATUS, STATUS_LABEL, facilitiesOf } from "./limitMonitoring/model.js";

const TONE = { action: "amber", none: "green" };
// Facilities per page: every facility of a book this size on one page, its collaterals under it.
const PAGE = 25;
// None: the dash; a figure of 0 reads blank (human, 2026-11-03).
const amount = (v) => (v == null ? "—" : num(v));
const qty = (v) => (v == null ? "—" : Number(v).toLocaleString("en-IN", { maximumFractionDigits: 3 }));
const round = (v) => Math.round(v * 100) / 100;

/* A figure now with its change from the same figure at creation: red when it fell, green when it rose. */
function Change({ now, then, sub }) {
  /* `sub`: when the price was valued; shown as a tooltip on hover, not as a line under the figure. */
  if (now == null) return <span className="lm-unvalued">—</span>;
  const d = then == null ? null : round(now - then);
  const dir = d == null ? "" : d < 0 ? "down" : d > 0 ? "up" : "same";
  const Arrow = dir === "down" ? ArrowDownRight : ArrowUpRight;
  return (
    <span className="lm-value" title={sub ? `Valued on ${sub}` : undefined}>
      <span>{amount(now)}</span>
      {dir && (
        <span className={"lm-change " + dir} aria-label={dir === "same" ? "No change" : `${dir === "down" ? "Down" : "Up"} by ${num(Math.abs(d))}`}>
          {dir === "same" ? (
            "No change"
          ) : (
            <>
              <Arrow size={12} aria-hidden="true" />
              {(d < 0 ? "−" : "+") + num(Math.abs(d))}
            </>
          )}
        </span>
      )}
    </span>
  );
}

const Status = ({ status, note }) =>
  status === STATUS.unknown ? (
    <span className="muted" title={note || "A value is missing, so the change cannot be judged"}>
      —
    </span>
  ) : (
    <StatusBadge tone={TONE[status]}>{STATUS_LABEL[status]}</StatusBadge>
  );

/* Whether the customer was told of the facility's shortfall (human, 2026-11-19: "a simple icon against the
   facility which on hover shows notified"), from the alert the server keeps (LimitMonitoringReport.jsx
   noticesOf): a ringing bell once the mail server took it, a plain bell while it is owed, a struck bell
   when it was not sent or failed. The words are the tooltip. */
const stamp = (iso) =>
  iso ? new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).replace(/\//g, "-") : "";
function Notice({ n }) {
  const sent = n?.status === "Accepted by mail server",
    owed = !n || n.status === "Owed";
  const Icon = sent ? BellRing : owed ? Bell : BellOff;
  const tone = sent ? "sent" : owed ? "owed" : "failed";
  const kind = n?.eod ? "end-of-day alert" : "shortfall alert";
  const tip = !n
    ? "Customer not notified yet"
    : sent
      ? `Customer notified${n.at ? ` on ${stamp(n.at)}` : ""} (${kind})`
      : owed
        ? `Customer not notified yet: the ${kind} is waiting to be sent`
        : `Customer not notified: ${n.status}${n.reason ? ` (${n.reason})` : ""}`;
  return (
    <span className={`lm-notice ${tone}`} title={tip} aria-label={tip} role="img">
      <Icon size={14} aria-hidden="true" />
    </span>
  );
}

/* The facility is the tree's root and the collaterals its leaves (human, 2026-11-04): the root
   row names the facility and its customer, a leaf its security class. */
/* [label, numeric, text group]: "then" the values at creation (grayed text), "now" today's (bolder
   text); no column colouring, human 2026-11-19. */
const HEADS = [
  ["", false, ""],
  ["Facility ID", false, ""],
  ["Class ID", false, ""],
  ["Quantity", true, ""],
  // Each figure's old and new value side by side (human, 2026-11-19).
  ["Actual Price (₹)", true, "then"],
  ["Updated Price (₹)", true, "now"],
  ["Total Amount (₹)", true, "then"],
  ["Updated Total Amount (₹)", true, "now"],
  ["LTV (%)", true, "then"],
  ["Max Loan Amount (₹)", true, "then"],
  ["Updated Max Loan Amount (₹)", true, "now"],
  ["Sanctioned Amount (₹)", true, "then"],
  // The outstanding amount: what the Updated Max Loan Amount must cover (the rule since 2026-11-19).
  ["Os Amt (₹)", true, ""],
  // Outstanding ÷ the pledged shares' market value now × 100 (human, 2026-11-19).
  ["Current LTV (%)", true, "now"],
  ["Status", false, ""],
  ["Action", false, ""],
];
const cellClass = (i) => [HEADS[i][1] && "numeric", HEADS[i][2] && `lm-${HEADS[i][2]}`].filter(Boolean).join(" ") || undefined;

export { facilitiesOf };

const matches = (f, q) =>
  !q ||
  [f.facilityId, f.customerName, f.customerNo, f.companyCode, ...f.lines.flatMap((l) => [l.classId, l.securityName, l.isin])]
    .filter(Boolean)
    .some((v) => String(v).toLowerCase().includes(q));

/* `notices`: Map "companyCode/facilityId" → the facility's shortfall notice (Notice above). */
export function LimitTree({ rows, onAction, notices = new Map() }) {
  const facilities = useMemo(() => facilitiesOf(rows), [rows]);
  const [query, setQuery] = useState(""),
    // Every facility starts closed, its collaterals shown on a click (human, 2026-11-15).
    [opened, setOpened] = useState(() => new Set()),
    [page, setPage] = useState(0);
  const q = query.trim().toLowerCase();
  // Facilities to act on first, then the others; each group by Facility ID.
  const shown = facilities
    .filter((f) => matches(f, q))
    .sort((a, b) => (b.status === STATUS.action) - (a.status === STATUS.action) || String(a.facilityId).localeCompare(String(b.facilityId)));
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const current = Math.min(page, pages - 1);
  const visible = shown.slice(current * PAGE, (current + 1) * PAGE);
  const toggle = (key) =>
    setOpened((old) => {
      const next = new Set(old);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const allOpen = visible.length > 0 && visible.every((f) => opened.has(f.key));
  return (
    <div className="lm-tree">
      <div className="lm-tree-tools">
        <div className="search">
          <Search size={15} aria-hidden="true" />
          <input
            className="input"
            type="search"
            placeholder="Search facility, customer, class or ISIN…"
            aria-label="Search the limit monitoring report"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(0);
            }}
          />
        </div>
        <span className="table-count">
          {shown.length} facilit{shown.length === 1 ? "y" : "ies"} · {shown.reduce((t, f) => t + f.lines.length, 0)} collaterals
        </span>
        <button
          type="button"
          className="text-button"
          onClick={() => setOpened(allOpen ? new Set() : new Set(visible.map((f) => f.key)))}
        >
          {allOpen ? "Collapse all" : "Expand all"}
        </button>
      </div>
      <div className="table-wrap lm-tree-wrap">
        <table aria-label="Limit monitoring" className="lm-table">
          <thead>
            <tr>
              {HEADS.map(([label], i) => (
                <th key={i} className={cellClass(i)} aria-label={label || "Open"}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 && (
              <tr>
                <td colSpan={HEADS.length} className="lm-tree-empty">
                  {facilities.length ? "No facility matches the search." : "No facility to monitor."}
                </td>
              </tr>
            )}
            {visible.map((f) => {
              const open = opened.has(f.key);
              return (
                <React.Fragment key={f.key}>
                  <tr className="lm-facility" data-facility={f.facilityId}>
                    <td className="lm-toggle">
                      <button
                        type="button"
                        className="icon-button"
                        aria-expanded={open}
                        aria-label={`${open ? "Hide" : "Show"} the collaterals of facility ${f.facilityId}`}
                        onClick={() => toggle(f.key)}
                      >
                        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                      </button>
                    </td>
                    {/* The root: the facility, its customer and how many collaterals it holds (one
                        column, so the table fits the screen without a sideways scroll). */}
                    <td>
                      <span className="lm-stack">
                        <b>
                          <FacilityLink number={f.facilityId} companyCode={f.companyCode} />
                          <span className="lm-count">
                            {" "}
                            · {f.lines.length} collateral{f.lines.length === 1 ? "" : "s"}
                          </span>
                        </b>
                        <small className="lm-customer" title={[f.customerName, f.customerNo, f.companyCode && `Company ${f.companyCode}`].filter(Boolean).join(" · ")}>
                          {f.customerNo ? <PartnerLink partner={f.customerNo}>{f.customerName || f.customerNo}</PartnerLink> : f.customerName || "—"}
                        </small>
                      </span>
                    </td>
                    <td />
                    <td className={cellClass(3)} />
                    <td className={cellClass(4)} />
                    <td className={cellClass(5)} />
                    <td className={cellClass(6)}>
                      <b>{amount(f.totalAtCreation)}</b>
                    </td>
                    <td className={cellClass(7) + " lm-total"}>
                      <Change now={f.totalNow} then={f.totalAtCreation} />
                    </td>
                    <td className={cellClass(8)}>{f.ltv == null ? "—" : pctText(f.ltv)}</td>
                    <td className={cellClass(9)}>
                      <b>{amount(f.maxLoanAtCreation)}</b>
                    </td>
                    <td className={cellClass(10) + " lm-total"}>
                      <Change now={f.maxLoanNow} then={f.maxLoanAtCreation} />
                    </td>
                    {/* The sanction's amount (SAP's T001), shown. */}
                    <td className={cellClass(11)}>
                      <b>{amount(f.sanctionAmount)}</b>
                    </td>
                    {/* The outstanding: what the updated max loan must cover. */}
                    <td className={cellClass(12)}>
                      <b>{amount(f.outstanding)}</b>
                    </td>
                    {/* Red above the LTV allowed (the facility's blended LTV at creation). */}
                    <td className={cellClass(13)} title="Outstanding ÷ current market value of the pledged shares × 100">
                      {f.currentLtv == null ? (
                        "—"
                      ) : (
                        <b className={f.ltv != null && f.currentLtv > f.ltv ? "lm-ltv-over" : undefined}>{pctText(f.currentLtv)}</b>
                      )}
                    </td>
                    <td>
                      <span className="lm-value lm-status">
                        <span className="lm-status-line">
                          <Status status={f.status} note={f.note} />
                          {f.status === STATUS.action && <Notice n={notices.get(`${f.companyCode}/${f.facilityId}`)} />}
                        </span>
                        {f.status === STATUS.action && <small className="lm-short">Short by {num(f.shortfall)}</small>}
                      </span>
                    </td>
                    {/* Enabled only when the updated max loan is below the outstanding; the handler refuses otherwise too. */}
                    <td className="lm-action">
                      <Button
                        small
                        secondary={f.status !== STATUS.action}
                        disabled={f.status !== STATUS.action}
                        aria-label={`Action for facility ${f.facilityId}`}
                        onClick={() => onAction(f)}
                      >
                        Action
                      </Button>
                    </td>
                  </tr>
                  {open &&
                    f.lines.map((l, i) => (
                      <tr key={l.id} className={"lm-line" + (i === f.lines.length - 1 ? " last" : "")} data-line={l.classId}>
                        <td className="lm-branch" aria-hidden="true" />
                        {/* A leaf: one collateral of the facility, its security class and ISIN. */}
                        <td>
                          <span className="lm-line-name">
                            <span className="muted">Collateral {i + 1}</span>
                            {l.securityName && <small title={l.securityName}>{l.securityName}</small>}
                          </span>
                        </td>
                        <td>
                          <span className="lm-stack">
                            <b>{l.classId ? <SecurityClassLink securityClass={l.classId} /> : "—"}</b>
                            <small title={[l.securityName, l.isin].filter(Boolean).join(" · ")}>{l.isin}</small>
                          </span>
                        </td>
                        <td className={cellClass(3)}>{qty(l.quantity)}</td>
                        <td className={cellClass(4)}>
                          {l.actualPrice == null ? (
                            <span className="lm-unvalued" title={l.note || "No value at creation"}>
                              —
                            </span>
                          ) : (
                            amount(l.actualPrice)
                          )}
                        </td>
                        <td className={cellClass(5)}>
                          {l.updatedPrice == null ? (
                            <span className="lm-unvalued" title={l.note || "Not valued"}>
                              —<small>Not valued</small>
                            </span>
                          ) : (
                            <Change now={l.updatedPrice} then={l.actualPrice} sub={l.valuedAt ? dateText(l.valuedAt) : ""} />
                          )}
                        </td>
                        <td className={cellClass(6)}>{amount(l.totalAtCreation)}</td>
                        <td className={cellClass(7)}>
                          <Change now={l.totalNow} then={l.totalAtCreation} />
                        </td>
                        <td className={cellClass(8)}>{l.ltv == null ? "—" : pctText(l.ltv)}</td>
                        <td className={cellClass(9)}>{amount(l.maxLoanAtCreation)}</td>
                        <td className={cellClass(10)}>
                          <Change now={l.maxLoanNow} then={l.maxLoanAtCreation} />
                        </td>
                        {/* The sanctioned amount, outstanding and current LTV are the facility's, not a collateral's. */}
                        <td className={cellClass(11)} />
                        <td className={cellClass(12)} />
                        <td className={cellClass(13)} />
                        <td />
                        <td />
                      </tr>
                    ))}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <footer className="table-footer lm-tree-pages">
          <span>
            Page {current + 1} of {pages}
          </span>
          <Button secondary small disabled={current === 0} onClick={() => setPage(current - 1)}>
            Previous
          </Button>
          <Button secondary small disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>
            Next
          </Button>
        </footer>
      )}
    </div>
  );
}
