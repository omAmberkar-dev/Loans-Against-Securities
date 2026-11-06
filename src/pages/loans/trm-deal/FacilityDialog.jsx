/*
 * The Facility No / Sanction No pop-up (human, 2026-11-02): a sanction's TRM facility as SAP
 * holds it, and the drawdowns made on it, each opening its own deal (DealDialog.jsx). The
 * facility and its flows come from GET /api/sap/trm-facility (server/integrations/sap/
 * trm-facility.mjs), the service LAS creates it with, which carries no name texts; the
 * drawdowns from GET /api/sap/drawdowns. Read only.
 *
 * Drawn as LAS's other display pop-ups (human, 2026-11-03): a summary card, the shared tabs,
 * titled detail sections and tables. The tabs follow SAP's FTR_DISPLAY: Structure, Credit
 * Line, Other Flows (the facility's flows, e.g. 1901 Loan: Processing Fees, with SAP's
 * columns), Cash Flow (human, 2026-11-05: the facility's and its drawdowns' flows with Paid,
 * Balance and status, as the Collections cashflow shows them), Drawdowns, Status.
 */
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { AlertCircle, RefreshCw } from "lucide-react";
import { getDrawdowns, getTreasuryFlows, getTrmFacility } from "../../../api/endpoints.js";
import { FlowTable, shownFlow } from "../../collections/FlowTable.jsx";
import { Button } from "../../../components/Button.jsx";
import { Loader } from "../../../components/Loader.jsx";
import { Modal } from "../../../components/Modal.jsx";
import { CompanyCode, Partner } from "../../../components/SapName.jsx";
import { Table } from "../../../components/Table.jsx";
import { Tabs } from "../../../components/Tabs.jsx";
import { details, section } from "../../../modals/details/detailsGrid.jsx";
import { alphaOut } from "../../../utils/sapNumber.js";
import { date, isZero, num } from "../../../utils/format.js";
import { DealDialog } from "./DealDialog.jsx";
import { activeFlowsOf } from "./ftr.js";
import "./trmDeal.css";

// Blank for none or 0 (human, 2026-11-03), never "0.00 INR".
// The value only, no currency beside it (human, 2026-11-04).
const amount = (n) => (isZero(n) ? "" : num(n));
const same = (a, b) => alphaOut(a) === alphaOut(b);

/** { companyCode, facility } → SAP's facility, its other flows and the drawdowns made on it. */
export function FacilityDialog({ target, onClose }) {
  const [read, setRead] = useState(null),
    [drawdowns, setDrawdowns] = useState(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [tab, setTab] = useState("structure"),
    [deal, setDeal] = useState(null);
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    setRead(null);
    try {
      setRead(await getTrmFacility(target));
    } catch (failure) {
      setError(failure.message);
    } finally {
      setLoading(false);
    }
    // The drawdowns are a second read: one that fails leaves only their tab without rows.
    getDrawdowns().then(
      (r) =>
        setDrawdowns(
          (r.records || []).filter(
            (d) => d.companyCode === target.companyCode && same(d.sanctionNo || d.facilityNo, target.facility),
          ),
        ),
      () => setDrawdowns([]),
    );
  }, [target.companyCode, target.facility]);
  useEffect(() => {
    load();
  }, [load]);
  const f = read?.facility;
  // A facility has no calculated flows (no interest or repayment schedule): every flow it holds
  // is one FTR_DISPLAY lists on Other Flows (1901 Loan: Processing Fees), by payment date.
  const otherFlows = read?.flows ? activeFlowsOf({ _Flow: read.flows }) : null;
  const tabs = [
    ["structure", "Structure"],
    ["creditline", "Credit Line"],
    ["otherflows", `Other Flows${otherFlows ? ` (${otherFlows.length})` : ""}`],
    ["cashflow", "Cash Flow"],
    ["drawdowns", `Drawdowns${drawdowns ? ` (${drawdowns.length})` : ""}`],
    ["status", "Status"],
  ];
  return (
    <Modal
      title={f ? `Facility ${alphaOut(f.facility)}` : `Facility ${alphaOut(target.facility)}`}
      subtitle={f ? `Display Facility · ${tabs.find(([id]) => id === tab)[1].replace(/ \(\d+\)$/, "")}` : `Company code ${target.companyCode}`}
      // The deal display's width, the same on every tab (human, 2026-11-03; styles/uniform.css).
      wide="deal"
      onClose={onClose}
    >
      <div className="modal-body fac">
        {loading && (
          <p className="td-muted td-loading">
            <Loader label="Loading from SAP" />
            Loading from SAP…
          </p>
        )}
        {error && (
          <div className="td-error" role="alert">
            <AlertCircle size={16} />
            <span>{error}</span>
            <Button secondary small onClick={load}>
              <RefreshCw size={14} />
              Retry
            </Button>
          </div>
        )}
        {f && !loading && (
          <>
            {details(
              [
                ["Company Code", <CompanyCode code={f.companyCode} />],
                ["Facility", alphaOut(f.facility)],
                ["Partner", <Partner bp={f.partner} />],
                ["Product Type", f.productType],
                ["Transaction Type", f.transactionType],
                ["Credit Line", amount(f.creditLineAmount, f.currency)],
              ],
              "Facility",
            )}
            <Tabs items={tabs} active={tab} onSelect={setTab} />
            <div className="fac-panel" role="tabpanel" aria-label={tab}>
              {tab === "structure" && (
                <>
                  {/* Term and position in one compact block (human, 2026-11-05). */}
                  {details(
                    [
                      ["Contract Date", date(f.contractDate)],
                      ["Start of Term", date(f.startTerm)],
                      ["End of Term", date(f.endTerm)],
                      ["Currency", f.currency],
                      ["Valuation Class", f.valuationClass],
                      ["Portfolio", f.portfolio],
                    ],
                    "Term and position",
                  )}
                </>
              )}
              {tab === "creditline" && <CreditLine f={f} drawdowns={drawdowns} />}
              {tab === "otherflows" && <OtherFlows rows={otherFlows} error={read.flowsError} />}
              {tab === "cashflow" && (
                <FacilityCashFlow companyCode={f.companyCode || target.companyCode} facility={f.facility || target.facility} drawdowns={drawdowns} />
              )}
              {tab === "drawdowns" && <FacilityDrawdowns rows={drawdowns} currency={f.currency} onDeal={setDeal} />}
              {tab === "status" &&
                details(
                  [
                    ["Active Status", f.activeStatus],
                    ["Activity Category", f.activityCategory],
                  ],
                  "Activity",
                )}
            </div>
          </>
        )}
      </div>
      <footer className="modal-foot">
        <span className="td-muted ftr-source">From SAP's facility service: name texts SAP does not deliver are not shown.</span>
        <Button secondary onClick={onClose}>
          Close
        </Button>
      </footer>
      {deal && <DealDialog key={deal.deal} target={deal} onClose={() => setDeal(null)} />}
    </Modal>
  );
}

/* The credit line, and how much of it the approved drawdowns use. */
function CreditLine({ f, drawdowns }) {
  const drawn = (drawdowns || [])
    .filter((d) => d.status === "Approved")
    .reduce((a, d) => a + (Number(d.amount) || 0), 0);
  const free = f.creditLineAmount == null ? null : Math.round((f.creditLineAmount - drawn) * 100) / 100;
  return (
    <>
      {details(
        [
          ["Valid From", date(f.creditLineValidFrom)],
          ["Credit Line Amount", amount(f.creditLineAmount, f.currency)],
          ["Number of Credit Lines", f.creditLineCount ?? ""],
          ["Drawn (approved drawdowns)", drawdowns ? amount(drawn, f.currency) : "…"],
          ["Still Available", drawdowns ? amount(free, f.currency) : "…"],
        ],
        "Credit line and utilisation",
      )}
    </>
  );
}

/* SAP's Other Flows grid: flow type, name, direction, payment amount and currency, payment
   date, posting status and its name. */
function OtherFlows({ rows, error }) {
  if (!rows)
    return section(
      "Other Flows",
      <p className="td-muted">{error ? `The facility's flows could not be read from SAP: ${error}` : "Loading other flows…"}</p>,
    );
  return section(
    "Other Flows",
    <Table
      name="Other flows"
      plain
      showSearch={false}
      grouping={false}
      emptyMessage="No other flows on this facility."
      cols={[
        { key: "FinTransFlowType", label: "Flow Type", keep: true },
        { key: "FinTransFlowTypeName", label: "Name", keep: true },
        { key: "FinTransFlowPaytAmtDirection", label: "D.", keep: true },
        { key: "FinTransFlowPaytAmt", label: "Payment Amount", numeric: true, keep: true, render: (r) => num(r.FinTransFlowPaytAmt), export: (r) => r.FinTransFlowPaytAmt },
        { key: "FinTransFlowPaytAmtCrcy", label: "Pay. Crcy", keep: true },
        { key: "FinTransFlowPaymentDate", label: "Payment Date", keep: true, render: (r) => date(r.FinTransFlowPaymentDate), export: (r) => date(r.FinTransFlowPaymentDate) },
        { key: "FinTransFlowPostingStatus", label: "Posting Status", keep: true },
        { key: "FinTransFlowPostingStatusName", label: "Posting Status (Name)", keep: true },
      ]}
      rows={rows.map((r) => ({ ...r, id: `${r.FinancialInstrumentActivity}|${r.FinTransFlowNumber}` }))}
    />,
  );
}

/*
 * The facility's cashflow (human, 2026-11-05: "add the cashflow in the facility pop up also"):
 * its own flows (the processing fee) and every drawdown deal's, from SAP's TRM flows with what
 * approved receipts have paid (GET /api/sap/treasury-flows, one read per deal), in the
 * Collections cashflow's table: allocation order, Paid, Balance and a status tag.
 */
function FacilityCashFlow({ companyCode, facility, drawdowns }) {
  // deal → { loading } | { flows } | { error }
  const [byDeal, setByDeal] = useState({});
  const deals = useMemo(() => {
    const own = alphaOut(facility);
    const drawn = (drawdowns || []).map((d) => alphaOut(d.transactionNo)).filter(Boolean);
    return [...new Set([own, ...drawn].filter(Boolean))];
  }, [facility, drawdowns]);
  useEffect(() => {
    if (!drawdowns) return undefined;
    let live = true;
    setByDeal(Object.fromEntries(deals.map((n) => [n, { loading: true }])));
    deals.forEach((deal) =>
      getTreasuryFlows({ companyCode, deal }).then(
        ({ flows }) => live && setByDeal((m) => ({ ...m, [deal]: { flows: Array.isArray(flows) ? flows : [] } })),
        (e) => live && setByDeal((m) => ({ ...m, [deal]: { error: e.message } })),
      ),
    );
    return () => {
      live = false;
    };
  }, [deals, companyCode, drawdowns]);
  const flows = deals.flatMap((n) => (byDeal[n]?.flows || []).filter(shownFlow).map((x) => ({ ...x, drawdown: n })));
  const loading = !drawdowns || deals.some((n) => byDeal[n]?.loading);
  const errors = deals.filter((n) => byDeal[n]?.error).map((n) => `${n}: ${byDeal[n].error}`);
  return section(
    "Cash Flow",
    <FlowTable flows={flows} loading={loading} errors={errors} empty="SAP holds no cashflow for this facility or its drawdowns yet." />,
  );
}

/* The drawdowns made on the facility; each Drawdown No opens its deal. */
function FacilityDrawdowns({ rows, currency, onDeal }) {
  if (!rows)
    return (
      <p className="td-muted td-loading">
        <Loader label="Loading drawdowns" />
        Loading drawdowns…
      </p>
    );
  return section(
    "Drawdowns",
    <Table
      name="Facility drawdowns"
      plain
      showSearch={false}
      grouping={false}
      emptyMessage="No drawdown has been made on this facility yet."
      cols={[
        { key: "srNo", label: "Request ID", keep: true, render: (d) => alphaOut(d.srNo) || d.requestId || "—" },
        {
          key: "transactionNo",
          label: "Drawdown No",
          keep: true,
          render: (d) =>
            d.transactionNo ? (
              <button
                type="button"
                className="table-link"
                aria-label={`Display SAP transaction ${d.transactionNo}`}
                onClick={() => onDeal({ companyCode: d.companyCode, deal: d.transactionNo })}
              >
                {alphaOut(d.transactionNo)}
              </button>
            ) : (
              "Not assigned yet"
            ),
          export: (d) => alphaOut(d.transactionNo),
        },
        { key: "startDate", label: "Start", keep: true, render: (d) => date(d.startDate), export: (d) => date(d.startDate) },
        { key: "endDate", label: "End", keep: true, render: (d) => date(d.endDate), export: (d) => date(d.endDate) },
        { key: "amount", label: `Amount (${currency || "INR"})`, numeric: true, keep: true, render: (d) => num(d.amount), export: (d) => d.amount },
        { key: "status", label: "Status", keep: true, render: (d) => d.status || "—" },
      ]}
      rows={rows.map((d) => ({ ...d, id: d.id || d.srNo }))}
    />,
  );
}
