/*
 * The Facility No / Sanction No pop-up (human, 2026-11-02): a sanction's TRM facility as SAP
 * holds it, in the same frame as the Drawdown No pop-up (DealDialog.jsx), and the drawdowns
 * made on it, each opening its own deal. The facility comes from GET /api/sap/trm-facility
 * (server/integrations/sap/trm-facility.mjs), the service LAS creates it with, which carries
 * no name texts; the drawdowns from GET /api/sap/drawdowns. Read only.
 */
import React, { useCallback, useEffect, useState } from "react";
import { AlertCircle, RefreshCw } from "lucide-react";
import { getDrawdowns, getTrmFacility } from "../../../api/endpoints.js";
import { Button } from "../../../components/Button.jsx";
import { Loader } from "../../../components/Loader.jsx";
import { Modal } from "../../../components/Modal.jsx";
import { alphaOut } from "../../../utils/sapNumber.js";
import { date, num } from "../../../utils/format.js";
import { DealDialog } from "./DealDialog.jsx";
import "./trmDeal.css";

const Row = ({ label, children }) => (
  <div className="ftr-row">
    <span>{label}</span>
    <span className="ftr-vals">{children}</span>
  </div>
);
const V = ({ children, wide, isNum }) => (
  <span className={`ftr-val${wide ? " wide" : ""}${isNum ? " num" : ""}`}>{children ?? ""}</span>
);
const Box = ({ title, children, className = "" }) => (
  <fieldset className={`ftr-box ${className}`}>
    <legend>{title}</legend>
    {children}
  </fieldset>
);
const amount = (n) => (n == null ? "" : num(n));
const same = (a, b) => alphaOut(a) === alphaOut(b);

const TABS = [
  ["structure", "Structure"],
  ["creditline", "Credit Line"],
  ["drawdowns", "Drawdowns"],
  ["status", "Status"],
];

/** { companyCode, facility } → SAP's facility and the drawdowns made on it. */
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
  const current = TABS.find(([id]) => id === tab) || TABS[0];
  return (
    <Modal
      title={f ? `Display Facility: ${current[1]}` : `Facility ${alphaOut(target.facility)}`}
      subtitle={f ? null : `Company code ${target.companyCode}`}
      wide
      onClose={onClose}
    >
      <div className="modal-body">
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
          <div className="ftr">
            <div className="ftr-head">
              <div>
                <Row label="Company Code">
                  <V>{f.companyCode}</V>
                </Row>
                <Row label="Product Type">
                  <V>{f.productType}</V>
                </Row>
                <Row label="Transaction Type">
                  <V>{f.transactionType}</V>
                </Row>
              </div>
              <div>
                <Row label="Facility">
                  <V wide>{alphaOut(f.facility)}</V>
                </Row>
                <Row label="Partner">
                  <V>{alphaOut(f.partner)}</V>
                </Row>
              </div>
            </div>
            <div className="ftr-tabs" role="tablist" aria-label="Facility details">
              {TABS.map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={current[0] === id}
                  className={current[0] === id ? "on" : ""}
                  onClick={() => setTab(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="ftr-panel" role="tabpanel" aria-label={current[1]}>
              {current[0] === "structure" && (
                <>
                  <Box title="Term" className="ftr-two">
                    <Row label="Contract Date">
                      <V>{date(f.contractDate)}</V>
                    </Row>
                    <Row label="Start of Term">
                      <V>{date(f.startTerm)}</V>
                    </Row>
                    <Row label="End of Term">
                      <V>{date(f.endTerm)}</V>
                    </Row>
                    <Row label="Currency">
                      <V>{f.currency}</V>
                    </Row>
                  </Box>
                  <Box title="Position Assignment" className="ftr-two">
                    <Row label="Valuation Class">
                      <V>{f.valuationClass}</V>
                    </Row>
                    <Row label="Portfolio">
                      <V>{f.portfolio}</V>
                    </Row>
                  </Box>
                </>
              )}
              {current[0] === "creditline" && (
                <CreditLine f={f} drawdowns={drawdowns} />
              )}
              {current[0] === "drawdowns" && (
                <FacilityDrawdowns rows={drawdowns} currency={f.currency} onDeal={setDeal} />
              )}
              {current[0] === "status" && (
                <Box title="Activity" className="ftr-two">
                  <Row label="Active Status">
                    <V>{f.activeStatus}</V>
                  </Row>
                  <Row label="Activity Category">
                    <V>{f.activityCategory}</V>
                  </Row>
                </Box>
              )}
            </div>
          </div>
        )}
      </div>
      <footer className="modal-foot">
        <span className="td-muted ftr-source">From the facility service LAS creates it with: SAP's name texts are not shown.</span>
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
      <Box title="Credit Line" className="ftr-two">
        <Row label="Valid From">
          <V>{date(f.creditLineValidFrom)}</V>
        </Row>
        <Row label="Credit Line Amount">
          <V isNum>{amount(f.creditLineAmount)}</V>
          <span className="ftr-text">{f.currency}</span>
        </Row>
        <Row label="Number of Credit Lines">
          <V isNum>{f.creditLineCount ?? ""}</V>
        </Row>
      </Box>
      <Box title="Utilisation (approved drawdowns)" className="ftr-two">
        <Row label="Drawn">
          <V isNum>{drawdowns ? amount(drawn) : "…"}</V>
          <span className="ftr-text">{f.currency}</span>
        </Row>
        <Row label="Still Available">
          <V isNum>{drawdowns ? amount(free) : "…"}</V>
          <span className="ftr-text">{f.currency}</span>
        </Row>
      </Box>
    </>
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
  if (!rows.length) return <p className="td-muted">No drawdown has been made on this facility yet.</p>;
  return (
    <Box title="Drawdowns">
      <table className="ftr-grid">
        <thead>
          <tr>
            <th>Request ID</th>
            <th>Drawdown No</th>
            <th>Start</th>
            <th>End</th>
            <th className="num">Amount ({currency || "INR"})</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.id || d.srNo}>
              <td>{alphaOut(d.srNo) || d.requestId || "—"}</td>
              <td>
                {d.transactionNo ? (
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
                )}
              </td>
              <td>{date(d.startDate)}</td>
              <td>{date(d.endDate)}</td>
              <td className="num">{amount(d.amount)}</td>
              <td>{d.status || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Box>
  );
}
