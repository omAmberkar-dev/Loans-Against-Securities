/*
 * The Drawdown No pop-up: SAP's FTR_DISPLAY of the drawdown's TRM deal, the transaction
 * pop-up of SAP Reporting (D:\SAP Tool\SAP - Reporting, src/pages/trm-deal/DealDialog.jsx,
 * ported 2026-10-30; keep the two in step). The screens below are SAP Reporting's as they
 * are; only the dialog around them is LAS's (Modal, Button, Loader) and the data comes
 * from GET /api/sap/trm-deal (server/integrations/sap/trm-deal.mjs). A deal SAP
 * Reporting's service does not hold is built from LAS's own deal services, without SAP's
 * name texts: the footer says so. Read only.
 */
import React, { useCallback, useEffect, useState } from "react";
import { LoadNote } from "./LoadNote.jsx";
import { getDealPenal, getTrmDeal, postDealPenal } from "../../../api/endpoints.js";
import { Button } from "../../../components/Button.jsx";
import { Skeleton } from "../../../components/Skeleton.jsx";
import { Modal } from "../../../components/Modal.jsx";
import { alphaOut } from "../../../utils/sapNumber.js";
import { heading, strip } from "../../../modals/details/detailsGrid.jsx";
import { Tabs } from "../../../components/Tabs.jsx";
import {
  layoutOf,
  headerOf,
  structureOf,
  adminOf,
  statusOf,
  cashFlowRowsOf,
  otherFlowsOf,
  penalFlowsOf,
  flowTotals,
  postingText,
  signed,
  rateText,
  date,
  moneyMarketHeaderOf,
  moneyMarketOf,
  moneyMarketAdminOf,
  moneyMarketStatusOf,
} from "./ftr.js";
import "./trmDeal.css";

function Row({ label, children }) {
  return (
    <div className="ftr-row">
      <span>{label}</span>
      <span className="ftr-vals">{children}</span>
    </div>
  );
}
// An amount of 0 reads blank (human, 2026-11-03), as everywhere in LAS.
const zeroAmount = (v) => /^\s*-?0+([.,]0+)?-?\s*$/.test(String(v ?? ""));
const V = ({ children, wide, num }) => (
  <span className={`ftr-val${wide ? " wide" : ""}${num ? " num" : ""}`}>
    {num && zeroAmount(children) ? "" : (children ?? "")}
  </span>
);
const Code = ({ value: [code, name] }) => (
  <>
    <V>{code}</V>
    {name && <span className="ftr-text">{name}</span>}
  </>
);
/* A titled section card with its icon chip, as the record and Facility pop-ups' sections (detailsGrid.jsx). */
const Box = ({ title, children, className = "" }) => (
  <section className={`detail-section ${className}`.trim()}>
    <h3>{heading(title)}</h3>
    {children}
  </section>
);

/** FTR_DISPLAY of a TRM deal ({ companyCode, deal }), in the screen SAP uses for its product category (ftr.js layoutOf). */
export function DealDialog({ target, onClose }) {
  const [read, setRead] = useState(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [tab, setTab] = useState("structure");
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    setRead(null);
    try {
      setRead(await getTrmDeal(target));
    } catch (failure) {
      setError(failure.message);
    } finally {
      setLoading(false);
    }
  }, [target.companyCode, target.deal]);
  useEffect(() => {
    load();
  }, [load]);
  const deal = read?.deal;
  // The deal's calculated penal charges (month by month, never posted), shown in its Other Flows and Cash Flow.
  const [penal, setPenal] = useState(null);
  const penalCompany = deal?.CompanyCode,
    penalDeal = String(deal?.FinancialTransaction ?? "").replace(/^0+(?=\d)/, "");
  useEffect(() => {
    let live = true;
    setPenal(null);
    if (penalCompany && penalDeal)
      getDealPenal({ companyCode: penalCompany, deal: penalDeal })
        .then((p) => live && setPenal(p))
        .catch(() => live && setPenal(null));
    return () => {
      live = false;
    };
  }, [penalCompany, penalDeal]);
  const penalRows = penalFlowsOf(penal);
  // The checker posts what SAP does not hold yet (flow 1430, one AdditionalFlow a month); SAP then lists it as the deal's own flow.
  const [posting, setPosting] = useState({ busy: false, note: "" });
  const postPenal = async () => {
    if (!window.confirm(`Post ${penalRows.length} penal charge flow(s) to SAP on deal ${penalDeal}? SAP cannot undo a posted flow here.`)) return;
    setPosting({ busy: true, note: "" });
    try {
      const r = await postDealPenal({ companyCode: penalCompany, deal: penalDeal, testRun: false });
      setPosting({ busy: false, note: `${r.posted.length} flow(s) posted to SAP.` });
      await load();
      setPenal(await getDealPenal({ companyCode: penalCompany, deal: penalDeal }));
    } catch (failure) {
      setPosting({ busy: false, note: failure.message });
    }
  };
  const layout = deal ? layoutOf(deal) : null,
    money = layout?.kind === "moneyMarket";
  const current = layout
    ? layout.tabs.find((item) => item.id === tab) || layout.tabs[0]
    : null;
  const title = deal
    ? `Display ${layout.name}: ${current.title}`
    : `Transaction ${alphaOut(target.deal)}`;
  return (
    <Modal
      title={title}
      subtitle={deal ? null : `Company code ${target.companyCode}`}
      // Keep the same 1360px maximum on every tab, capped by the viewport.
      wide="deal"
      onClose={onClose}
    >
      <div className="modal-body">
        {loading && <Skeleton variant="form" rows={5} label="Loading the deal from SAP" />}
        {error && <LoadNote message={error} onRetry={load} />}
        {deal && !loading && (
          <div className="ftr">
            {money ? <MoneyMarketHeader deal={deal} /> : <Header deal={deal} />}
            <Tabs items={layout.tabs.map((item) => [item.id, item.label])} active={current.id} onSelect={setTab} />
            <div
              className="ftr-panel"
              role="tabpanel"
              aria-label={current.label}
            >
              {current.id === "structure" &&
                (money ? (
                  <MoneyMarketStructure deal={deal} />
                ) : (
                  <Structure deal={deal} classic={layout.classic} />
                ))}
              {current.id === "trading" && <TradingData deal={deal} />}
              {current.id === "admin" &&
                (money ? (
                  <MoneyMarketAdministration deal={deal} />
                ) : (
                  <Administration deal={deal} />
                ))}
              {current.id === "otherflows" && <OtherFlows deal={deal} penalRows={penalRows} onPost={penalRows.length ? postPenal : null} posting={posting} />}
              {current.id === "payment" && <PaymentDetails deal={deal} />}
              {current.id === "cashflow" && (
                <CashFlow
                  rows={
                    penalRows.length
                      ? [...cashFlowRowsOf(deal), ...penalRows].sort((a, b) => String(a.FinTransFlowPaymentDate || "").localeCompare(String(b.FinTransFlowPaymentDate || "")))
                      : cashFlowRowsOf(deal)
                  }
                />
              )}
              {current.id === "status" &&
                (money ? (
                  <MoneyMarketStatus deal={deal} />
                ) : (
                  <Status deal={deal} />
                ))}
            </div>
          </div>
        )}
      </div>
      <footer className="modal-foot">
        {read?.source === "las" && (
          <span className="td-muted ftr-source">
            From the drawdown's deal services: SAP's name texts are not shown.
          </span>
        )}
        {read?.source === "securityDeal" && (
          <span className="td-muted ftr-source">
            From the collateral's purchase deal service: SAP's name texts are not shown.
          </span>
        )}
        <Button secondary onClick={onClose}>
          Close
        </Button>
      </footer>
    </Modal>
  );
}

/* A SAP code and its name on one line, as the summary strip shows it. */
const pairText = ([code, name] = []) => [code, name].filter(Boolean).join(" – ");

/** Summary strip of the deal: Company Code, Transaction, Security Class, Activity, Transaction Type (detailsGrid.jsx). */
function Header({ deal }) {
  const h = headerOf(deal);
  return strip([
    ["Transaction", h.transaction, "lead"],
    ["Company Code", pairText(h.companyCode)],
    ["Security Class", pairText(h.securityClass)],
    ["Transaction Type", pairText(h.transactionType)],
    ["Activity", pairText(h.activity)],
  ]);
}

const Partner = ({ partner }) => (
  <>
    <V>{partner.number}</V>
    <span className="ftr-text">{partner.text}</span>
  </>
);
const ContractDate = ({ c }) => (
  <>
    <V>{date(c.date)}</V>
    <span className="ftr-text">/</span>
    <V>{c.time}</V>
    <span className="ftr-text">/</span>
    <V>{c.zone}</V>
  </>
);
/** SAP's Contract Conclusion box at the foot of the Structure tab (the money market one adds MIC). */
const Conclusion = ({ c, mic }) => (
  <Box title="Contract Conclusion" className="ftr-two">
    <div>
      <Row label="Contract Date">
        <ContractDate c={c} />
      </Row>
      <Row label="Contact Person">
        <V wide>{c.contactPerson}</V>
      </Row>
      {mic && (
        <Row label="MIC">
          <V>{c.mic}</V>
        </Row>
      )}
    </div>
    <div>
      <Row label="Trader">
        <V wide>{c.trader}</V>
      </Row>
      <Row label="Ext. Ref.">
        <V wide>{c.externalReference}</V>
      </Row>
    </div>
  </Box>
);

/** Stock / Investment Fund / Bond Structure tab: SAP's boxes in two compact columns (human, 2026-11-04), Partner,
 *  Flow Type, Position and Amounts on the left, Date Details, Trading Data and Contract Conclusion on the right; one
 *  column on a narrow screen. The convertible bond's older screen (classic) keeps trading and contract data on its
 *  Trading Data tab. */
function Structure({ deal, classic }) {
  const { conclusion: c, partner, securities: s } = structureOf(deal);
  /* One grid of boxes in DOM order, two to a row: each row is as tall as its taller box and the boxes'
     headings share a line (human, 2026-11-24). Partner and Flow Type, which have no heading, span the top. */
  return (
    <div className="ftr-sec">
      <div className="ftr-sec-wide">
        <Row label="Partner">
          <Partner partner={partner} />
        </Row>
        <Row label="Flow Type">
          <Code value={s.flowType} />
        </Row>
      </div>
      <Box title="Position">
        <Row label="Securities Account">
          <Code value={s.account} />
        </Row>
        <Row label="General Valuation Class">
          <V wide>{s.valuationClass}</V>
        </Row>
      </Box>
      <Box title="Date Details">
        <Row label="Position Value Date">
          <V>{date(s.positionDate)}</V>
        </Row>
        <Row label="Calculation Date">
          <V>{date(s.calculationDate)}</V>
        </Row>
        <Row label="Payment Date">
          <V>{date(s.paymentDate)}</V>
        </Row>
      </Box>
      <Box title="Amounts" className="ftr-two">
        <div>
          <Row label="Number of Units">
            <V num>{s.units}</V>
          </Row>
          <Row label="Price (Unit-Quoted)">
            <V num>{s.price}</V>
            <V>{s.priceCurrency}</V>
          </Row>
          <Row label="Market Value">
            <V num>{s.marketValue}</V>
            <V>{s.marketValueCurrency}</V>
          </Row>
          <Row label="Payment Amount">
            <V num>{s.paymentAmount}</V>
            <V>{s.paymentCurrency}</V>
          </Row>
        </div>
        {s.marketPrice && (
          <div>
            <Row label="Mkt Price">
              <V num>{s.marketPrice}</V>
              <V>{s.marketPriceCurrency}</V>
            </Row>
            <Row label="Origin">
              <V wide>{s.origin}</V>
            </Row>
          </div>
        )}
      </Box>
      {!classic && (
        <>
          <Box title="Trading Data">
            <Row label="Exchange">
              <V wide>{s.exchange}</V>
            </Row>
          </Box>
          <Conclusion c={c} />
        </>
      )}
    </div>
  );
}

/** Trading Data tab of the convertible bond screen: Contract Data and Trading (Order and Reservation are not in the service). */
function TradingData({ deal }) {
  const { conclusion: c, securities: s } = structureOf(deal);
  return (
    <div className="ftr-cols">
      <Box title="Contract Data">
        <Row label="Contact Person">
          <V wide>{c.contactPerson}</V>
        </Row>
        <Row label="Contract Date">
          <V>{date(c.date)}</V>
          <V>{c.time}</V>
        </Row>
        <Row label="External Reference">
          <V wide>{c.externalReference}</V>
        </Row>
      </Box>
      <Box title="Trading">
        <Row label="Trader">
          <V wide>{c.trader}</V>
        </Row>
        <Row label="Exchange">
          <V wide>{s.exchange}</V>
        </Row>
      </Box>
    </div>
  );
}

/** Header of the Interest Rate Instrument screen: Company Code, Product Type, Transaction Type | Transaction, Activity. */
function MoneyMarketHeader({ deal }) {
  const h = moneyMarketHeaderOf(deal);
  return strip([
    ["Transaction", h.transaction, "lead"],
    ["Company Code", pairText(h.companyCode)],
    ["Product Type", pairText(h.productType)],
    ["Transaction Type", pairText(h.transactionType)],
    ["Activity", pairText(h.activity)],
  ]);
}

/** Structure tab of the Interest Rate Instrument, as SAP lays it out, but for one move (human,
 *  2026-11-03): Interest Structure sits beside Term (.ftr-pair) where the dialog is wide enough,
 *  their labels on the one --ftr-label column, and under it on a narrow screen; Invest takes the
 *  line above, its rows in two halves. The values and their bindings are SAP's, unchanged. */
function MoneyMarketStructure({ deal }) {
  const {
    partner,
    invest: i,
    term: t,
    interest: n,
    repayment: r,
    conclusion: c,
  } = moneyMarketOf(deal);
  const f = n?.frequency;
  return (
    <>
      <Row label="Partner">
        <Partner partner={partner} />
      </Row>
      <Box title="Invest" className="ftr-two">
        <div>
          <Row label="Flow Type">
            <Code value={i.flowType} />
          </Row>
          <Row label="Amount">
            <V num>{i.amount}</V>
            <V>{i.direction}</V>
            <V>{i.currency}</V>
          </Row>
        </div>
        <div>
          <Row label="Rounding Cat.">
            <V wide>{i.rounding}</V>
          </Row>
        </div>
      </Box>
      <div className={n ? "ftr-pair" : "ftr-cols"}>
        <Box title="Term">
          <Row label="Start">
            <V>{date(t.start)}</V>
          </Row>
          <Row label="End">
            <V>{date(t.end)}</V>
          </Row>
          <Row label="Inclusive">
            <V wide>{t.inclusive}</V>
          </Row>
          <Row label="Term Cat.">
            <V wide>{t.category}</V>
          </Row>
        </Box>
        {n && (
          <Box title="Interest Structure" className="ftr-two">
            <div>
              <Row label="Interest Cat.">
                <V wide>{n.category}</V>
              </Row>
              <Row label="Percentage Rate">
                <V>{n.rate}</V>
              </Row>
              <Row label="Int.Calc.Method">
                <V wide>{n.method}</V>
              </Row>
              <Row label="Frequency">
                <V wide>{f.label}</V>
              </Row>
              {f.manual && (
                <>
                  <Row label="Item Eff. From">
                    <V>{date(f.validFrom)}</V>
                  </Row>
                  <Row label="Due Date">
                    <V>{date(f.dueDate)}</V>
                  </Row>
                  <Row label="Calculat. Date">
                    <V>{date(f.calculationDate)}</V>
                  </Row>
                </>
              )}
              {f.every && (
                <Row label="Every">
                  <V>{f.every[0]}</V>
                  <V>{f.every[1]}</V>
                </Row>
              )}
            </div>
            <div>
              <Row label="Condition Type">
                <Code value={n.conditionType} />
              </Row>
              <Row label="Condition Group">
                <V>{n.conditionGroup}</V>
              </Row>
            </div>
          </Box>
        )}
      </div>
      {r && (
        <Box title="Repayment Structure" className="ftr-two">
          <div>
            <Row label="Repaymnt Method">
              <V wide>{r.method}</V>
            </Row>
          </div>
          <div>
            <Row label="Condition Type">
              <Code value={r.conditionType} />
            </Row>
          </div>
        </Box>
      )}
      <Conclusion c={c} mic />
    </>
  );
}

/** Administr. tab of the Interest Rate Instrument (Rating and SPPI classification are not in the service). */
function MoneyMarketAdministration({ deal }) {
  const a = moneyMarketAdminOf(deal);
  return (
    <>
      <Box title="Position Assignment">
        <Row label="Facility">
          <V wide>{a.facility}</V>
        </Row>
        <Row label="Portfolio">
          <Code value={a.portfolio} />
        </Row>
        <Row label="Guarantor">
          <V wide>{a.guarantor}</V>
        </Row>
        <Row label="Finance Project">
          <V wide>{a.financeProject}</V>
        </Row>
        <Row label="Gen. Valn Class">
          <V wide>{a.valuationClass}</V>
        </Row>
      </Box>
      <Box title="Additional Fields">
        <Row label="Assignment">
          <V wide>{a.assignment}</V>
        </Row>
        <Row label="Internal Reference">
          <V wide>{a.reference}</V>
        </Row>
        <Row label="Characteristics">
          <V wide>{a.characteristic}</V>
        </Row>
        <Row label="CFI Code">
          <V>{a.cfiCode}</V>
        </Row>
        <Row label="Unique Prod. ID">
          <V wide>{a.productId}</V>
        </Row>
        <Row label="Rept Trackg No.">
          <V wide>{a.reportTrackingNumber}</V>
        </Row>
        <Row label="Business place">
          <V>{a.businessPlace}</V>
        </Row>
      </Box>
      <Box title="Authorization">
        <Row label="Authorization Group">
          <V>{a.authorizationGroup}</V>
        </Row>
      </Box>
    </>
  );
}

/** Status tab of the Interest Rate Instrument: the activity box shows Last Changed By instead of the previous activity. */
function MoneyMarketStatus({ deal }) {
  const s = moneyMarketStatusOf(deal);
  const who = ([user, ...rest]) => (
    <>
      <V wide>{user}</V>
      <span className="ftr-text">{rest.filter(Boolean).join(" ")}</span>
    </>
  );
  return (
    <>
      <Box title="Correspondence">
        <Row label="Confirmation">
          <Code value={s.confirmation} />
        </Row>
        <Row label="Counterconfirm">
          <Code value={s.counterconfirmation} />
        </Row>
      </Box>
      <Box title="Activity">
        <Row label="Activity Cat.">
          <Code value={s.activityCategory} />
        </Row>
        <Row label="Status">
          <Code value={s.activityStatus} />
        </Row>
        <Row label="Entered By">{who(s.entered)}</Row>
        <Row label="Last Changed By">{who(s.activityChanged)}</Row>
      </Box>
      <Box title="Transaction" className="ftr-two">
        <div>
          <Row label="Processing Cat.">
            <Code value={s.processingCategory} />
          </Row>
          <Row label="Status">
            <Code value={s.status} />
          </Row>
          <Row label="Release Status">
            <Code value={s.releaseStatus} />
          </Row>
          <Row label="Created By">{who(s.created)}</Row>
          <Row label="Last Changed By">{who(s.changed)}</Row>
        </div>
        <div>
          <Row label="Active Activity">
            <V>{s.activeActivity}</V>
          </Row>
        </div>
      </Box>
    </>
  );
}

function Administration({ deal }) {
  const a = adminOf(deal);
  // Two compact columns, as Structure (human, 2026-11-04): Position Assignment | Assignment.
  return (
    <div className="ftr-sec">
      <Box title="Position Assignment">
        <Row label="Portfolio">
          <Code value={a.portfolio} />
        </Row>
        <Row label="Gen. Valn Class">
          <V wide>{a.valuationClass}</V>
        </Row>
      </Box>
      <Box title="Assignment" className="ftr-two">
        <div>
          <Row label="Assignment">
            <V wide>{a.assignment}</V>
          </Row>
          <Row label="Internal Ref.">
            <V wide>{a.reference}</V>
          </Row>
          <Row label="Characteristics">
            <V wide>{a.characteristic}</V>
          </Row>
        </div>
        <div>
          <Row label="Business place">
            <V wide>{a.businessPlace}</V>
          </Row>
          <Row label="Authorization Group">
            <V wide>{a.authorizationGroup}</V>
          </Row>
        </div>
      </Box>
    </div>
  );
}

/** SAP "Other Flows": the additional flows (category 90) of the active activity. */
function OtherFlows({ deal, penalRows = [], onPost = null, posting = { busy: false, note: "" } }) {
  const rows = [...otherFlowsOf(deal), ...penalRows];
  return (
    <Box title="Other Flows">
      {(onPost || posting.note) && (
        <p className="panel-note">
          {onPost && (
            <Button type="button" onClick={onPost} disabled={posting.busy}>
              {posting.busy ? "Posting…" : "Post penal to SAP"}
            </Button>
          )}{" "}
          {posting.note}
        </p>
      )}
      <div className="td-scroll">
        <table className="ftr-grid ftr-small">
          <thead>
            <tr>
              <th>Flow Type</th>
              <th>Name</th>
              <th>D.</th>
              <th className="num">Payment Amount</th>
              <th>Pay. Crcy</th>
              <th>Payment Date</th>
              <th>Posting Status</th>
              <th>Posting Status (Name)</th>
            </tr>
          </thead>
          <tbody>
            {rows.length ? (
              rows.map((f) => (
                <tr
                  key={`${f.FinancialInstrumentActivity}|${f.FinTransFlowNumber}`}
                >
                  <td>{f.FinTransFlowType}</td>
                  <td>{f.FinTransFlowTypeName}</td>
                  <td>{f.FinTransFlowPaytAmtDirection}</td>
                  <td className="num">{signed(f.FinTransFlowPaytAmt)}</td>
                  <td>{f.FinTransFlowPaytAmtCrcy}</td>
                  <td>{date(f.FinTransFlowPaymentDate)}</td>
                  <td>{f.calculated ? "" : f.FinTransFlowPostingStatus}</td>
                  <td>{f.calculated ? "Calculated, not posted" : postingText(f)}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={8} className="td-muted">
                  No other flows.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="td-muted">Entries {rows.length}</p>
    </Box>
  );
}

/** SAP "Payment Details": the payer/payee; the payment detail entries are not part of the NIIF service. */
function PaymentDetails({ deal }) {
  const { partner } = structureOf(deal);
  return (
    <>
      <Box title="Payer/Payee of Transaction">
        <Row label="Payer/Payee">
          <Partner partner={partner} />
        </Row>
      </Box>
      <p className="td-muted">
        Payment detail entries (house bank, account, payment request) are not
        delivered by the connected NIIF service.
      </p>
    </>
  );
}

/*
 * SAP "Flows" grid of the Cash Flow tab: the active activity's flows, SAP's columns and total
 * line. A column no flow has a value in (human, 2026-11-05: the tab was not filled; the
 * TreasuryFlow service has no fixing date or document number until SAP posts) is left out, so
 * the grid fills the panel with what SAP holds.
 */
const CASH_FLOW_COLUMNS = [
  { label: "Pmnt Date", keep: true, value: (f) => date(f.FinTransFlowPaymentDate) },
  { label: "FTyp", keep: true, value: (f) => f.FinTransFlowType },
  { label: "D", keep: true, value: (f) => f.FinTransFlowPaytAmtDirection },
  { label: "Flow Type (Name)", keep: true, value: (f) => f.FinTransFlowTypeName },
  { label: "PmntAmtPyC", keep: true, num: true, total: true, value: (f) => signed(f.FinTransFlowPaytAmt, f.FinTransFlowPaytAmtDirection) },
  { label: "PmntCurr.", keep: true, value: (f) => f.FinTransFlowPaytAmtCrcy },
  { label: "Cal.from", value: (f) => date(f.CalculationPeriodStartDate) },
  { label: "Calc. To", value: (f) => date(f.CalculationPeriodEndDate) },
  { label: "Int.Fx.Dte", value: (f) => date(f.FinTransFlowIntrstRateFixDate) },
  { label: "DocumentNo", value: (f) => f.AccountingDocument },
  { label: "PS", value: (f) => f.FinTransFlowPostingStatus },
  { label: "Post.Stat.", value: (f) => (f.calculated ? "Calculated, not posted" : postingText(f)) },
  { label: "Percent", num: true, value: (f) => rateText(f.ConditionPercentageRate) },
];
function CashFlow({ rows }) {
  const columns = CASH_FLOW_COLUMNS.filter(
    (c) => c.keep || rows.some((f) => String(c.value(f) ?? "").trim()),
  );
  const totalAt = columns.findIndex((c) => c.total);
  return (
    <div className="td-scroll">
      <table className="ftr-grid ftr-cashflow">
        <caption>Flows</caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.label} className={c.num ? "num" : undefined}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows.map((f) => (
              <tr
                key={`${f.FinancialInstrumentActivity}|${f.FinTransFlowCreationDate}|${f.FinTransFlowCreationTime}|${f.FinTransFlowNumber}`}
              >
                {columns.map((c) => (
                  <td key={c.label} className={c.num ? "num" : undefined}>
                    {c.value(f)}
                  </td>
                ))}
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={columns.length} className="td-muted">
                No flows.
              </td>
            </tr>
          )}
        </tbody>
        <tfoot>
          {flowTotals(rows.filter((f) => !f.calculated)).map((t) => (
            <tr key={t.currency} className="ftr-total">
              <td colSpan={totalAt}>Total</td>
              <td className="num">{t.text}</td>
              <td>{t.currency}</td>
              {columns.length > totalAt + 2 && <td colSpan={columns.length - totalAt - 2} />}
            </tr>
          ))}
        </tfoot>
      </table>
    </div>
  );
}

function Status({ deal }) {
  const s = statusOf(deal);
  const who = ([user, ...rest]) => (
    <>
      <V wide>{user}</V>
      <span className="ftr-text">{rest.filter(Boolean).join(" ")}</span>
    </>
  );
  // Two compact columns, as Structure (human, 2026-11-04): Correspondence and Activity | Transaction.
  return (
    <div className="ftr-sec">
      <div className="ftr-sec-col">
      <Box title="Correspondence" className="ftr-two">
        <div>
          <Row label="Confirmation">
            <Code value={s.confirmation} />
          </Row>
        </div>
        <div>
          <Row label="Counterconfirm.">
            <Code value={s.counterconfirmation} />
          </Row>
        </div>
      </Box>
      <Box title="Activity">
        <Row label="Activity Cat.">
          <Code value={s.activityCategory} />
        </Row>
        <Row label="Status">
          <Code value={s.activityStatus} />
        </Row>
        <Row label="Prev. Activity">
          <V>{s.previousActivity}</V>
        </Row>
        <Row label="Entered By">{who(s.entered)}</Row>
      </Box>
      </div>
      <div className="ftr-sec-col">
      <Box title="Transaction">
        <Row label="Processing Cat.">
          <Code value={s.processingCategory} />
        </Row>
        <Row label="Status">
          <Code value={s.status} />
        </Row>
        <Row label="Active Activity">
          <V>{s.activeActivity}</V>
        </Row>
        <Row label="Release Status">
          <Code value={s.releaseStatus} />
        </Row>
        <Row label="Created By">{who(s.created)}</Row>
        <Row label="Last Changed By">{who(s.changed)}</Row>
      </Box>
      </div>
    </div>
  );
}
