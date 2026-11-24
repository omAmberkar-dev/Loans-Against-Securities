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
 *   Date      the day the report is run for (human, 2026-11-14): today by default; an earlier day
 *             values the loans with FSDB's prices of that day, against the last run on or before
 *             it. A facility's alert e-mail goes only when its Action button is pressed on today's
 *             report (human, 2026-11-19), once a day per facility.
 *   Rule      limitCheck (model.js; human, 2026-11-04): the facility's Updated Max Loan Amount
 *             below its Outstanding (2026-11-19; Current LTV above the LTV allowed) → Action
 *             Required, Action enabled; equal or above → No
 *             Action Required, disabled; a value missing → "—", disabled, with why. Collateral Value
 *             Decreased still counts a fall from the previous valuation. No two-day rule.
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
import React, { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Gauge, RefreshCw, ShieldCheck, TrendingDown } from "lucide-react";
import { Button } from "../../components/Button.jsx";
import { EmptyState } from "../../components/EmptyState.jsx";
import { Panel } from "../../components/Panel.jsx";
import { KpiCard } from "../../components/StatCard.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { getCustomerDetails, getLimitMonitoringEod, limitReportRun } from "../../api/endpoints.js";
import { localDay } from "../../utils/format.js";
import { handOff } from "../../utils/handoff.js";
import { LIMIT_ACTIONS, LimitActionModal } from "./LimitActionModal.jsx";
import { parseActionTab } from "./limitMonitoring/actionLinks.js";
import { SaleRequestDialog } from "../sale/SaleRequestDialog.jsx";
import { STATUS, compareValuation, summariseFacilities } from "./limitMonitoring/model.js";
import { LimitTree, facilitiesOf } from "./LimitTree.jsx";
import { loadLimitMonitoring } from "./limitMonitoring/source.js";
import { Skeleton } from "../../components/Skeleton.jsx";

/* What today's alert of one facility needs, read here (human, 2026-11-16: the backend makes no SAP call,
   and no tab carries one for it): the facility (`row`, the one whose Action was pressed; human,
   2026-11-19: the e-mail goes on the Action button, not on opening the report), as this report values
   it while still below its sanctioned amount, and its customer's e-mail from SAP (or why it could not
   be read). The backend sends. */
async function alertsOf(records, row = null) {
  // One facility (`row`), else every facility below its sanctioned amount.
  const facilities = facilitiesOf(records).filter(
    (f) => f.status === STATUS.action && (!row || (String(f.companyCode) === String(row.companyCode) && String(f.facilityId) === String(row.facilityId))),
  );
  const customers = [...new Set(facilities.map((f) => f.customerNo).filter(Boolean))];
  const emails = {},
    emailErrors = {},
    externalIds = {};
  await Promise.all(
    customers.map((c) =>
      getCustomerDetails(c).then(
        (d) => {
          emails[c] = String(d?.email ?? "").trim();
          // The same answer's external system id: a PORTAL-<id> customer's alert is told to the portal too.
          externalIds[c] = String(d?.externalId ?? "").trim();
        },
        (e) => (emailErrors[c] = e.message || String(e)),
      ),
    ),
  );
  return { facilities, emails, emailErrors, externalIds };
}

/* Whether each facility's customer was told of its shortfall (human, 2026-11-19: no End-of-Day Alerts
   table, an icon against the facility instead): the newest alert the server keeps for it (GET
   /api/limit-monitoring/eod: the report's same-day alerts and the EOD three-day ones) → Map
   "companyCode/facilityId" → { status, at, reason, raisedOn, eod }. Unreadable: an empty Map. */
async function noticesOf() {
  const v = await getLimitMonitoringEod().catch(() => null);
  const map = new Map();
  for (const a of Array.isArray(v?.alerts) ? v.alerts : []) {
    const key = `${a.companyCode}/${a.facilityId}`;
    if (map.has(key) && String(map.get(key).raisedOn) >= String(a.raisedOn)) continue;
    const last = (a.attempts || [])[0];
    map.set(key, { status: a.status, at: last?.at || "", reason: last?.reason || last?.error || "", raisedOn: a.raisedOn, eod: a.kind !== "sameDay" });
  }
  return map;
}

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
    /* Active as soon as the facility is Action Required, as the Action button itself (human, 2026-11-17,
       for testing; the business's rule is 3 end-of-day days below in a row). */
    sell: !maker
      ? { disabled: true, note: "A maker raises a sale; a checker approves it on Sale of Securities." }
      : !row.srNo
        ? { disabled: true, note: "This facility has no SAP Request Id, so TPI's pledged lines cannot be found." }
        : { note: "Opens the sale request: the pledged lines with the units proposed to cover the shortfall. A checker approves it; then TPI changes the account holder." },
  };
}

/* `load` and `onSelect` are the screen's two integration points (the data, the chosen action);
   their defaults are the monitoring run's results and the workflows above. */

/* `standalone`: on its own sidebar page (LimitMonitoringPage.jsx), whose heading the app shell draws. */
export function LimitMonitoringReport({ load = loadLimitMonitoring, onSelect, standalone = false }) {
  const workspace = useWorkspace();
  const { data, go, maker, checker, proposal, editProposal, setModal, addCollateral } = workspace;
  const [result, setResult] = useState(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [target, setTarget] = useState(null),
    [chosen, setChosen] = useState(null),
    // Authority to Sell's request pop-up (pages/sale/SaleRequestDialog.jsx).
    [sale, setSale] = useState(null),
    [reads, setReads] = useState(0),
    [date, setDate] = useState(localDay);
  const today = localDay();
  const forToday = !date || date >= today;
  /* Read again on Refresh and when the sanctions change, not on every workspace poll. */
  const sanctionsKey = useMemo(() => JSON.stringify(data?.sanctions ?? null), [data]);
  /* Today's alert e-mail goes only when a facility's Action button is pressed (human, 2026-11-19, final:
     "Only on Action button"), for that facility, maker or checker; never on opening or refreshing the report,
     choosing an option or the e-mail's own link. The server sends each facility's once a day, so pressing
     Action again the same day sends nothing twice (mailAlert). */
  const [mail, setMail] = useState(null);
  // Each facility's notice (noticesOf), read on opening and again after every send.
  const [notices, setNotices] = useState(() => new Map());
  useEffect(() => {
    noticesOf().then(setNotices);
  }, [mail]);
  const shownFor = useRef("");
  useEffect(() => {
    let live = true;
    setBusy(true);
    // Another day's report: its rows only once valued, never the previous day's meanwhile.
    if (shownFor.current !== (forToday ? today : date)) setResult(null);
    shownFor.current = forToday ? today : date;
    // A Refresh (reads > 0) values again now; opening the screen takes the last minute's.
    load(data, { fresh: reads > 0, ...(forToday ? {} : { date }) })
      .then(
        (r) => {
          if (!live) return;
          setResult(r);
          setError("");
        },
        (e) => live && setError(e.message || String(e)),
      )
      .finally(() => live && setBusy(false));
    return () => {
      live = false;
    };
  }, [sanctionsKey, load, reads, forToday ? today : date]);
  const rows = (result?.records || []).map((r) => ({
    ...r,
    ...compareValuation(r.previousCollateralValue, r.updatedCollateralValue),
  }));
  // The cards count facilities; the rows are their collateral lines.
  const counts = summariseFacilities(rows);
  const unknown = facilitiesOf(rows).filter((f) => f.status === STATUS.unknown).length;
  /* The Action button: its facility's alert too. */
  const openAction = (r) => {
    if (r.status !== STATUS.action) return;
    setChosen(null);
    setTarget(r);
    mailAlert(r);
  };
  /* One facility's alert e-mail, whoever acts (maker or checker); it does not hold up the pop-up or the workflow.
     On a past date's report it goes with that date's figures, labelled "as of" that date (2026-11-23): the server
     sends one per facility per date. */
  const mailAlert = (row) => {
    if (!result) return;
    alertsOf(result.records, row)
      .then((p) => limitReportRun({ ...p, ...(forToday ? {} : { asOf: date }) }))
      .then(
        (m) => setMail(m),
        (e) => setMail({ error: e.message || String(e) }),
      );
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
          // The facility's fall over all its lines.
          amount: row.facilityDifference != null && row.facilityDifference < 0 ? Math.abs(row.facilityDifference) : 0,
        });
        go("collections");
        return;
      }
      handOff("prepayment", {
        companyCode: row.companyCode,
        sanctionNo: row.facilityId,
        customerNo: row.customerNo,
        customerName: row.customerName,
        difference: row.facilityDifference,
        previous: row.facilityPrevious,
        updated: row.facilityUpdated,
      });
      go("prepayment");
      return;
    }
    if (option.id === "pledge") {
      const p = row.applicationId ? proposal(row.applicationId) : null;
      if (!p) return;
      // The shortfall the added line must cover in max loan: its quantity comes from the security's LTV and live price (human, 2026-11-12).
      const shortfall = row.facilityDifference != null && row.facilityDifference < 0 ? Math.abs(row.facilityDifference) : 0;
      const application = p.returned || ([10, 20, 30].includes(p.stage) && !p.approvedBy && !p.sanctionNo);
      /* A sanction's added collateral opens over Applications' Extra collateral tab, not the
         sanctions (human, 2026-11-12); an application not yet approved is edited where it is. */
      go(application ? "proposals" : "proposals/extra");
      if (p.returned) editProposal(p, true, { extraLine: true, shortfall });
      else if (application) editProposal(p, false, { extraLine: true, shortfall });
      else if ((p.pendingCollateralLines || []).length) setModal({ type: "proposal", id: p.id });
      else addCollateral(p.id, { shortfall });
      return;
    }
    if (option.id === "sell") {
      setSale(row);
      return;
    }
    setChosen({ option, row });
  };
  /* A chosen option (from the pop-up, or the e-mail's link): its workflow only; the alert went with the Action button. */
  const select = (option, row) => {
    setTarget(null);
    (onSelect || workflow)(option, row);
  };
  /* A link from the alert e-mail (human, 2026-11-11), #limits/<action>.<company code>.<facility>
     (limitMonitoring/actionLinks.js): once the report is read, the facility's action runs as if
     chosen here, once per link. A facility no longer short, or not on the report, is said instead. */
  const linked = parseActionTab(workspace.tab);
  const followed = useRef("");
  const [linkNote, setLinkNote] = useState("");
  useEffect(() => {
    if (!linked || !result || followed.current === workspace.tab) return;
    followed.current = workspace.tab;
    const option = LIMIT_ACTIONS.find((o) => o.id === linked.id);
    const row = rows.find((r) => String(r.companyCode) === linked.companyCode && String(r.facilityId) === linked.facilityId);
    // The report stays the page; its address loses the link's action, so a reload does not run it again.
    if (!row || row.status !== STATUS.action || linked.id === "sell") go("limits");
    if (!row) return setLinkNote(`Facility ${linked.facilityId} (company code ${linked.companyCode}) from the e-mail is not on the report.`);
    if (row.status !== STATUS.action)
      return setLinkNote(`Facility ${linked.facilityId} no longer needs action: its Updated Max Loan Amount covers the Outstanding now.`);
    setLinkNote("");
    select(option, row);
  }, [result, workspace.tab]);
  /* The Key Date and Refresh: in the heading, or, on the Limit Monitoring page once there are facilities, on the same
     line as the four summary cards (human, 2026-11-24). */
  const inRow = standalone && !!result && result.records.length > 0;
  const controls = (
    <div className="lm-controls">
      <label className="field lm-date">
        <span>Key Date</span>
        <input
          className="input"
          type="date"
          value={date}
          max={today}
          onChange={(e) => setDate(e.target.value && e.target.value <= today ? e.target.value : today)}
          aria-label="Key Date"
        />
      </label>
      <Button secondary small className="lm-refresh" onClick={() => setReads((n) => n + 1)} disabled={busy} aria-label="Refresh" tip="Refresh">
        <RefreshCw size={14} aria-hidden="true" className={busy ? "lm-spin" : undefined} />
      </Button>
    </div>
  );
  return (
    <div className="lm">
      {!inRow && (
      <header className={"lm-head" + (standalone ? " standalone" : "")}>
        {!standalone && (
          <span className="lm-head-icon" aria-hidden="true">
            <Gauge size={22} />
          </span>
        )}
        <div className="lm-head-text">
          {!standalone && (
            <>
              <h2>Limit Monitoring Report</h2>
              <p>Monitor collateral valuation changes and identify facilities requiring attention.</p>
            </>
          )}
        </div>
        {controls}
      </header>
      )}
      {error && (
        <p className="error" role="alert">
          SAP / FSDB could not be reached, so the collateral could not be valued: {error}
        </p>
      )}
      {linkNote && (
        <p className="notice amber" role="status">
          <AlertTriangle size={16} aria-hidden="true" />
          <span>{linkNote}</span>
        </p>
      )}
      {/* The alert e-mail the last Action sent (human, 2026-11-19): what went, once a day per facility. */}
      {mail && (mail.error || mail.sent?.length > 0) && (
        <p className={"notice " + (mail.error || mail.sent.some((x) => x.status !== "Accepted by mail server") ? "amber" : "")} role="status">
          <AlertTriangle size={16} aria-hidden="true" />
          <span>
            {mail.error
              ? `Today's alert e-mails could not be sent: ${mail.error}`
              : `Alert e-mails: ${mail.sent.map((x) => `${x.facilityId} ${x.status}${x.reason ? ` (${x.reason})` : ""}`).join(" · ")}`}
          </span>
        </p>
      )}
      {!result && !error ? (
        <Panel>
          <Skeleton
            variant="table"
            rows={5}
            label="Valuing collateral"
            caption={`Valuing each approved facility's collateral at ${forToday ? "today's FSDB prices" : `FSDB's prices of ${date.split("-").reverse().join("-")}`}…`}
          />
        </Panel>
      ) : result && !result.records.length ? (
        <Panel>
          <EmptyState compact illustration="collateral" title="No facility to monitor">
            SAP holds no approved sanction with collateral to value.
          </EmptyState>
        </Panel>
      ) : result ? (
        <>
          <div className="lm-top">
            <div className="stats lm-stats">
              <KpiCard title="Facilities Monitored" value={counts.total} caption="Approved, valued now" icon={Gauge} tone="blue" />
              <KpiCard title="Value Decreased" value={counts.decreased} caption="Below previous value" icon={TrendingDown} tone="red" />
              <KpiCard title="Action Required" value={counts.action} caption="Max loan below sanction" icon={AlertTriangle} tone="amber" />
              <KpiCard title="No Action Required" value={counts.none} caption="Max loan covers sanction" icon={ShieldCheck} tone="green" />
            </div>
            {inRow && controls}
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
                {unknown === 1 ? "1 facility has" : `${unknown} facilities have`} no comparison (a collateral FSDB could not
                price now, or no outstanding in SAP), so {unknown === 1 ? "it shows" : "they show"} "—" and no action.
                Hover the "—" for why.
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
            subtitle="Each approved facility with its totals; open it for each security's price at creation and now. Action is available where the max loan fell."
          >
            <LimitTree rows={rows} onAction={openAction} notices={notices} />
          </Panel>
        </>
      ) : null}
      {sale && <SaleRequestDialog facility={sale} onClose={() => setSale(null)} onDone={() => setSale(null)} />}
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
