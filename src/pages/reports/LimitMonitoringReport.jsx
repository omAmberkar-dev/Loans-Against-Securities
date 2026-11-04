/*
 * Limit Monitoring Report (Reports & audit), human 2026-11-04: each approved facility's eligible
 * collateral value before (the last daily run's, else the value at sanction) and now, side by side,
 * the change marked, and an Action for the facilities whose value fell.
 *
 *   Rows      loadLimitMonitoring (limitMonitoring/source.js): the collateral monitoring's own
 *             valuation, done when the screen opens (read only: no email, nothing stored), with
 *             SAP's sanctions for the LTV and creation date. The screen knows only the record
 *             (limitMonitoring/model.js). Refresh values again now. No Run now: the daily run
 *             keeps its own schedule (human, 2026-11-04).
 *   Rule      compareValuation (model.js): updated lower than previous → Action Required, Action
 *             enabled; equal or higher → No Action Required, disabled; a value missing → "—",
 *             disabled, with why. No two-day rule.
 *   Action    LimitActionModal.jsx, then (human, 2026-11-04):
 *               Do Prepayment             Prepayment, the facility's company code, customer and
 *                                         sanction already selected (utils/handoff.js)
 *               Pledge Extra Collateral   the facility's application form with an empty
 *                                         collateral line to add to: Edit & Resubmit when the
 *                                         checker returned it, Edit while it waits for approval.
 *                                         An approved sanction LAS cannot change opens its
 *                                         application on Applications & sanctions, saying so
 *               Authority to Sell         chosen only: not connected yet
 *             `onSelect(option, row)` replaces these when given.
 */
import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowDownRight, ArrowUpRight, Gauge, RefreshCw, ShieldCheck, TrendingDown } from "lucide-react";
import { StatusBadge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { EmptyState } from "../../components/EmptyState.jsx";
import { Loader } from "../../components/Loader.jsx";
import { Panel } from "../../components/Panel.jsx";
import { KpiCard } from "../../components/StatCard.jsx";
import { Table } from "../../components/Table.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { date, dateText, num, pctText } from "../../utils/format.js";
import { handOff } from "../../utils/handoff.js";
import { SecurityClassLink } from "../CollateralMasterPage.jsx";
import { FacilityLink } from "../loans/trm-deal/FacilityLink.jsx";
import { PartnerLink } from "../loans/trm-deal/PartnerLink.jsx";
import { LimitActionModal } from "./LimitActionModal.jsx";
import { STATUS, STATUS_LABEL, compareValuation, summarise } from "./limitMonitoring/model.js";
import { loadLimitMonitoring } from "./limitMonitoring/source.js";

const TONE = { action: "amber", none: "green" };
// None: the dash, as the other reports; a figure of 0 reads blank (human, 2026-11-03).
const amount = (v) => (v == null ? "—" : num(v));
const qty = (v) => (v == null ? "—" : Number(v).toLocaleString("en-IN", { maximumFractionDigits: 3 }));

/* The updated value with its change from the previous one: a chip with an arrow and the
   difference, red when it fell, green when it rose, "No change" when equal. */
function UpdatedValue({ r }) {
  if (r.updatedCollateralValue == null)
    return (
      <span className="lm-unvalued" title={r.note || "Not valued"}>
        —<small>Not valued</small>
      </span>
    );
  const d = r.difference;
  const dir = d == null ? "" : d < 0 ? "down" : d > 0 ? "up" : "same";
  const Arrow = dir === "down" ? ArrowDownRight : ArrowUpRight;
  return (
    <span className="lm-value">
      <span>{amount(r.updatedCollateralValue)}</span>
      {dir ? (
        <span
          className={"lm-change " + dir}
          aria-label={dir === "same" ? "No change" : `${dir === "down" ? "Down" : "Up"} by ${num(Math.abs(d))}`}
        >
          {dir === "same" ? (
            "No change"
          ) : (
            <>
              <Arrow size={12} aria-hidden="true" />
              {(d < 0 ? "−" : "+") + num(Math.abs(d))}
            </>
          )}
        </span>
      ) : null}
      {/* When FSDB priced it (human, 2026-11-04: the dates shown). */}
      {(r.valuedAt || r.updatedOn) && (
        <small className="lm-on">FSDB {r.valuedAt ? dateText(r.valuedAt) : date(r.updatedOn)}</small>
      )}
    </span>
  );
}

const columns = (onAction) => [
  {
    key: "classId",
    label: "Class ID",
    // Each class opens its collateral master record, as the other tables' numbers do (human, 2026-11-04).
    render: (r) => (
      <span className="lm-stack">
        <b className="lm-links">
          {r.classId
            ? r.classId.split(", ").map((c, i) => (
                <React.Fragment key={c}>
                  {i > 0 && ", "}
                  <SecurityClassLink securityClass={c} />
                </React.Fragment>
              ))
            : "—"}
        </b>
        {r.securityName && <small title={r.securityName}>{r.securityName}</small>}
      </span>
    ),
    export: (r) => r.classId,
  },
  {
    key: "facilityId",
    label: "Facility ID",
    // The Facility No opens SAP's facility, the customer SAP's business partner (human, 2026-11-04).
    render: (r) => (
      <span className="lm-stack">
        <b>
          <FacilityLink number={r.facilityId} companyCode={r.companyCode} />
        </b>
        {(r.customerName || r.customerNo) && (
          <small title={r.customerName}>
            {r.customerNo ? <PartnerLink partner={r.customerNo}>{r.customerName || r.customerNo}</PartnerLink> : r.customerName}
          </small>
        )}
      </span>
    ),
    export: (r) => r.facilityId,
  },
  // Not totals: a sum of collateral values across facilities answers no question here.
  {
    key: "previousCollateralValue",
    label: "Previous Collateral Value (₹)",
    numeric: true,
    total: false,
    render: (r) =>
      r.previousCollateralValue == null ? (
        <span className="lm-unvalued" title={r.note || "No earlier valuation"}>
          —<small>No earlier value</small>
        </span>
      ) : (
        <span className="lm-value">
          <span>{amount(r.previousCollateralValue)}</span>
          {/* At sanction: only the sanction's creation date, the basis is in the heading (human, 2026-11-04). */}
          <small className="lm-on">
            {r.previousBasis === "run"
              ? `Run ${date(r.previousOn)}`
              : r.createdOn
                ? date(r.createdOn)
                : "At sanction"}
          </small>
        </span>
      ),
    export: (r) => r.previousCollateralValue ?? "",
  },
  {
    key: "updatedCollateralValue",
    label: "Updated Collateral Value (₹)",
    numeric: true,
    total: false,
    render: (r) => <UpdatedValue r={r} />,
    export: (r) => r.updatedCollateralValue ?? "",
  },
  { key: "quantity", label: "Quantity", numeric: true, render: (r) => qty(r.quantity), export: (r) => r.quantity ?? "" },
  { key: "ltv", label: "LTV (%)", numeric: true, render: (r) => (r.ltv == null ? "—" : pctText(r.ltv)), export: (r) => r.ltv ?? "" },
  { key: "createdOn", label: "Creation Date", render: (r) => date(r.createdOn), export: (r) => (r.createdOn ? date(r.createdOn) : "") },
  /* The status and the Action in columns of their own (human, 2026-11-04): every row's button in
     the same place, whatever its status reads. The status is searchable, sortable and exported. */
  {
    key: "statusLabel",
    label: "Status",
    render: (r) =>
      r.status === STATUS.unknown ? (
        <span className="muted" title={r.note || "A collateral value is missing, so the change cannot be judged"}>
          —
        </span>
      ) : (
        <StatusBadge tone={TONE[r.status]}>{STATUS_LABEL[r.status]}</StatusBadge>
      ),
    export: (r) => STATUS_LABEL[r.status],
  },
  /* Enabled only when the value fell. A disabled button is also refused in the handler, so
     nothing can trigger it. */
  {
    key: "action",
    label: "Action",
    render: (r) => (
      <span className="lm-action">
        <Button
          small
          secondary={r.status !== STATUS.action}
          disabled={r.status !== STATUS.action}
          aria-label={`Action for facility ${r.facilityId}`}
          onClick={() => onAction(r)}
        >
          Action
        </Button>
      </span>
    ),
  },
];

/* The receipts that can fund a prepayment of this facility now (human, 2026-11-04: a prepayment
   is paid from a receipt's balance): approved, not cancelled or written off, with a balance
   (ZbAmt), of the facility's company code and customer, for its sanction or for none. */
const unpad = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");
export const fundingReceipts = (row, receipts = []) =>
  receipts.filter(
    (r) =>
      ["Approved", "Allocated"].includes(r.status) &&
      !r.cancelled &&
      !r.writtenOff &&
      Number(r.balance) > 0 &&
      r.companyCode === row.companyCode &&
      unpad(r.customerCode) === unpad(row.customerNo) &&
      (!unpad(r.sanctionNo) || unpad(r.sanctionNo) === unpad(row.facilityId)),
  );

/* What each option can do for this facility and this user, said under it in the pop-up. */
function availabilityOf(row, { maker, checker, proposal, receipts }) {
  const p = row.applicationId ? proposal(row.applicationId) : null;
  // The Prepayment maker screen is a maker's; a checker-only user has the approval workbench.
  const prepays = maker || !checker;
  const editable = p && (p.returned || ([10, 20, 30].includes(p.stage) && !p.approvedBy && !p.sanctionNo));
  return {
    prepayment: !prepays
      ? { disabled: true, note: "A maker raises prepayments." }
      : fundingReceipts(row, receipts).length
        ? { note: "Opens Prepayment with this facility filled in, paid from the customer's receipt balance." }
        : {
            note: "No approved receipt with a balance can fund it yet: opens Create Receipt, filled in, to record the customer's payment first.",
          },
    pledge: !maker
      ? { disabled: true, note: "A maker adds collateral to a sanction." }
      : !p
        ? { disabled: true, note: "This facility has no LAS application, so its collateral cannot be edited in LAS." }
        : editable
          ? { note: `Opens ${p.returned ? "Edit & Resubmit" : "Edit"} of application ${p.id} with a new collateral line.` }
          : (p.pendingCollateralLines || []).length
            ? { note: `Collateral added to sanction ${row.facilityId} is already waiting for TPI and the checker. Opens it.` }
            : { note: `Opens Add collateral for sanction ${row.facilityId}: saved in SAP and sent to TPI for pledging, then approved by the checker.` },
    // Kept off until the sale workflow exists (human, 2026-11-04).
    sell: { disabled: true, note: "Not available yet." },
  };
}

/* Which basis the previous values use: the last daily run's, SAP's value at sanction, or both. */
const previousText = ({ run = 0, sanction = 0 } = {}) =>
  run && sanction
    ? `the last daily run's value (${run}), else the value at sanction (${sanction})`
    : run
      ? "the last daily run's value"
      : "the value at sanction (SAP's sanction lines), as no daily run has valued them yet";

/* `load` and `onSelect` are the screen's two integration points (the data, the chosen action);
   their defaults are the monitoring run's results and the workflows above. */
export function LimitMonitoringReport({ load = loadLimitMonitoring, onSelect }) {
  const workspace = useWorkspace();
  const { data, go, maker, checker, proposal, editProposal, setModal, addCollateral } = workspace;
  const [result, setResult] = useState(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [target, setTarget] = useState(null),
    [chosen, setChosen] = useState(null),
    [reads, setReads] = useState(0);
  /* Read again on Refresh and when the sanctions change, not on every workspace poll. */
  const sanctionsKey = useMemo(() => JSON.stringify(data?.sanctions ?? null), [data]);
  useEffect(() => {
    let live = true;
    setBusy(true);
    // A Refresh (reads > 0) values again now; opening the screen takes the server's last minute's.
    load(data, { fresh: reads > 0 })
      .then(
        (r) => live && (setResult(r), setError("")),
        (e) => live && setError(e.message || String(e)),
      )
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [sanctionsKey, load, reads]);
  const rows = (result?.records || []).map((r) => ({
    ...r,
    ...compareValuation(r.previousCollateralValue, r.updatedCollateralValue),
  }));
  const counts = summarise(rows);
  const unknown = rows.filter((r) => r.status === STATUS.unknown).length;
  const openAction = (r) => {
    if (r.status !== STATUS.action) return;
    setChosen(null);
    setTarget(r);
  };
  /* The chosen option's workflow (unless the caller gives its own). */
  const workflow = (option, row) => {
    if (option.id === "prepayment") {
      // Nothing received to pay it from yet: the receipt comes first (human, 2026-11-04).
      if (!fundingReceipts(row, data?.receipts).length) {
        handOff("receipt", {
          companyCode: row.companyCode,
          sanctionNo: row.facilityId,
          customerName: row.customerName,
          amount: row.difference != null ? Math.abs(row.difference) : 0,
        });
        go("collections");
        return;
      }
      handOff("prepayment", {
        companyCode: row.companyCode,
        sanctionNo: row.facilityId,
        customerNo: row.customerNo,
        customerName: row.customerName,
        difference: row.difference,
        previous: row.previousCollateralValue,
        updated: row.updatedCollateralValue,
      });
      go("prepayment");
      return;
    }
    if (option.id === "pledge") {
      const p = row.applicationId ? proposal(row.applicationId) : null;
      if (!p) return;
      go("proposals");
      if (p.returned) editProposal(p, true, { extraLine: true });
      else if ([10, 20, 30].includes(p.stage) && !p.approvedBy && !p.sanctionNo) editProposal(p, false, { extraLine: true });
      else if ((p.pendingCollateralLines || []).length) setModal({ type: "proposal", id: p.id });
      else addCollateral(p.id);
      return;
    }
    setChosen({ option, row });
  };
  const select = (option, row) => {
    setTarget(null);
    (onSelect || workflow)(option, row);
  };
  return (
    <div className="lm">
      <header className="lm-head">
        <span className="lm-head-icon" aria-hidden="true">
          <Gauge size={22} />
        </span>
        <div className="lm-head-text">
          <h2>Limit Monitoring Report</h2>
          <p>Monitor collateral valuation changes and identify facilities requiring attention.</p>
          {result && (
            <p className="lm-meta">
              Eligible collateral value (quantity × price × LTV). Updated: FSDB's price
              {result.valuedAt ? ` at ${dateText(result.valuedAt)}` : " now"}. Previous: {previousText(result.previousBases)}.
            </p>
          )}
        </div>
        <Button secondary small onClick={() => setReads((n) => n + 1)} disabled={busy} aria-label="Refresh">
          <RefreshCw size={14} aria-hidden="true" className={busy ? "lm-spin" : undefined} />
          Refresh
        </Button>
      </header>
      {error && (
        <p className="error" role="alert">
          SAP / FSDB could not be reached, so the collateral could not be valued: {error}
        </p>
      )}
      {!result && !error ? (
        <Panel>
          <p className="lm-busy lm-valuing">
            <Loader label="Valuing collateral" /> Valuing each approved facility's collateral at today's FSDB prices…
          </p>
        </Panel>
      ) : result && !result.records.length ? (
        <Panel>
          <EmptyState compact illustration="collateral" title="No facility to monitor">
            SAP holds no approved sanction with collateral to value.
          </EmptyState>
        </Panel>
      ) : result ? (
        <>
          <div className="stats lm-stats">
            <KpiCard title="Total Facilities Monitored" value={counts.total} caption="Approved facilities valued now" icon={Gauge} tone="blue" />
            <KpiCard title="Collateral Value Decreased" value={counts.decreased} caption="Below the previous value" icon={TrendingDown} tone="red" />
            <KpiCard title="Action Required" value={counts.action} caption="Facilities to act on" icon={AlertTriangle} tone="amber" />
            <KpiCard title="No Action Required" value={counts.none} caption="Value held or rose" icon={ShieldCheck} tone="green" />
          </div>
          {result.errors?.length > 0 && (
            <p className="notice amber" role="status">
              <AlertTriangle size={16} aria-hidden="true" />
              <span>{result.errors.join(" · ")}</span>
            </p>
          )}
          {unknown > 0 && (
            <p className="notice amber lm-unvalued-note" role="status">
              <AlertTriangle size={16} aria-hidden="true" />
              <span>
                {unknown === 1 ? "1 facility has" : `${unknown} facilities have`} no comparison (FSDB could not price it now,
                or it has no earlier value), so {unknown === 1 ? "it shows" : "they show"} "—" and no action. Hover the
                value for why.
              </span>
            </p>
          )}
          {chosen && (
            <p className="notice info lm-chosen" role="status">
              {chosen.option.title} chosen for facility {chosen.row.facilityId}. This action is not
              connected yet: nothing has been recorded or sent to SAP.
            </p>
          )}
          <Panel
            title="Facilities"
            subtitle="Each approved facility's eligible collateral value before and now. Action is available where it fell."
          >
            <Table
              cols={columns(openAction)}
              rows={rows}
              name="Limit monitoring"
              layoutId="limit-monitoring"
              tableClassName="lm-table"
              initialPageSize={10}
              initialSort={[{ col: "createdOn", desc: true }]}
              emptyMessage="No facility to monitor."
            />
          </Panel>
        </>
      ) : null}
      {target && (
        <LimitActionModal
          row={target}
          availability={availabilityOf(target, { maker, checker, proposal, receipts: data?.receipts })}
          onClose={() => setTarget(null)}
          onSelect={select}
        />
      )}
    </div>
  );
}
