/*
 * Prepayment: the SAP prototype "Term Loan Prepayment - Maker" (ZFS_LMSDEMO_R021 and its
 * HTML, given by the human on 2026-10-15), on LAS's SAP data. Its rules are
 * server/services/prepayment.mjs, which the server applies again on Confirm.
 *
 *   header       Principal Outstanding and Excess Amount of the rows shown, Total Prepayment
 *                of the approved prepayments; in rupees or crores, as Amt: is set
 *   Selection Criteria  Co. Code* and Prepayment Date* (today by default); Customer, then
 *                Sanction No., then Disbursement No., each narrowing the next
 *   Outstanding Requests  one row per receipt whose balance amount (ZFS_LAS_WEB_T007 ZbAmt)
 *                is not initial (human, 2026-10-15); Repay opens Create Prepayment for its
 *                disbursement, or for one of those of its sanction or customer it can pay
 *                that has principal ahead and no request pending
 *   Approved Prepayments  the approved requests of the company code (ZFS_LAS_WEB_T014,
 *                Zstatus 02), each with View: its summary and the flows it posted;
 *                Confirm saves one, pending; the checker decides it on Prepayment Approval
 *   Pushed Back  the requests the checker pushed back (Zstatus 04) with the checker's
 *                remarks; Edit reopens one (its disbursement, type and Prepayment Date
 *                fixed) and Resubmit sends it for approval again, same Prepayment No.
 *   Create Prepayment  Prepayment Details (with the cash flow it changes), Receipts (which
 *                receipts pay it), Settlement (Full Early Repayment) and, after Submit, the
 *                Posting Overview, where Confirm sends it
 */
import React, { useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_COMPANY_CODE } from "../../utils/companyCode.js";
import { TableTotals } from "../../components/TableTotals.jsx";
import {
  getCompanyCodes,
  getPrepaymentBook,
  getPrepaymentPosting,
  getRefundRequests,
  requestRefund,
} from "../../api/endpoints.js";
import { Tabs } from "../../components/Tabs.jsx";
import { StatusBadge } from "../../components/Badge.jsx";
import { CircleDashed } from "lucide-react";
import { OPEN_REFUND_STATUSES, RefundCustomerCard, RefundRequests, linesOf, useCustomerDetails } from "./RefundRequests.jsx";
import { Button } from "../../components/Button.jsx";
import { Combo, SearchSelect } from "../../components/Combo.jsx";
import { Modal } from "../../components/Modal.jsx";
import { RemarksDialog } from "../../components/RemarksDialog.jsx";
import { PushbackLog } from "../../components/PushbackLog.jsx";
import { Panel } from "../../components/Panel.jsx";
import { Table } from "../../components/Table.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { date, figure, num } from "../../utils/format.js";
import { takeHandoff } from "../../utils/handoff.js";
import { loadLimitMonitoring } from "../reports/limitMonitoring/source.js";
import { STATUS as LIMIT_STATUS, compareValuation, facilitiesOf } from "../reports/limitMonitoring/model.js";
import { alphaOut } from "../../utils/sapNumber.js";
import {
  ALLOCATION_METHODS,
  CUSTOM,
  DEFAULT_METHOD,
  FULL,
  PARTIAL,
  PREPAYMENT_TYPES,
  customKey,
  eligible,
  pastDues,
  pastDuesMessage,
  labelOf,
  outstandingPrincipal,
  prepaymentTypeOf,
  paise,
  parseAmount,
  recLevel,
  requestOf,
  settlement,
  workOut,
} from "../../../server/services/prepayment.mjs";
import "./collections.css";
import { Skeleton } from "../../components/Skeleton.jsx";

const dash = (v) => (v === undefined || v === null || v === "" ? "—" : v);
/* Today's date in India (IST), as yyyy-mm-dd. toISOString() gives the UTC date, which is the
   previous day before 05:30 IST. */
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const amt = (p) => num((p || 0) / 100);
/* A short facility's prepayments in the book on screen (its company code's, T014): "1 pending,
   2 approved". Another company code's book is not read here: said so. */
const PREPAY_STATE = { "01": "pending", "02": "approved", "03": "rejected", "04": "pushed back" };
function shortfallPrepayments(x, book) {
  if (book.for !== x.companyCode) return `Select Co. Code ${x.companyCode} to see them`;
  const own = book.requests.filter((p) => alphaOut(String(p.sanctionNo || "")) === alphaOut(String(x.facilityId || "")));
  if (!own.length) return "None yet";
  const counts = new Map();
  for (const p of own) {
    const k = PREPAY_STATE[p.status] || p.status;
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  return [...counts].map(([k, n]) => `${n} ${k}`).join(", ");
}
const cr = (p) => `${((p || 0) / 1e9).toFixed(2)} Cr`;
const unpad = (n) =>
  String(n ?? "")
    .trim()
    .replace(/^0+(?=\d)/, "");

/*
 * Hotspots on Customer No., Sanction No. and Disbursement No.: each opens the record's own
 * detail as the rest of LAS shows it (customer, the application of the sanction, the
 * drawdown), view only (no action buttons), as the Drawdown Workbench's links do. A number
 * LAS does not hold stays plain text.
 */
export function useHotspots() {
  const { data, setModal } = useWorkspace();
  const link = (text, open) => (
    <button
      type="button"
      className="text-button pp-link"
      onClick={(e) => {
        e.stopPropagation();
        setModal({ ...open, view: true });
      }}
    >
      {text}
    </button>
  );
  return {
    customer: (no) => {
      const c = (data?.customers || []).find(
        (x) => unpad(x.id) === unpad(no) || unpad(x.sapCustomer) === unpad(no),
      );
      return no ? (c ? link(no, { type: "customer", id: c.id }) : no) : "—";
    },
    sanction: (companyCode, no) => {
      const p = (data?.proposals || []).find(
        (x) =>
          x.companyCode === companyCode &&
          x.sanctionNo &&
          unpad(x.sanctionNo) === unpad(no),
      );
      return no ? (p ? link(no, { type: "proposal", id: p.id }) : no) : "—";
    },
    disbursement: (companyCode, no) => {
      const r = (data?.requests || []).find(
        (x) =>
          x.type === "Drawdown" &&
          unpad(x.sapInstrument?.number) === unpad(no) &&
          (x.sapInstrument?.companyCode || companyCode) === companyCode,
      );
      return no ? (r ? link(no, { type: "request", id: r.id }) : no) : "—";
    },
  };
}

export const EMPTY_BOOK = {
  disbursements: [],
  flows: [],
  receipts: [],
  requests: [],
  pending: [],
};
/* The Co. Code selected when the screen opens (human, 2026-10-15). */
const DEFAULT_COMPANY = DEFAULT_COMPANY_CODE;

/* `only="refund"`: the Refund page (human, 2026-11-17: "for refund we need to have a new page in the
   side bar with the same functionality"): the selection criteria, the receipts with an excess and the
   refund requests; none of Prepayment's own tabs. */
export function Prepayment({ only = "" } = {}) {
  const refundPage = only === "refund";
  const { maker, checker, data } = useWorkspace();
  const hot = useHotspots();
  // An approved prepayment opened from the Approved Prepayments tab.
  const [view, setView] = useState(null);
  // A pushed-back request the maker edits and resubmits.
  const [edit, setEdit] = useState(null);
  /* A facility handed over by the Limit Monitoring Report's Do Prepayment (human, 2026-11-04):
     its company code at once, its customer and sanction once the book shows them. */
  const [prefill, setPrefill] = useState(() => takeHandoff("prepayment") || null);
  const [f, setF] = useState({
    companyCode: prefill?.companyCode || "",
    keyDate: today(),
    customer: "",
    sanction: "",
    disbursement: "",
  });
  const [open, setOpen] = useState(true);
  // Opened for a facility's shortfall (the Limit Monitoring e-mail or report): on Limit Shortfall.
  const [tab, setTab] = useState(() => (refundPage ? "refund" : prefill ? "shortfall" : "outstanding"));
  /* Limit Shortfall (human, 2026-11-12): the facilities whose max loan at today's prices is below
     their sanctioned amount, as the Limit Monitoring Report finds them, read when the tab opens. */
  const [short, setShort] = useState({ facilities: null, loading: false, error: "" });
  async function loadShort() {
    setShort((x) => ({ ...x, loading: true, error: "" }));
    try {
      const r = await loadLimitMonitoring(data);
      const rows = (r.records || []).map((x) => ({ ...x, ...compareValuation(x.previousCollateralValue, x.updatedCollateralValue) }));
      setShort({ facilities: facilitiesOf(rows).filter((x) => x.status === LIMIT_STATUS.action), loading: false, error: "" });
    } catch (e) {
      setShort({ facilities: [], loading: false, error: e.message });
    }
  }
  useEffect(() => {
    if (tab === "shortfall" && !short.facilities && !short.loading) loadShort();
  }, [tab]);
  const [crores, setCrores] = useState(false);
  const [companies, setCompanies] = useState([]);
  const [book, setBook] = useState({ ...EMPTY_BOOK, loading: true });
  const [repay, setRepay] = useState(null);
  // A receipt whose excess the maker refunds (Refund tab, human 2026-11-17).
  const [refund, setRefund] = useState(null);
  // The receipts with a refund request awaiting the checker, and a counter to read the requests again.
  const [openRefunds, setOpenRefunds] = useState(() => new Set());
  const [refundKey, setRefundKey] = useState(0);
  // The Refund page's sub-tabs (human, 2026-11-17): Yet to Refund and Refunded; Awaiting Approval between them
  // since 2026-11-19 ("we should have this in the way like Yet to Refund, Refunded").
  const [refundView, setRefundView] = useState("todo");
  /* Yet to Refund (the Refund page) no longer shows the requests under it, so the receipts already waiting on
     the checker (their Refund disabled) are read here; the requests' own tabs keep them up to date too. */
  useEffect(() => {
    if (!(refundPage && tab === "refund" && refundView === "todo")) return undefined;
    let live = true;
    getRefundRequests(f.companyCode).then(
      (r) =>
        live &&
        setOpenRefunds(new Set((r.requests || []).filter((x) => OPEN_REFUND_STATUSES.includes(x.status)).flatMap((x) => linesOf(x).map((l) => l.receiptId)))),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [refundPage, tab, refundView, f.companyCode, refundKey]);

  const money = (p) => (crores ? cr(p) : amt(p));
  // The header totals follow Amt: Actual (rupees) or Crores, as the tables do.
  const kpiMoney = (p) => (crores ? cr(p) : `${amt(p)}`);
  const head = (label) => (crores ? `${label} (Cr)` : `${label} (₹)`);

  useEffect(() => {
    getCompanyCodes()
      .then((r) => {
        const list = (r.records || []).map((c) => ({
          code: c.code,
          name: c.name,
        }));
        setCompanies(list);
        setF((x) =>
          x.companyCode || !list.length
            ? x
            : {
                ...x,
                companyCode: list.some((c) => c.code === DEFAULT_COMPANY)
                  ? DEFAULT_COMPANY
                  : list[0].code,
              },
        );
      })
      .catch(() =>
        setBook({
          ...EMPTY_BOOK,
          loading: false,
          error: "SAP's company codes could not be read.",
        }),
      );
  }, []);
  /* The book as of the Prepayment Date (human, 2026-11-05): each receipt's Balance Amount is its
     excess once the dues on or before that date are kept for (server: receiptsOf). */
  async function load(companyCode = f.companyCode) {
    if (!companyCode) return setBook({ ...EMPTY_BOOK, loading: false });
    setBook((b) => ({ ...b, loading: true, error: "" }));
    try {
      const r = await getPrepaymentBook(companyCode, f.keyDate, { includeFuture: refundPage });
      setBook({
        disbursements: r.disbursements || [],
        flows: r.flows || [],
        overdue: r.overdue || [],
        receipts: r.receipts || [],
        requests: r.requests || [],
        pending: r.pending || [],
        loading: false,
        for: companyCode,
      });
    } catch (e) {
      setBook({ ...EMPTY_BOOK, loading: false, error: e.message });
    }
  }
  useEffect(() => {
    load();
  }, [f.companyCode, f.keyDate]);

  const ready = !book.loading && !book.error && book.for === f.companyCode;
  const base = {
    flows: book.flows,
    receipts: book.receipts,
    pending: book.pending,
    overdue: book.overdue,
    keyDate: f.keyDate,
  };

  /* The first screen: the receipts whose balance amount (T007 ZbAmt) is not initial, each
     with the disbursements it can prepay (its own; else those of its sanction or customer
     that have principal ahead and excess to fund them). */
  const all = useMemo(
    () =>
      book.receipts.map((r) => {
        const choices = book.disbursements
          .filter(
            (d) =>
              d.customer === r.customer &&
              recLevel(r, d.sanctionNo, d.disbursementNo) > 0 &&
              eligible(d, base),
          )
          .map((d) => ({
            ...d,
            osPrincipal: outstandingPrincipal(book.flows, d),
          }));
        // Drawdowns this receipt names that are blocked by an uncleared past due (fee, interest, principal, penal).
        const blocked = book.disbursements
          .filter((d) => d.customer === r.customer && recLevel(r, d.sanctionNo, d.disbursementNo) > 0)
          .map((d) => ({ d, list: pastDues(book.overdue, d, f.keyDate) }))
          .filter((x) => x.list.length);
        return {
          ...r,
          customerName: r.customerName || choices[0]?.customerName || "",
          choices,
          blockedWhy: blocked.map((x) => pastDuesMessage(x.d, x.list)).join(" "),
        };
      }),
    [book, f.keyDate],
  );
  /* The list is the receipts whose balance amount (T007 ZbAmt) is not 0 or initial, all of
     them at first (human, 2026-10-16); a filter is a plain match on the receipt's own
     customer, sanction or disbursement. The dropdowns offer all the company code's data
     (its disbursements, i.e. approved drawdowns, with their customer and sanction, and any
     number a receipt names), every one usable at once: a customer chosen narrows the
     sanctions and disbursements offered, a sanction chosen the disbursements. */
  /* Every approved receipt is listed (human, 2026-11-05), its Balance Amount the excess after
     its dues (0 when all of it is kept for them); only one with an excess can Repay. */
  const rows = all.filter(
    (r) =>
      (!f.customer || r.customer === f.customer) &&
      (!f.sanction || r.sanctionNo === f.sanction) &&
      (!f.disbursement || r.disbursementNo === f.disbursement),
  );
  const known = [
    ...book.disbursements.map((d) => ({
      customer: d.customer,
      customerName: d.customerName,
      sanctionNo: d.sanctionNo,
      disbursementNo: d.disbursementNo,
    })),
    ...all.map((r) => ({
      customer: r.customer,
      customerName: r.customerName,
      sanctionNo: r.sanctionNo,
      disbursementNo: r.disbursementNo,
    })),
  ];
  /* The handed-over facility selected as the book names it (its numbers compared without SAP's
     leading zeros), once; a facility the book does not hold leaves the selection open. */
  const prefilled = useRef(false);
  useEffect(() => {
    prefilled.current = false;
  }, [prefill]);
  useEffect(() => {
    if (!prefill || prefilled.current || !ready) return;
    prefilled.current = true;
    const same = (a, b) => !!a && !!b && alphaOut(String(a)) === alphaOut(String(b));
    const bySanction = known.find((k) => same(k.sanctionNo, prefill.sanctionNo));
    const customer = bySanction?.customer || known.find((k) => same(k.customer, prefill.customerNo))?.customer || "";
    setF((x) => ({ ...x, customer, sanction: bySanction?.sanctionNo || "", disbursement: "" }));
    /* Create Prepayment opened at once (human, 2026-11-04: "some data already filled"): the
       facility's receipt with the most balance that can pay one of its disbursements, the
       disbursement with the most principal outstanding, Partial Prepayment, and as the amount the
       facility's shortfall (sanctioned amount − updated max loan amount), no more than the receipt's
       balance and the principal outstanding. A suggestion the maker changes; nothing is saved until Confirm. */
    if (!maker || !f.keyDate || !bySanction) return;
    const options = all
      .filter((r) => r.customer === customer)
      .flatMap((r) => r.choices.filter((d) => same(d.sanctionNo, prefill.sanctionNo)).map((d) => ({ r, d })))
      .sort((a, b) => b.r.remaining - a.r.remaining || b.d.osPrincipal - a.d.osPrincipal);
    const pick = options[0];
    if (!pick) return;
    const fall = prefill.difference != null ? paise(Math.abs(prefill.difference)) : 0;
    const suggested = Math.min(...[fall, pick.r.remaining, pick.d.osPrincipal].filter((p) => p > 0));
    setRepay({
      ...pick.r,
      prefer: pick.d.disbursementNo,
      start: {
        prepaymentType: PARTIAL,
        prepay: Number.isFinite(suggested) && suggested > 0 ? num(suggested / 100) : "",
      },
    });
  }, [ready, prefill]);
  const listed = (values) => [...new Set(values.filter(Boolean))].sort();
  const names = new Map(
    known
      .filter((k) => k.customerName)
      .map((k) => [k.customer, k.customerName]),
  );
  const customerOptions = [
    { value: "", label: "All customers" },
    ...listed(known.map((k) => k.customer)).map((code) => ({
      value: code,
      label: names.get(code) ? `${code} - ${names.get(code)}` : code,
    })),
  ];
  const sanctionOptions = [
    { value: "", label: "All sanctions" },
    ...listed(
      known
        .filter((k) => !f.customer || k.customer === f.customer)
        .map((k) => k.sanctionNo),
    ).map((no) => ({ value: no, label: no })),
  ];
  const disbursementOptions = [
    { value: "", label: "All disbursements" },
    ...listed(
      known
        .filter(
          (k) =>
            (!f.customer || k.customer === f.customer) &&
            (!f.sanction || k.sanctionNo === f.sanction),
        )
        .map((k) => k.disbursementNo),
    ).map((no) => ({
      value: no,
      label: no,
    })),
  ];
  const pick = (k) => (v) => set(k)({ target: { value: v } });
  const set = (k) => (e) => {
    const v = e.target.value;
    setF((x) => {
      if (k === "companyCode")
        return {
          ...x,
          companyCode: v,
          customer: "",
          sanction: "",
          disbursement: "",
        };
      if (k === "customer")
        return { ...x, customer: v, sanction: "", disbursement: "" };
      if (k === "sanction") return { ...x, sanction: v, disbursement: "" };
      return { ...x, [k]: v };
    });
  };

  /* Refund (human, 2026-11-17: "the excess amount is shown in both refund as well as prepayment"):
     the same receipts as Outstanding Requests, those with an excess after their dues. */
  const refundRows = rows.filter((r) => r.remaining > 0);
  /* Consolidated by customer number (human, 2026-11-17: "in the refund consolidate on the basis of
     customer number"): one row per customer, its receipts' totals; `free` the receipts not already
     awaiting the checker. */
  const refundCustomers = [
    ...refundRows
      .reduce((m, r) => {
        const c = m.get(r.customer) || { id: r.customer, customer: r.customer, customerName: r.customerName, receipts: [] };
        c.receipts.push(r);
        return m.set(r.customer, c);
      }, new Map())
      .values(),
  ].map((c) => ({
    ...c,
    free: c.receipts.filter((r) => !openRefunds.has(r.id)),
    sanctions: [...new Set(c.receipts.map((r) => r.sanctionNo).filter(Boolean))],
    amount: c.receipts.reduce((t, r) => t + r.amount, 0),
    dues: c.receipts.reduce((t, r) => t + (r.dues || 0), 0),
    remaining: c.receipts.reduce((t, r) => t + r.remaining, 0),
  }));

  // Header totals, of the rows shown: the balances, and each disbursement they can prepay once.
  const kpi = {
    principal: [
      ...new Map(
        rows
          .flatMap((r) => r.choices)
          .map((d) => [d.disbursementNo, d.osPrincipal]),
      ).values(),
    ].reduce((s, v) => s + v, 0),
    excess: rows.reduce((s, r) => s + r.remaining, 0),
    // The approved prepayments (T014 Zstatus 02), as the Approved Prepayments tab lists them.
    total: book.requests
      .filter((p) => p.status === "02")
      .reduce((s, p) => s + p.total, 0),
  };
  // The approved requests of the company code (ZFS_LAS_WEB_T014, Zstatus 02), newest first.
  const approved = book.requests
    .filter((p) => p.status === "02")
    .map((p) => ({
      ...p,
      typeText: labelOf(PREPAYMENT_TYPES, p.prepaymentType),
      methodText:
        p.prepaymentType === FULL
          ? "—"
          : labelOf(ALLOCATION_METHODS, p.method) || dash(p.method),
    }));
  // The requests the checker pushed back (Zstatus 04), for the maker to edit and resubmit.
  const pushedBack = book.requests
    .filter((p) => p.status === "04")
    .map((p) => ({
      ...p,
      typeText: labelOf(PREPAYMENT_TYPES, p.prepaymentType),
      methodText:
        p.prepaymentType === FULL
          ? "—"
          : labelOf(ALLOCATION_METHODS, p.method) || dash(p.method),
    }));

  return (
    <div className="ra-page">
      {prefill && (
        <p className="notice info pp-handoff" role="status">
          Limit shortfall on Facility {prefill.sanctionNo || "—"}
          {prefill.customerName ? ` (${prefill.customerName})` : ""}: its updated max loan amount is short of the sanctioned
          amount
          {prefill.difference != null ? ` by ${num(Math.abs(prefill.difference))}` : ""}
          {prefill.previous != null && prefill.updated != null
            ? ` (${num(prefill.updated)} against ${num(prefill.previous)})`
            : ""}
          . Create Prepayment opens with its disbursement and a suggested amount (the shortfall, within the
          receipt's balance and the principal outstanding); check it before Submit. If it does not open,
          no receipt with a balance can pay this facility yet: select Repay on a request once one can.
        </p>
      )}
      {/* Not on the Refund page (human, 2026-11-17: "we dont need this"). */}
      {!refundPage && <div className="ra-kpis" aria-label="Totals">
        <div>
          <span>Principal Outstanding</span>
          <b>{ready ? figure(kpiMoney(kpi.principal)) : "—"}</b>
        </div>
        <div>
          <span>Excess Amount</span>
          <b>{ready ? figure(kpiMoney(kpi.excess)) : "—"}</b>
        </div>
        {refundPage ? (
          <div>
            <span>Receipts to Refund</span>
            <b>{ready ? refundRows.length : "—"}</b>
          </div>
        ) : (
          <div>
            <span>Total Prepayment</span>
            <b>{ready ? figure(kpiMoney(kpi.total)) : "—"}</b>
          </div>
        )}
      </div>}

      <div className="ra-tabs-row">
        {refundPage ? (
          // Yet to Refund | Awaiting Approval | Refunded, on the same line as Amt: (human, 2026-11-17, 2026-11-19). Customer
          // Requests are part of Awaiting Approval (human, 2026-11-25).
          <Tabs
            items={[
              ["todo", "Yet to Refund"],
              ["awaiting", "Awaiting Approval"],
              ["done", "Refunded"],
            ]}
            active={refundView}
            onSelect={setRefundView}
          />
        ) : <div className="tabs" role="tablist">
          <button
            role="tab"
            aria-selected={tab === "outstanding"}
            className={tab === "outstanding" ? "active" : ""}
            onClick={() => setTab("outstanding")}
          >
            Outstanding Requests <span className="ra-count">{rows.length}</span>
          </button>
          <button
            role="tab"
            aria-selected={tab === "sent"}
            className={tab === "sent" ? "active" : ""}
            onClick={() => setTab("sent")}
          >
            Approved Prepayments{" "}
            <span className="ra-count">{approved.length}</span>
          </button>
          <button
            role="tab"
            aria-selected={tab === "shortfall"}
            className={tab === "shortfall" ? "active" : ""}
            onClick={() => setTab("shortfall")}
          >
            Limit Shortfall{short.facilities && <span className="ra-count">{short.facilities.length}</span>}
          </button>
          <button
            role="tab"
            aria-selected={tab === "pushedBack"}
            className={tab === "pushedBack" ? "active" : ""}
            onClick={() => setTab("pushedBack")}
          >
            Pushed Back <span className="ra-count">{pushedBack.length}</span>
          </button>
        </div>}
        <div className="ra-unit" role="group" aria-label="Amounts in">
          <span>Amt:</span>
          <button
            type="button"
            className={!crores ? "active" : ""}
            onClick={() => setCrores(false)}
          >
            Actual
          </button>
          <button
            type="button"
            className={crores ? "active" : ""}
            onClick={() => setCrores(true)}
          >
            Crores
          </button>
        </div>
      </div>

      {(tab === "outstanding" || tab === "refund") && (
        <Panel
          className="rc-card"
          title="Selection Criteria"
          action={
            <div className="ra-actions">
              <Button
                type="button"
                secondary
                onClick={() => load()}
                title="Reload from SAP (keeps the Prepayment Date)"
              >
                Refresh
              </Button>
              <button
                type="button"
                className="text-button"
                onClick={() => setOpen((o) => !o)}
                aria-expanded={open}
              >
                {open ? "Hide" : "Show"}
              </button>
            </div>
          }
        >
          {open && (
            <div className="rc-criteria inv-criteria">
              <label className="field" data-size="md">
                <span>
                  Co. Code<em> *</em>
                </span>
                <SearchSelect
                  aria-label="Co. Code"
                  value={f.companyCode}
                  onChange={set("companyCode")}
                >
                  <option value="">Select company code…</option>
                  {companies.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.name ? `${c.code} - ${c.name}` : c.code}
                    </option>
                  ))}
                </SearchSelect>
              </label>
              <label className="field" data-size="sm">
                <span>
                  Prepayment Date<em> *</em>
                </span>
                <input
                  type="date"
                  aria-label="Prepayment Date"
                  value={f.keyDate}
                  onChange={set("keyDate")}
                  aria-invalid={!f.keyDate}
                />
              </label>
              <div className="field" data-size="lg">
                <span>Customer</span>
                <Combo
                  label="Customer"
                  options={customerOptions}
                  value={f.customer}
                  busy={book.loading}
                  placeholder="All customers"
                  onChange={pick("customer")}
                />
              </div>
              <div className="field">
                <span>Sanction No.</span>
                <Combo
                  label="Sanction No."
                  options={sanctionOptions}
                  value={f.sanction}
                  busy={book.loading}
                  placeholder="All sanctions"
                  onChange={pick("sanction")}
                />
              </div>
              <div className="field">
                <span>Disbursement No.</span>
                <Combo
                  label="Disbursement No."
                  options={disbursementOptions}
                  value={f.disbursement}
                  busy={book.loading}
                  placeholder="All disbursements"
                  onChange={pick("disbursement")}
                />
              </div>
              <div className="rc-criteria-actions">
                <Button
                  type="button"
                  secondary
                  onClick={() =>
                    setF((x) => ({
                      ...x,
                      customer: "",
                      sanction: "",
                      disbursement: "",
                    }))
                  }
                >
                  Clear
                </Button>
              </div>
            </div>
          )}
          {!f.keyDate && (
            <p className="rc-err rc-criteria-note" role="alert">
              Select a Prepayment Date before raising a prepayment: receipts and
              dues are matched against it.
            </p>
          )}
          {book.loading && (
            <Skeleton variant="table" rows={4} label="Loading disbursements, dues and receipts from SAP" />
          )}
          {book.error && (
            <p className="rc-err rc-criteria-note" role="alert">
              {book.error}{" "}
              <button
                type="button"
                className="text-button"
                onClick={() => load()}
              >
                Retry
              </button>
            </p>
          )}
        </Panel>
      )}

      {tab === "shortfall" ? (
        <Panel
          className="rc-card"
          title="Limit Shortfall"
          subtitle="Facilities whose outstanding is above their updated max loan amount at today's prices (Action Required on the Limit Monitoring report), and the prepayments made on them"
          action={
            <Button secondary small onClick={loadShort} disabled={short.loading}>
              Refresh
            </Button>
          }
        >
          {short.error && (
            <div className="error" role="alert">
              The limit shortfall could not be read: {short.error}
            </div>
          )}
          {short.loading && !short.facilities ? (
            <Skeleton variant="table" rows={4} label="Valuing the facilities at today's prices" />
          ) : (
            <Table
              name="Limit shortfall"
              rows={(short.facilities || []).map((x) => ({ ...x, id: x.key }))}
              cols={[
                ...(maker
                  ? [
                      {
                        key: "action",
                        label: "Action",
                        render: (x) => (
                          <button
                            type="button"
                            className="rc-row-action"
                            onClick={() => {
                              setPrefill({
                                companyCode: x.companyCode,
                                sanctionNo: x.facilityId,
                                customerNo: x.customerNo,
                                customerName: x.customerName,
                                difference: x.facilityDifference,
                                previous: x.facilityPrevious,
                                updated: x.facilityUpdated,
                              });
                              setF((v) => ({ ...v, companyCode: x.companyCode }));
                            }}
                          >
                            Do Prepayment
                          </button>
                        ),
                        export: () => "",
                      },
                    ]
                  : []),
                { key: "companyCode", label: "Co. Code" },
                { key: "facilityId", label: "Facility No." },
                { key: "customerNo", label: "Customer No.", render: (x) => hot.customer(x.customerNo), export: (x) => x.customerNo },
                { key: "customerName", label: "Customer Name", render: (x) => dash(x.customerName) },
                { key: "sanctionAmount", label: "Sanctioned (₹)", render: (x) => (x.sanctionAmount == null ? "—" : num(x.sanctionAmount)) },
                { key: "maxLoanNow", label: "Max Loan Now (₹)", render: (x) => (x.maxLoanNow == null ? "—" : num(x.maxLoanNow)) },
                {
                  key: "shortfall",
                  label: "Shortfall (₹)",
                  render: (x) => (x.facilityDifference == null ? "—" : num(Math.abs(x.facilityDifference))),
                  export: (x) => (x.facilityDifference == null ? "" : Math.abs(x.facilityDifference)),
                },
                {
                  key: "prepayments",
                  label: "Prepayments",
                  render: (x) => shortfallPrepayments(x, book),
                  export: (x) => shortfallPrepayments(x, book),
                },
              ]}
            />
          )}
        </Panel>
      ) : tab === "outstanding" ? (
        <Panel
          className="rc-card"
          title="Outstanding Requests"
          subtitle="Receipts with an unapplied balance available to prepay outstanding principal"
        >
          <Table
            cols={[
              {
                key: "action",
                label: "Action",
                render: (r) => {
                  const why = !maker
                    ? "A maker raises a prepayment."
                    : !f.keyDate
                      ? "Select the Prepayment Date first."
                      : !(r.remaining > 0)
                        ? "Nothing left to prepay: all of this receipt is kept for its dues on or before the Prepayment Date."
                      : !r.choices.length && r.blockedWhy
                        ? r.blockedWhy
                      : !r.choices.length
                        ? "No disbursement this receipt can pay has principal due after the Prepayment Date."
                        : "";
                  return (
                    <button
                      type="button"
                      className="rc-row-action"
                      disabled={!!why}
                      title={why || undefined}
                      onClick={() => setRepay(r)}
                    >
                      Repay
                    </button>
                  );
                },
                export: () => "",
              },
              { key: "srNo", label: "Receipt No." },
              {
                key: "date",
                label: "Receipt Date",
                render: (r) => date(r.date),
                export: (r) => date(r.date),
              },
              {
                key: "customer",
                label: "Customer No.",
                render: (r) => hot.customer(r.customer),
                export: (r) => r.customer,
              },
              {
                key: "customerName",
                label: "Customer Name",
                render: (r) => dash(r.customerName),
              },
              {
                key: "sanctionNo",
                label: "Sanction No.",
                render: (r) => hot.sanction(r.companyCode, r.sanctionNo),
                export: (r) => r.sanctionNo,
              },
              {
                key: "disbursementNo",
                label: "Disbursement No.",
                render: (r) =>
                  hot.disbursement(r.companyCode, r.disbursementNo),
                export: (r) => r.disbursementNo,
              },
              { key: "utrNo", label: "UTR No.", render: (r) => dash(r.utrNo) },
              {
                key: "amount",
                label: head("Receipt Amount"),
                numeric: true,
                render: (r) => money(r.amount),
                export: (r) => r.amount / 100,
              },
              {
                // What SAP's allocation takes of it first: the dues on or before the Prepayment Date.
                key: "dues",
                label: head("Kept for Dues"),
                numeric: true,
                render: (r) => (r.dues ? money(r.dues) : ""),
                export: (r) => (r.dues || 0) / 100,
              },
              {
                key: "remaining",
                label: head("Balance Amount"),
                numeric: true,
                render: (r) => money(r.remaining),
                export: (r) => r.remaining / 100,
              },
            ]}
            rows={rows}
            name="Prepayment outstanding requests"
            filterColumns={["customerName"]}
          />
          {ready && rows.length === 0 && (
            <p className="panel-note rc-empty-note">
              No receipts with a balance amount match the current filters.
            </p>
          )}
        </Panel>
      ) : tab === "refund" && refundView === "todo" ? (
        <Panel
          className="rc-card"
          title="Refund"
          subtitle="One row per customer: the excess of its receipts over their dues on the Prepayment Date. Refund opens the customer's receipts to refund together; the customer is e-mailed once a checker approves"
        >
          <Table
            cols={[
              {
                key: "action",
                label: "Action",
                render: (c) => {
                  const why = !maker
                    ? "A maker asks for a refund."
                    : !f.keyDate
                      ? "Select the Prepayment Date first."
                      : !c.free.length
                        ? "Every receipt of this customer has a refund request in progress."
                        : "";
                  return (
                    <button type="button" className="rc-row-action" disabled={!!why} title={why || undefined} onClick={() => setRefund({ ...c.free[0], pickAll: true })}>
                      Refund
                    </button>
                  );
                },
                export: () => "",
              },
              { key: "customer", label: "Customer No.", render: (c) => hot.customer(c.customer), export: (c) => c.customer },
              { key: "customerName", label: "Customer Name", render: (c) => dash(c.customerName) },
              { key: "count", label: "Receipts", numeric: true, render: (c) => c.receipts.length },
              {
                key: "waiting",
                label: "Refund in Progress",
                numeric: true,
                render: (c) => (c.receipts.length - c.free.length ? c.receipts.length - c.free.length : ""),
                export: (c) => c.receipts.length - c.free.length,
              },
              { key: "sanctions", label: "Sanction No.", render: (c) => dash(c.sanctions.join(", ")), export: (c) => c.sanctions.join(", ") },
              { key: "amount", label: head("Receipt Amount"), numeric: true, render: (c) => money(c.amount), export: (c) => c.amount / 100 },
              { key: "dues", label: head("Kept for Dues"), numeric: true, render: (c) => (c.dues ? money(c.dues) : ""), export: (c) => c.dues / 100 },
              { key: "remaining", label: head("Excess Amount"), numeric: true, render: (c) => money(c.remaining), export: (c) => c.remaining / 100 },
            ]}
            rows={refundCustomers}
            name="Refund"
            filterColumns={["customerName"]}
          />
          {ready && refundRows.length === 0 && <p className="panel-note rc-empty-note">No receipt has an excess to refund for the current filters.</p>}
        </Panel>
      ) : null}
      {/* The Refund page shows the requests on their own tabs (Awaiting Approval, Refunded); elsewhere, under the receipts. */}
      {tab === "refund" && !(refundPage && refundView === "todo") && (
        <RefundRequests
          companyCode={f.companyCode}
          statuses={refundView === "done" ? ["Approved"] : ["Requested", "Returned", "Pending", "Approving", "Rejected", "Declined"]}
          title={refundView === "done" ? "Refunded" : "Awaiting Approval"}
          subtitle={
            refundView === "done"
              ? "Refunds the checker approved: recorded in SAP and e-mailed to the customer."
              : "Refunds customers asked for in the portal (Forward to checker sends one for approval; Decline needs a reason, which the customer sees), refunds sent to the checker, and those the checker rejected or declined. The customer is refunded and e-mailed only once approved."
          }
          maker={maker}
          // An admin (maker and checker) approves here too, never a request of their own (the server refuses it).
          checker={checker}
          onChange={() => load()}
          reloadKey={refundKey}
          onLoaded={(list) => setOpenRefunds(new Set(list.filter((x) => OPEN_REFUND_STATUSES.includes(x.status)).flatMap((x) => linesOf(x).map((l) => l.receiptId))))}
        />
      )}
      {tab === "pushedBack" ? (
        <Panel
          className="rc-card"
          title="Pushed Back"
          subtitle="Prepayment requests returned for correction before resubmission"
        >
          <Table
            cols={[
              {
                key: "action",
                label: "Action",
                render: (p) =>
                  maker ? (
                    <button
                      type="button"
                      className="rc-row-action"
                      onClick={() => setEdit(p.id)}
                    >
                      Edit
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="rc-row-action"
                      onClick={() => setView(p.id)}
                    >
                      View
                    </button>
                  ),
                export: () => "",
              },
              { key: "prepaymentNo", label: "Prepayment No." },
              {
                key: "customer",
                label: "Customer No.",
                render: (r) => hot.customer(r.customer),
                export: (r) => r.customer,
              },
              {
                key: "customerName",
                label: "Customer Name",
                render: (p) => dash(p.customerName),
              },
              {
                key: "disbursementNo",
                label: "Disbursement No.",
                render: (r) =>
                  hot.disbursement(r.companyCode, r.disbursementNo),
                export: (r) => r.disbursementNo,
              },
              { key: "typeText", label: "Type" },
              { key: "methodText", label: "Method" },
              {
                key: "prepay",
                label: head("Prepayment Amount"),
                numeric: true,
                render: (p) => money(p.prepay),
                export: (p) => p.prepay / 100,
              },
              {
                key: "prepaymentDate",
                label: "Prepayment Date",
                render: (p) => date(p.prepaymentDate),
                export: (p) => date(p.prepaymentDate),
              },
              {
                key: "changedBy",
                label: "Pushed Back By",
                render: (p) => dash(p.changedBy),
              },
              {
                key: "changedDate",
                label: "Pushed Back On",
                render: (p) => (p.changedDate ? date(p.changedDate) : "—"),
                export: (p) => (p.changedDate ? date(p.changedDate) : ""),
              },
              {
                key: "remarks",
                label: "Checker's Remarks",
                render: (p) => dash(p.remarks),
              },
            ]}
            rows={pushedBack}
            name="Pushed back prepayments"
            filterColumns={["typeText", "methodText"]}
          />
          {ready && pushedBack.length === 0 && (
            <p className="panel-note rc-empty-note">
              No prepayments pushed back to the maker for this company code.
            </p>
          )}
        </Panel>
      ) : tab === "sent" ? (
        <Panel className="rc-card" title="Approved Prepayments">
          <Table
            cols={[
              {
                key: "action",
                label: "Action",
                render: (p) => (
                  <button
                    type="button"
                    className="rc-row-action"
                    onClick={() => setView(p.id)}
                  >
                    View
                  </button>
                ),
                export: () => "",
              },
              { key: "prepaymentNo", label: "Prepayment No." },
              {
                key: "customer",
                label: "Customer No.",
                render: (r) => hot.customer(r.customer),
                export: (r) => r.customer,
              },
              {
                key: "customerName",
                label: "Customer Name",
                render: (p) => dash(p.customerName),
              },
              {
                key: "sanctionNo",
                label: "Sanction No.",
                render: (r) => hot.sanction(r.companyCode, r.sanctionNo),
                export: (r) => r.sanctionNo,
              },
              {
                key: "disbursementNo",
                label: "Disbursement No.",
                render: (r) =>
                  hot.disbursement(r.companyCode, r.disbursementNo),
                export: (r) => r.disbursementNo,
              },
              { key: "typeText", label: "Type" },
              { key: "methodText", label: "Method" },
              {
                key: "prepay",
                label: head("Prepayment Amount"),
                numeric: true,
                render: (p) => money(p.prepay),
                export: (p) => p.prepay / 100,
              },
              {
                key: "total",
                label: head("Total Amount"),
                numeric: true,
                render: (p) => money(p.total),
                export: (p) => p.total / 100,
              },
              {
                key: "prepaymentDate",
                label: "Prepayment Date",
                render: (p) => date(p.prepaymentDate),
                export: (p) => date(p.prepaymentDate),
              },
              {
                key: "createdDate",
                label: "Submitted On",
                render: (p) => date(p.createdDate),
                export: (p) => date(p.createdDate),
              },
              {
                key: "changedBy",
                label: "Approved By",
                render: (p) => dash(p.changedBy),
              },
              {
                key: "changedDate",
                label: "Approved On",
                render: (p) => (p.changedDate ? date(p.changedDate) : "—"),
                export: (p) => (p.changedDate ? date(p.changedDate) : ""),
              },
              {
                key: "status",
                label: "Status",
                render: () => <StatusBadge>Approved</StatusBadge>,
                export: () => "Approved",
              },
            ]}
            rows={approved}
            name="Approved prepayments"
            filterColumns={["typeText", "methodText"]}
          />
          {ready && approved.length === 0 && (
            <p className="panel-note rc-empty-note">
              No approved prepayments yet for this company code.
            </p>
          )}
        </Panel>
      ) : null}

      {/* An approved prepayment's summary and the flows it posted, read only. */}
      {view && (
        <RequestReview
          book={book}
          id={view}
          onClose={() => setView(null)}
          onDone={() => (setView(null), load())}
        />
      )}
      {/* A pushed-back request, editable, for the maker's Resubmit. */}
      {edit && (
        <RequestReview
          book={book}
          id={edit}
          resubmit
          onClose={() => setEdit(null)}
          onDone={() => (setEdit(null), load())}
        />
      )}

      {refund && (
        <RefundDialog
          receipt={refund}
          receipts={all.filter((x) => x.customer === refund.customer && x.remaining > 0)}
          waiting={openRefunds}
          companyCode={f.companyCode}
          asOf={f.keyDate}
          onClose={() => setRefund(null)}
          onDone={() => (setRefund(null), setRefundKey((k) => k + 1), load())}
        />
      )}
      {repay && (
        <CreatePrepayment
          key={repay.id}
          choices={repay.choices}
          initial={
            repay.choices.find(
              (d) => d.disbursementNo === (repay.prefer || repay.disbursementNo),
            ) || repay.choices[0]
          }
          start={repay.start}
          base={base}
          onClose={() => setRepay(null)}
          onDone={() => (setRepay(null), load())}
        />
      )}
    </div>
  );
}

const statusPill = (x) =>
  !x.allocating ? (
    <StatusBadge>Unchanged</StatusBadge>
  ) : x.allocating >= x.balance ? (
    <StatusBadge tone="green">Cleared</StatusBadge>
  ) : (
    <StatusBadge tone="amber" icon={CircleDashed}>
      Reduced
    </StatusBadge>
  );

/*
 * What an approved request posted, read from SAP when its View opens: its 1108 MainFlows on
 * the TRM deal (Assignment LASPP + Prepayment No.), and for each the principal due of the
 * same date it prepaid, as T008 holds that due now.
 */
function PostingDetail({ request: r, d }) {
  const [state, setState] = useState({ loading: true });
  useEffect(() => {
    getPrepaymentPosting(r.companyCode, r.prepaymentNo)
      .then((p) => setState({ posting: p }))
      .catch((e) => setState({ error: e.message }));
  }, [r.id]);
  if (state.loading)
    return (
      <Skeleton variant="lines" rows={3} label={`Reading the flows posted on deal ${r.disbursementNo} from SAP`} />
    );
  if (state.error)
    return (
      <p className="pp-warn">
        The posted flows could not be read from SAP: {state.error}
      </p>
    );
  const { flows, assignment, history = [] } = state.posting;
  const postedAll = history.reduce((s, h) => s + (h.posted || 0), 0);
  const total = flows.reduce((s, f) => s + f.amount, 0);
  return (
    <>
      <h4 className="pp-section">Prepayment Summary</h4>
      <KvGrid
        items={[
          [
            "Customer",
            `${r.customer}${d?.customerName ? ` - ${d.customerName}` : ""}`,
          ],
          ["Sanction No.", dash(r.sanctionNo)],
          ["Disbursement No. (TRM deal)", r.disbursementNo],
          ["Prepayment Type", labelOf(PREPAYMENT_TYPES, r.prepaymentType)],
          [
            r.prepaymentType === FULL
              ? "Revised End Date"
              : "Allocation Method",
            r.prepaymentType === FULL
              ? date(r.revisedEndDate)
              : labelOf(ALLOCATION_METHODS, r.method) || dash(r.method),
          ],
          ["Prepayment Date", date(r.prepaymentDate)],
          ["Prepayment Amount", amt(r.prepay)],
          ["Charges + GST", amt(r.charges + r.gst)],
          ["Total Prepayment Amount", amt(r.total)],
          ["Principal Prepaid (posted)", num(total), "ok"],
          ["Flows Posted", `${flows.length} × 1108`],
          ["Excess When Submitted", amt(r.excess)],
        ]}
      />
      <h4 className="pp-section">
        Posted on the TRM deal · Assignment {assignment}
      </h4>
      {flows.length === 0 ? (
        <p className="pp-warn">
          SAP holds no 1108 flow with Assignment {assignment} on deal{" "}
          {r.disbursementNo}.
        </p>
      ) : (
        <table className="ra-t">
          <thead>
            <tr>
              <th>Payment Date</th>
              <th>Flow</th>
              <th className="r">Amount</th>
              <th>Due Prepaid</th>
              <th className="r">Due Amount</th>
              <th className="r">Due Open Now</th>
            </tr>
          </thead>
          <tbody>
            {flows.map((f) => (
              <tr key={f.flowKey}>
                <td>{date(f.date)}</td>
                <td>
                  {f.flowName ? `${f.flowType} - ${f.flowName}` : f.flowType}
                </td>
                <td className="r ra-alloc">{num(f.amount)}</td>
                <td>
                  {f.due
                    ? `${f.due.flowType} · ${dash(f.due.flowName)} · ${date(f.due.dueDate)}`
                    : "No principal due of this date in T008"}
                </td>
                <td className="r">{f.due ? amt(f.due.amount) : "—"}</td>
                <td className="r">{f.due ? amt(f.due.balance) : "—"}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="pp-total">
              <td colSpan={2}>Total prepaid</td>
              <td className="r">{num(total)}</td>
              <td colSpan={3} />
            </tr>
          </tfoot>
        </table>
      )}
      {history.length > 1 && (
        <>
          <h4 className="pp-section">
            All prepayments on disbursement {r.disbursementNo} ({history.length}
            )
          </h4>
          <table className="ra-t">
            <thead>
              <tr>
                <th>Prepayment No.</th>
                <th>Prepayment Date</th>
                <th>Type</th>
                <th>Method</th>
                <th className="r">Prepayment Amount</th>
                <th>Status</th>
                <th className="r">Principal Posted</th>
                <th>Submitted</th>
              </tr>
            </thead>
            <tbody>
              {history.map((h) => (
                <tr
                  key={h.prepaymentNo}
                  className={h.current ? "pp-current" : ""}
                >
                  <td>
                    {h.prepaymentNo}
                    {h.current && <span className="ra-chip">This one</span>}
                  </td>
                  <td>{date(h.prepaymentDate)}</td>
                  <td>{labelOf(PREPAYMENT_TYPES, h.prepaymentType)}</td>
                  <td>
                    {h.prepaymentType === FULL
                      ? "—"
                      : labelOf(ALLOCATION_METHODS, h.method) || dash(h.method)}
                  </td>
                  <td className="r">{amt(h.prepay)}</td>
                  <td>
                    <StatusBadge tone={PILL_TONE[STATUS_PILL[h.status] || "pending"]}>{REQUEST_STATUS[h.status] || h.status}</StatusBadge>
                  </td>
                  <td className="r">
                    {h.posted === null
                      ? "Not read"
                      : h.posted
                        ? amt(h.posted)
                        : "—"}
                  </td>
                  <td>
                    {dash(h.createdBy)}
                    {h.createdDate ? ` · ${date(h.createdDate)}` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="pp-total">
                <td colSpan={6}>
                  Total principal prepaid on this disbursement
                </td>
                <td className="r">{amt(postedAll)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </>
      )}
    </>
  );
}

/* Two or three figures a row, as the prototype's summary grids. */
function KvGrid({ items }) {
  return (
    <dl className="pp-kv">
      {items.map(([label, value, tone]) => (
        <div key={label} className={label === "Customer" || (typeof value === "string" && value.length > 60) ? "pp-kv-wide" : undefined}>
          <dt>{label}</dt>
          <dd className={tone || ""}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/*
 * One saved request (ZFS_LAS_WEB_T014) in the read-only review: its disbursement, and the
 * receipts left after the customer's earlier pending requests took theirs. A checker gets
 * Approve / Push Back / Reject (never on a request they made or resubmitted); with
 * `resubmit` the maker edits a pushed-back request (against every pending request, as the
 * server checks it); anyone else only sees it.
 */
export function RequestReview({
  book,
  id,
  checker,
  user,
  resubmit,
  onClose,
  onDone,
}) {
  const r = book.requests.find((x) => x.id === id);
  if (!r) return null;
  const d = book.disbursements.find(
    (x) => x.disbursementNo === r.disbursementNo,
  );
  if (!d)
    return (
      <Modal title={`Prepayment ${r.prepaymentNo}`} onClose={onClose}>
        <div className="ra-modal-body pp-dialog">
          <p className="rc-err">
            Disbursement {r.disbursementNo} is not an approved disbursement of
            company code {r.companyCode} in SAP, so this request cannot be
            reviewed.
          </p>
        </div>
      </Modal>
    );
  const base = {
    flows: book.flows,
    receipts: book.receipts,
    pending: resubmit
      ? book.pending
      : book.pending.filter(
          (p) =>
            p.id !== r.id &&
            p.customer === r.customer &&
            p.createdAt < r.createdAt,
        ),
    keyDate: r.prepaymentDate,
  };
  if (resubmit && r.status === "04")
    return (
      <PrepaymentForm
        key={r.id}
        d={d}
        base={base}
        request={r}
        resubmit
        onClose={onClose}
        onDone={onDone}
      />
    );
  const me = String(user?.username || "").toLowerCase();
  const own = !!r.createdBy && r.createdBy === me;
  // A pending row's ChangedBy is the maker who resubmitted it: not its checker either.
  const resubmitter = r.status === "01" && !!r.changedBy && r.changedBy === me;
  return (
    <PrepaymentForm
      key={r.id}
      d={d}
      base={base}
      request={r}
      decide={checker ? { own: own || resubmitter, resubmitter } : undefined}
      onClose={onClose}
      onDone={onDone}
    />
  );
}

/* Create Prepayment for a receipt: its disbursement, or one of those it can pay. Choosing
   another disbursement starts the form again. */
function CreatePrepayment({ choices, initial, ...rest }) {
  const [d, setD] = useState(initial);
  const picker =
    choices.length > 1 ? (
      <label className="field">
        <span>
          Disbursement<em> *</em>
        </span>
        <SearchSelect
          aria-label="Disbursement"
          value={d.disbursementNo}
          onChange={(e) =>
            setD(choices.find((x) => x.disbursementNo === e.target.value))
          }
        >
          {choices.map((x) => (
            <option key={x.disbursementNo} value={x.disbursementNo}>
              {x.disbursementNo} · Sanction {dash(x.sanctionNo)} · O/S{" "}
              {amt(x.osPrincipal)}
            </option>
          ))}
        </SearchSelect>
      </label>
    ) : null;
  return (
    <PrepaymentForm key={d.disbursementNo} d={d} picker={picker} {...rest} />
  );
}

/* A saved request (ZFS_LAS_WEB_T014) → the form it was made with. */
const formOfRequest = (r) => ({
  prepaymentType: r.prepaymentType,
  prepay: num(r.prepay / 100),
  charges: r.charges ? num(r.charges / 100) : "",
  total: "",
  method: r.method || DEFAULT_METHOD,
  revisedEnd: r.revisedEndDate || "",
  driver: "prepay",
});
const EMPTY_FORM = {
  prepaymentType: "",
  prepay: "",
  charges: "",
  total: "",
  method: DEFAULT_METHOD,
  revisedEnd: "",
  driver: "prepay",
};
/* "mixed": a Custom Allocation's rows with different statuses (an Approve that stopped
   part-way; approving it again finishes it). */
export const REQUEST_STATUS = {
  "01": "Pending",
  "02": "Approved",
  "03": "Rejected",
  "04": "Pushed Back",
  mixed: "Partly approved",
};
/* The pill of each status, and its StatusBadge tone (components/Badge.jsx; human, 2026-11-19). */
export const STATUS_PILL = {
  "01": "pending",
  "02": "approved",
  "03": "rejected",
  "04": "pushedback",
  mixed: "pending",
};
export const PILL_TONE = { pending: "amber", approved: "green", rejected: "red", pushedback: "grey" };
/* A decided request: who decided it, and what its remarks are. */
const DECIDED = { "02": "Approved", "03": "Rejected", "04": "Pushed back" };
const REMARKS_LABEL = {
  "03": "Reason for rejection",
  "04": "Push back remarks",
};

/*
 * Create Prepayment for one disbursement. With `request` (a T014 row) it is the checker's
 * review of that request: the same pop-up, every field read-only, worked out again on SAP's
 * latest data, with the checks that decide whether it can be approved (`decide` gives the
 * Approve / Push Back / Reject buttons; without it the decision is only shown). With
 * `resubmit` too it is the maker's edit of a pushed-back request: editable but for its key
 * (type and Prepayment Date), and Confirm resubmits it.
 */
export function PrepaymentForm({
  d,
  picker,
  base,
  onClose,
  onDone,
  request: saved,
  decide,
  resubmit,
  // Values a new request opens with (the Limit Monitoring Report's suggestion).
  start,
}) {
  const { act } = useWorkspace();
  const ctx = { ...base, disbursement: d };
  const ro = !!saved && !resubmit;
  const [form, setForm] = useState(() =>
    saved ? formOfRequest(saved) : { ...EMPTY_FORM, ...start },
  );
  // The checker's decision that needs remarks: "reject" or "pushBack".
  const [deciding, setDeciding] = useState(null);
  // A saved Custom Allocation: the maker's amount on each due, from its T014 rows.
  const [custom, setCustom] = useState(
    () =>
      new Map(
        (saved?.lines || []).map((l) => [
          `${l.dueDate}|${l.flowType}`,
          l.amount,
        ]),
      ),
  );
  const [mtab, setMtab] = useState("details");
  const [review, setReview] = useState(false);
  const [state, setState] = useState({ busy: false, error: "", notice: "" });
  // `followTotal`: a new request's Total Prepayment Amount follows the remaining excess
  // until the maker types a Total or a Prepayment Amount (Limit Monitoring's `start`
  // already names an amount, so it does not follow).
  const auto = useRef({ prepay: "", endTouched: false, followTotal: !saved && !start });
  const sending = useRef(false);

  const rules = {
    prepaymentType: form.prepaymentType,
    method: form.method,
    driver: form.driver,
    prepay: paise(parseAmount(form.prepay)),
    charges: paise(parseAmount(form.charges)),
    total: paise(parseAmount(form.total)),
    revisedEnd: form.revisedEnd,
    custom,
  };
  const w = workOut(rules, ctx);
  const full = form.prepaymentType === FULL;
  const shown = (p) => (p ? num(p / 100) : "");

  /* The remaining amount: all of the available excess, but no more than the principal that
     can still be prepaid plus the charges and their GST. Full Early Repayment keeps its own
     rule (the Prepayment Amount follows the settlement), so it is not filled there. */
  const remaining = Math.max(0, Math.min(w.excess, w.cap + w.charges + w.gst));
  useEffect(() => {
    if (!auto.current.followTotal || full) return;
    const total = shown(remaining);
    setForm((x) =>
      x.driver === "total" && x.total === total
        ? x
        : { ...x, driver: "total", total },
    );
  }, [remaining, full]);

  function edit(patch) {
    setState((s) => ({ ...s, error: "", notice: "" }));
    setReview(false);
    setForm((x) => ({ ...x, ...patch }));
  }
  /* Full Early Repayment: the Prepayment Amount follows the settlement total until the
     maker types more; the auto amount is removed again on Partial. */
  function fillFull(next) {
    if (next.prepaymentType !== FULL || next.driver !== "prepay") return next;
    const s = settlement(base.flows, d, next.revisedEnd || base.keyDate);
    const typed = paise(parseAmount(next.prepay));
    if (
      typed < s.total ||
      (auto.current.prepay && next.prepay === auto.current.prepay)
    ) {
      auto.current.prepay = num(s.total / 100);
      return { ...next, prepay: auto.current.prepay };
    }
    return next;
  }
  /* The Prepayment Type follows the amount (human, 2026-11-11): Full when it covers the
     disbursement's outstanding principal, Partial when less. A pushed-back request keeps its
     own (it is part of its key in T014), and says so when the amount no longer fits it. */
  const outstanding = outstandingPrincipal(base.flows || [], d);
  const enteredPrepay =
    form.driver === "total"
      ? Math.max(0, paise(parseAmount(form.total)) - paise(parseAmount(form.charges)) - w.gst)
      : paise(parseAmount(form.prepay));
  const derivedType = prepaymentTypeOf(enteredPrepay, outstanding);
  const typeMismatch =
    resubmit && derivedType && derivedType !== form.prepaymentType
      ? `This amount makes it a ${labelOf(PREPAYMENT_TYPES, derivedType)}, but a pushed-back request keeps its type (${labelOf(PREPAYMENT_TYPES, form.prepaymentType)}). Enter an amount for that type, or reject it and raise a new request.`
      : "";
  useEffect(() => {
    if (ro || resubmit || !derivedType || derivedType === form.prepaymentType) return;
    onType({ target: { value: derivedType } });
  }, [derivedType, ro, resubmit]);
  function onType(e) {
    const v = e.target.value;
    let next = { ...form, prepaymentType: v };
    // The auto-filled Total gives way to the settlement rule; it comes back on Partial.
    if (v === FULL && auto.current.followTotal)
      next = { ...next, driver: "prepay", total: "" };
    if (v === FULL) {
      if (!auto.current.endTouched || !next.revisedEnd)
        next.revisedEnd = base.keyDate;
      next = fillFull(next);
    } else if (auto.current.prepay && form.prepay === auto.current.prepay) {
      next.prepay = "";
      auto.current.prepay = "";
    }
    edit(next);
  }
  function onRevisedEnd(e) {
    auto.current.endTouched = true;
    edit(fillFull({ ...form, revisedEnd: e.target.value }));
  }
  const commit = (k) => () => {
    const v = parseAmount(form[k]);
    setForm((x) => ({ ...x, [k]: v ? num(v) : "" }));
  };
  function allocate(x) {
    const k = customKey(x);
    const placed = [...custom.values()].reduce((s, v) => s + v, 0);
    const rem = w.prepay - placed + (custom.get(k) || 0);
    if (rem <= 0)
      return setState((s) => ({
        ...s,
        error: "Prepayment amount fully allocated; no balance left.",
      }));
    setCustom((m) => new Map(m).set(k, Math.min(rem, x.balance)));
  }
  function clear(x) {
    setCustom((m) => {
      const n = new Map(m);
      n.delete(customKey(x));
      return n;
    });
  }
  function submit() {
    if (w.problems.length || typeMismatch) {
      setState((s) => ({ ...s, error: w.problems[0] || typeMismatch }));
      return setMtab("details");
    }
    setReview(true);
    setMtab("posting");
  }
  async function confirm() {
    if (sending.current) return;
    sending.current = true;
    setState({ busy: true, error: "", notice: "" });
    const r = requestOf(rules, ctx, w);
    try {
      await act(
        resubmit ? "prepaymentResubmit" : "prepaymentSubmit",
        {
          ...(resubmit && { id: saved.id }),
          companyCode: r.companyCode,
          customer: r.customer,
          sanctionNo: r.sanctionNo,
          disbursementNo: r.disbursementNo,
          prepaymentDate: r.prepaymentDate,
          prepaymentType: r.prepaymentType,
          method: r.method,
          driver: "prepay",
          prepaymentAmount: r.prepaymentAmount,
          charges: r.charges,
          total: r.total,
          revisedEndDate: r.revisedEndDate,
          allocations:
            w.method === CUSTOM
              ? w.dues
                  .filter((x) => x.allocating > 0)
                  .map((x) => ({
                    dueDate: x.dueDate,
                    flowType: x.flowType,
                    amount: x.allocating / 100,
                  }))
              : [],
        },
        false,
      );
      onDone();
    } catch (e) {
      setState({ busy: false, error: e.message, notice: "" });
    } finally {
      sending.current = false;
    }
  }

  /* The checker's checks (the server makes them again on Approve): errors stop Approve. */
  const pendingReview =
    ro && (saved.status === "01" || saved.status === "mixed");
  const checks = [];
  if (pendingReview) {
    for (const p of w.problems) checks.push(["error", p]);
    if (
      !w.problems.length &&
      (w.prepay !== saved.prepay ||
        w.total !== saved.total ||
        w.posted !== saved.allocated)
    )
      checks.push([
        "error",
        `The amounts no longer match SAP's data: now ${amt(w.prepay)} to prepay and ${amt(w.posted)} to post; the request has ${amt(saved.prepay)} and ${amt(saved.allocated)}. Reject it, and the maker raises it again.`,
      ]);
    for (const l of saved.lines || [])
      if (!l.flowType)
        checks.push([
          "error",
          `Its line ${l.lineNo} is on ${date(l.dueDate)}, which is no longer a principal due of this disbursement.`,
        ]);
    if (saved.status === "mixed")
      checks.push([
        "warn",
        "An earlier Approve stopped part-way: some of its rows are already approved. Approve finishes it without posting anything twice.",
      ]);
    if (decide?.own)
      checks.push([
        "error",
        `You ${decide.resubmitter ? "resubmitted" : "created"} this request. Another user has to approve or reject it.`,
      ]);
    // Resubmitted after a Push Back: the checker's earlier remarks stay on the request.
    if (saved.remarks)
      checks.push([
        "warn",
        `Pushed back earlier; the checker's remarks: ${saved.remarks}`,
      ]);
    if (base.pending.length)
      checks.push([
        "warn",
        `${base.pending.length} earlier pending request(s) of this customer share these receipts. Approve in creation order.`,
      ]);
    if (!checks.some(([level]) => level === "error"))
      checks.unshift([
        "ok",
        `All checks passed: ${amt(w.posted)} is placed on ${w.flows.length} due(s) and covered by ${w.view.rows.filter((r) => r.allocating > 0).length} receipt(s).`,
      ]);
  }
  const blocked = checks.some(([level]) => level === "error");
  async function approve() {
    if (sending.current || blocked) return;
    sending.current = true;
    setState({ busy: true, error: "", notice: "" });
    try {
      await act("prepaymentApprove", { id: saved.id }, false);
      onDone();
    } catch (e) {
      setState({ busy: false, error: e.message, notice: "" });
    } finally {
      sending.current = false;
    }
  }
  /* Reject or Push Back, from the remarks pop-up (RemarksDialog: 10 to 200 characters, as the
     server checks them); SAP saves them with the status in one PATCH, so a failure changes
     neither. A refusal is thrown back to the pop-up, which shows it and keeps the remarks. */
  async function decideWithRemarks(why) {
    if (sending.current) throw new Error("A decision is already being sent.");
    sending.current = true;
    setState({ busy: true, error: "", notice: "" });
    try {
      await act(
        deciding === "pushBack" ? "prepaymentPushBack" : "prepaymentReject",
        { id: saved.id, reason: why },
        false,
      );
      onDone();
    } catch (e) {
      setState({ busy: false, error: "", notice: "" });
      throw e;
    } finally {
      sending.current = false;
    }
  }

  const tabs =
    ro && !pendingReview
      ? [["details", "Prepayment Details"]]
      : [
          ["details", "Prepayment Details"],
          ["receipts", "Receipts"],
          ...(full ? [["settlement", "Settlement"]] : []),
          ...(review ? [["posting", "Posting Overview"]] : []),
        ];
  const v = w.view;
  const bad = w.total > 0 && w.total > v.total;
  const note = bad
    ? `Total Prepayment Amount ${amt(w.total)} is more than the available excess ${amt(v.total)} - only ${amt(v.allocating)} can be allocated.`
    : v.hidden
      ? `${v.hidden} receipt${v.hidden === 1 ? "" : "s"} fully used by earlier requests ${v.hidden === 1 ? "is" : "are"} not listed.`
      : "";
  const sub = [
    d.customerName || d.customer,
    `Sanction ${dash(d.sanctionNo)}`,
    `Disbursement ${d.disbursementNo}`,
  ].join("  |  ");
  const request = review ? requestOf(rules, ctx, w) : null;

  return (
    <Modal
      title={
        resubmit
          ? `Edit Prepayment ${saved.prepaymentNo} - Pushed Back`
          : !ro
            ? "Create Prepayment"
            : pendingReview
              ? `Review Prepayment ${saved.prepaymentNo}`
              : `Prepayment ${saved.prepaymentNo} - ${REQUEST_STATUS[saved.status] || saved.status}`
      }
      subtitle={sub}
      onClose={onClose}
      wide="full"
    >
      <div className="pp-tabs tabs" role="tablist">
        {tabs.map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={mtab === id}
            className={mtab === id ? "active" : ""}
            onClick={() => setMtab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="ra-modal-body pp-dialog">
        {mtab === "details" && (
          <>
            {checks.length > 0 && (
              <div className="pp-checks">
                {checks.map(([level, msg], i) => (
                  <p key={i} className={"pp-check " + level}>
                    <b>
                      {level === "ok" ? "✓" : level === "error" ? "✗" : "!"}
                    </b>{" "}
                    {msg}
                  </p>
                ))}
              </div>
            )}
            {resubmit && (
              <div className="notice amber" role="status">
                <span>
                  Pushed back to the maker by {dash(saved.changedBy)}
                  {saved.changedDate ? ` on ${date(saved.changedDate)}` : ""}.
                  Remarks: {dash(saved.remarks)}
                </span>
              </div>
            )}
            {ro && !pendingReview && (
              <KvGrid
                items={[
                  [
                    "Status",
                    REQUEST_STATUS[saved.status] || saved.status,
                    saved.status === "02" ? "ok" : "",
                  ],
                  [
                    `${DECIDED[saved.status] || "Changed"} by`,
                    dash(saved.changedBy),
                  ],
                  [
                    `${DECIDED[saved.status] || "Changed"} on`,
                    saved.changedDate ? date(saved.changedDate) : "—",
                  ],
                  ...(saved.remarks
                    ? [
                        [
                          REMARKS_LABEL[saved.status] || "Checker's remarks",
                          saved.remarks,
                        ],
                      ]
                    : []),
                ]}
              />
            )}
            {saved && (
              <KvGrid
                items={[
                  ["Prepayment No.", saved.prepaymentNo],
                  ["Prepayment Date", date(saved.prepaymentDate)],
                  [
                    "Created by",
                    `${dash(saved.createdBy)}${saved.createdDate ? ` on ${date(saved.createdDate)}` : ""}`,
                  ],
                ]}
              />
            )}
            <h4 className="pp-section">Prepayment Details</h4>
            {/* The checker's review: every field read-only. */}
            <fieldset className="pp-grid pp-fieldset" disabled={ro}>
              {picker}
              <label className="field">
                <span>Prepayment Type</span>
                {/* Worked out from the amount, never picked (human, 2026-11-11). A pushed-back
                    request keeps its type: it is part of its key in T014. */}
                <input
                  readOnly
                  aria-readonly="true"
                  tabIndex={-1}
                  aria-label="Prepayment Type"
                  data-type={form.prepaymentType || undefined}
                  placeholder="Set by the amount"
                  value={labelOf(PREPAYMENT_TYPES, form.prepaymentType)}
                  aria-invalid={!!typeMismatch || undefined}
                  data-tip={
                    outstanding > 0
                      ? `Full Early Repayment when the amount covers the outstanding principal of ${num(outstanding / 100)}; Partial Prepayment when it is less.`
                      : "This disbursement has no outstanding principal."
                  }
                />
                {typeMismatch && (
                  <small role="alert" className="pp-type-note">
                    {typeMismatch}
                  </small>
                )}
              </label>
              <label className="field">
                <span>Available Excess</span>
                <input
                  readOnly
                  aria-label="Available Excess"
                  className="pp-num"
                  value={amt(w.excess)}
                />
              </label>
              {!picker && <span />}
              <label className="field">
                <span>Total Prepayment Amount</span>
                <input
                  aria-label="Total Prepayment Amount"
                  className="pp-num"
                  inputMode="decimal"
                  placeholder="e.g. 10L, 1.5Cr"
                  value={form.driver === "total" ? form.total : shown(w.total)}
                  onChange={(e) => {
                    auto.current.followTotal = false;
                    edit({ driver: "total", total: e.target.value });
                  }}
                  onBlur={commit("total")}
                />
              </label>
              <label className="field">
                <span>Prepayment Charges</span>
                <input
                  aria-label="Prepayment Charges"
                  className="pp-num"
                  inputMode="decimal"
                  value={form.charges}
                  onChange={(e) => edit({ charges: e.target.value })}
                  onBlur={commit("charges")}
                />
              </label>
              <label className="field">
                <span>GST Applied</span>
                <input
                  readOnly
                  aria-label="GST Applied"
                  className="pp-num"
                  value={amt(w.gst)}
                />
              </label>
              <label className="field">
                <span>
                  Prepayment Amount<em> *</em>
                </span>
                <input
                  aria-label="Prepayment Amount"
                  className="pp-num"
                  inputMode="decimal"
                  readOnly={form.driver === "total"}
                  value={
                    form.driver === "total" ? shown(w.prepay) : form.prepay
                  }
                  onChange={(e) => {
                    auto.current.followTotal = false;
                    edit({ driver: "prepay", prepay: e.target.value });
                  }}
                  onBlur={() => form.driver === "prepay" && commit("prepay")()}
                />
              </label>
              {/* No Allocation Method field (human, 2026-11-12: "Remove that Allocation Method
                  field in Prepayment"): a partial prepayment takes the default, Oldest Dues First
                  (DEFAULT_METHOD); a pushed-back request keeps the method it was raised with. */}
              {full && (
                <label className="field">
                  <span>
                    Revised End Date<em> *</em>
                  </span>
                  <input
                    type="date"
                    aria-label="Revised End Date"
                    value={form.revisedEnd}
                    onChange={onRevisedEnd}
                  />
                </label>
              )}
            </fieldset>
            {(state.error || (!ro && w.warning)) && (
              <p className="pp-warn" role="alert">
                {state.error || w.warning}
              </p>
            )}

            {ro && !pendingReview ? (
              <>
                {saved.lines?.length > 0 && (
                  <>
                    <h4 className="pp-section">Custom Allocation</h4>
                    <table className="ra-t">
                      <thead>
                        <tr>
                          <th>Line (Serial No.)</th>
                          <th>Due Date</th>
                          <th className="r">Amount</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {saved.lines.map((l) => (
                          <tr key={l.lineNo}>
                            <td>{l.lineNo}</td>
                            <td>{date(l.dueDate)}</td>
                            <td className="r">{amt(l.amount)}</td>
                            <td>{REQUEST_STATUS[l.status] || l.status}</td>
                          </tr>
                        ))}
                      </tbody>
                      <TableTotals
                        rows={saved.lines}
                        columns={[
                          null,
                          null,
                          { key: "amount", export: (r) => r.amount / 100 },
                          null,
                        ]}
                      />
                    </table>
                  </>
                )}
                {saved.status === "02" ? (
                  <PostingDetail request={saved} d={d} />
                ) : (
                  <p className="pp-hint">
                    Nothing was posted: the request was{" "}
                    {saved.status === "04"
                      ? "pushed back to the maker"
                      : "rejected"}
                    .
                  </p>
                )}
              </>
            ) : (
              <>
                <h4 className="pp-section">Cash Flow</h4>
                <table className="ra-t">
                  <thead>
                    <tr>
                      <th>Due Date</th>
                      <th>Flow</th>
                      <th>Description</th>
                      <th className="r">Amount Due</th>
                      <th className="r">Allocated</th>
                      <th className="r">Balance</th>
                      <th>Status</th>
                      {!full && !ro && w.method === CUSTOM && <th />}
                    </tr>
                  </thead>
                  <tbody>
                    {w.dues.map((x) => (
                      <tr key={x.id}>
                        <td>{date(x.dueDate)}</td>
                        <td>{x.flowType}</td>
                        <td>{dash(x.flowName)}</td>
                        <td className="r">{amt(x.amount)}</td>
                        <td className={"r" + (x.allocating ? " ra-alloc" : "")}>
                          {amt(x.allocating)}
                        </td>
                        <td className="r">{amt(x.balance - x.allocating)}</td>
                        <td>{statusPill(x)}</td>
                        {!full && !ro && w.method === CUSTOM && (
                          <td className="pp-row-actions">
                            <button
                              type="button"
                              className="rc-row-action"
                              onClick={() => allocate(x)}
                            >
                              Allocate
                            </button>
                            {x.allocating > 0 && (
                              <button
                                type="button"
                                className="rc-row-action"
                                onClick={() => clear(x)}
                              >
                                Clear
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                    {w.dues.length === 0 && (
                      <tr>
                        <td colSpan={8} className="pp-empty">
                          No principal dues available to prepay (only
                          installments after the Prepayment Date count for a
                          partial prepayment).
                        </td>
                      </tr>
                    )}
                  </tbody>
                  <TableTotals
                    rows={w.dues}
                    columns={[
                      null,
                      null,
                      null,
                      { key: "amount", export: (r) => r.amount / 100 },
                      {
                        key: "allocating",
                        export: (r) => (r.allocating || 0) / 100,
                      },
                      {
                        key: "remaining",
                        export: (r) => (r.balance - (r.allocating || 0)) / 100,
                      },
                      null,
                      ...(!full && !ro && w.method === CUSTOM ? [null] : []),
                    ]}
                  />
                </table>
                {!full && w.interest.length > 0 && (
                  <>
                    <h4 className="pp-section">Interest Breakdown</h4>
                    <table className="ra-t">
                      <thead>
                        <tr>
                          <th>Interest Period</th>
                          <th>Due Date</th>
                          <th className="r">Interest</th>
                          <th className="r">Paid</th>
                          <th className="r">Balance</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {w.interest.map((x) => (
                          <tr key={x.id}>
                            <td>
                              {x.calcFrom
                                ? `${date(x.calcFrom)} to ${date(x.calcTo)}`
                                : "—"}
                            </td>
                            <td>{date(x.dueDate)}</td>
                            <td className="r">{amt(x.amount)}</td>
                            <td className="r">{amt(x.allocated)}</td>
                            <td className="r">{amt(x.balance)}</td>
                            <td>{x.due ? "Due" : "Upcoming"}</td>
                          </tr>
                        ))}
                      </tbody>
                      <TableTotals
                        rows={w.interest}
                        columns={[
                          null,
                          null,
                          { key: "amount", export: (r) => r.amount / 100 },
                          { key: "allocated", export: (r) => (r.allocated || 0) / 100 },
                          { key: "balance", export: (r) => r.balance / 100 },
                          null,
                        ]}
                      />
                    </table>
                    <p className="pp-hint">
                      Open interest on this disbursement, as SAP holds it. A
                      partial prepayment posts principal only; SAP recalculates
                      the interest on the reduced principal once it is posted.
                    </p>
                  </>
                )}
              </>
            )}
          </>
        )}

        {mtab === "receipts" && (
          <>
            <h4 className="pp-section">
              Total available for prepayment = {amt(v.total)}
            </h4>
            <table className="ra-t">
              <thead>
                <tr>
                  <th>Receipt No.</th>
                  <th>Receipt Date</th>
                  <th className="r">Receipt Amount</th>
                  <th className="r">Already Allocated</th>
                  <th className="r">Balance</th>
                  <th className="r">Allocating Now</th>
                  <th className="r">Remaining After</th>
                </tr>
              </thead>
              <tbody>
                {v.rows.map((r) => (
                  <tr key={r.id}>
                    <td>{r.srNo}</td>
                    <td>{date(r.date)}</td>
                    <td className="r">{amt(r.amount)}</td>
                    <td className="r">{amt(r.amount - r.available)}</td>
                    <td className="r">{amt(r.available)}</td>
                    <td className={"r" + (r.allocating ? " pp-green" : "")}>
                      {r.allocating ? amt(r.allocating) : "-"}
                    </td>
                    <td className="r">{amt(r.available - r.allocating)}</td>
                  </tr>
                ))}
                {v.rows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="pp-empty">
                      No available receipts for this disbursement.
                    </td>
                  </tr>
                )}
              </tbody>
              {v.rows.length > 0 && (
                <tfoot>
                  <tr className="pp-total">
                    <td colSpan={2}>Total Available for Prepayment</td>
                    <td className="r">
                      {amt(v.rows.reduce((s, r) => s + r.amount, 0))}
                    </td>
                    <td className="r">
                      {amt(
                        v.rows.reduce((s, r) => s + r.amount - r.available, 0),
                      )}
                    </td>
                    <td className="r">{amt(v.total)}</td>
                    <td className="r pp-green">{amt(v.allocating)}</td>
                    <td className="r">{amt(v.total - v.allocating)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
            {note && <p className={"pp-note" + (bad ? " bad" : "")}>{note}</p>}
          </>
        )}

        {mtab === "settlement" && w.settle && (
          <>
            <h4 className="pp-section">Full Early Repayment — settlement</h4>
            <KvGrid
              items={[
                ["Revised End Date", date(w.settle.endDate)],
                ["Outstanding Principal", amt(w.settle.principal)],
                ["Interest Already Due", amt(w.settle.interestDue)],
                [
                  "Interest Accrued to Revised End Date",
                  amt(w.settle.interestAccrued),
                ],
                ["Total Interest", amt(w.settle.interest)],
                [
                  "Total to Settle (Principal + Interest)",
                  amt(w.settle.total),
                  "ok",
                ],
              ]}
            />
            <p className="pp-hint">
              Interest comes from the loan's own interest flows: a flow whose
              period ends on or before the Revised End Date is due in full, and
              the period that contains the Revised End Date is charged only for
              the days up to it. Flows after that date are cancelled. This is an
              estimate — the system recalculates the exact figure when the
              request is approved.
            </p>
            {w.settle.noPeriod && (
              <p className="pp-warn">
                Some interest flows ending after the Revised End Date carry no
                calculation period, so interest accrued up to that date could
                not be worked out here.
              </p>
            )}
          </>
        )}

        {mtab === "posting" && request && (
          <>
            <h4 className="pp-section">Prepayment Summary</h4>
            <KvGrid
              items={[
                [
                  "Prepayment Type",
                  labelOf(PREPAYMENT_TYPES, form.prepaymentType),
                ],
                ["Prepayment Date", date(base.keyDate)],
                full
                  ? ["Revised End Date", date(form.revisedEnd)]
                  : [
                      "Allocation Method",
                      labelOf(ALLOCATION_METHODS, w.method),
                    ],
                ["Prepayment Amount", amt(w.prepay)],
                ["Charges + GST", amt(w.charges + w.gst)],
                ["Total Prepayment Amount", amt(w.total), "ok"],
                ["Available Excess", amt(w.excess)],
                // What the checker's Approve posts on the TRM deal: a 1108 main flow per due, principal only.
                [
                  "On approval: TRM Main Flows (1108)",
                  `${w.flows.length} on deal ${d.disbursementNo}: ${amt(w.posted)}`,
                ],
              ]}
            />
            <h4 className="pp-section">Receipts to be consumed</h4>
            <table className="ra-t">
              <thead>
                <tr>
                  <th>Receipt ID</th>
                  <th className="r">Amount Applied</th>
                </tr>
              </thead>
              <tbody>
                {request.receipts.map((r) => (
                  <tr key={r.srNo}>
                    <td>{r.srNo}</td>
                    <td className="r">{num(r.amount)}</td>
                  </tr>
                ))}
                {request.receipts.length === 0 && (
                  <tr>
                    <td colSpan={2} className="pp-empty">
                      No receipts required.
                    </td>
                  </tr>
                )}
              </tbody>
              <TableTotals
                rows={request.receipts}
                columns={[null, { key: "amount" }]}
              />
            </table>
            <h4 className="pp-section">Dues to be allocated</h4>
            <table className="ra-t">
              <thead>
                <tr>
                  <th>Due Date</th>
                  <th>Flow</th>
                  <th className="r">Amount Applied</th>
                </tr>
              </thead>
              <tbody>
                {w.dues
                  // Posted as 1108 flows: the principal only (interest is not posted yet).
                  .filter(
                    (x) => x.allocating > 0 && (!x.kind || x.kind === "P"),
                  )
                  .map((x) => (
                    <tr key={x.id}>
                      <td>{date(x.dueDate)}</td>
                      <td>{dash(x.flowName)}</td>
                      <td className="r">{amt(x.allocating)}</td>
                    </tr>
                  ))}
              </tbody>
              <TableTotals
                rows={w.dues.filter(
                  (x) => x.allocating > 0 && (!x.kind || x.kind === "P"),
                )}
                columns={[
                  null,
                  null,
                  { key: "allocating", export: (r) => r.allocating / 100 },
                ]}
              />
            </table>
            {state.error && (
              <p className="pp-warn" role="alert">
                {state.error}
              </p>
            )}
          </>
        )}
        {saved?.id && (
          <section className="pp-pushbacks" aria-label="Pushbacks">
            <h4>Pushbacks</h4>
            <PushbackLog type="PREPAYMENT" id={saved.id} />
          </section>
        )}
      </div>
      {/* Reject and Pushback ask for their remarks in their own pop-up (human, 2026-11-05),
          over this view; SAP saves them with the status in one PATCH. */}
      {deciding && (
        <RemarksDialog
          kind={deciding === "pushBack" ? "pushback" : "reject"}
          record={`prepayment ${saved.prepaymentNo || ""}`.trim()}
          label={deciding === "pushBack" ? "Pushback Remarks" : "Rejection Reason"}
          placeholder={
            deciding === "pushBack"
              ? "What the maker should change before resubmitting (10 to 200 characters)"
              : "Reason for rejecting this prepayment (10 to 200 characters)"
          }
          minLength={10}
          maxLength={200}
          onSubmit={decideWithRemarks}
          onClose={() => setDeciding(null)}
        />
      )}
      <footer className="modal-foot ra-foot">
        <small />
        <div>
          <Button
            type="button"
            secondary
            onClick={onClose}
            disabled={state.busy}
          >
            {ro ? "Close" : "Cancel"}
          </Button>
          {ro ? (
            pendingReview &&
            decide &&
            (
              <>
                <Button
                  type="button"
                  secondary
                  danger
                  onClick={() => (
                    setDeciding("reject"),
                    setState((s) => ({ ...s, error: "" }))
                  )}
                  disabled={state.busy || decide.own}
                >
                  Reject
                </Button>
                {/* Not on a request an Approve left part-way: some of its flows are posted. */}
                <Button
                  type="button"
                  warning
                  onClick={() => (
                    setDeciding("pushBack"),
                    setState((s) => ({ ...s, error: "" }))
                  )}
                  disabled={state.busy || decide.own || saved.status !== "01"}
                  title="Return the request to the maker to edit and resubmit"
                >
                  Pushback
                </Button>
                <Button
                  type="button"
                  onClick={approve}
                  loading={state.busy}
                  disabled={blocked}
                  title={
                    blocked
                      ? checks.find(([l]) => l === "error")?.[1]
                      : undefined
                  }
                >
                  {state.busy ? "Approving…" : "Approve"}
                </Button>
              </>
            )
          ) : review ? (
            <>
              <Button
                type="button"
                secondary
                onClick={() => (setReview(false), setMtab("details"))}
                disabled={state.busy}
              >
                Back to Edit
              </Button>
              <Button type="button" onClick={confirm} loading={state.busy}>
                {resubmit
                  ? state.busy
                    ? "Resubmitting…"
                    : "Resubmit"
                  : state.busy
                    ? "Confirming…"
                    : "Confirm"}
              </Button>
            </>
          ) : (
            <Button type="button" onClick={submit}>
              Submit
            </Button>
          )}
        </div>
      </footer>
    </Modal>
  );
}

/* Refund (human, 2026-11-17: "the refund pop up must show customer detials and other also and for the same
   customer show all the reciepts together with a tree structure so that he can even refund all together"):
   the customer's details from SAP, then the customer (the tree's root, with every receipt chosen at once)
   and each receipt with an excess beneath it, each with a tick and its refund amount (all of its excess by
   default, or less). One request to the checker for the receipts ticked (refund-requests.controller.mjs);
   nothing is refunded or mailed until the checker approves it (RefundRequests.jsx). A receipt already
   awaiting the checker cannot be ticked. */
function RefundDialog({ receipt: start, receipts, waiting = new Set(), companyCode, asOf, onClose, onDone }) {
  const list = receipts.length ? receipts : [start];
  // Opened from the customer's row: every receipt not awaiting the checker, ticked.
  const [picked, setPicked] = useState(() => new Set((start.pickAll ? list.map((r) => r.id) : [start.id]).filter((id) => !waiting.has(id))));
  // The refund amount is typed once, on the customer's row; null means all of the ticked receipts' excess.
  const [typed, setTyped] = useState(null);
  const [open, setOpen] = useState(true);
  const customer = useCustomerDetails(start.customer);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(null);
  const free = list.filter((r) => !waiting.has(r.id));
  const chosen = list.filter((r) => picked.has(r.id));
  /* FIFO (human, 2026-11-19): the typed amount is taken from the ticked receipts oldest first, each one's excess
     in full before the next receipt's; the refund lines are what each receipt gives. */
  const byAge = [...chosen].sort((a, b) => new Date(a.date) - new Date(b.date) || String(a.srNo).localeCompare(String(b.srNo)));
  const pool = byAge.reduce((t, r) => t + r.remaining, 0);
  const typedPaise = typed == null ? pool : paise(parseAmount(typed));
  const problem =
    typed == null
      ? ""
      : typedPaise == null || !(typedPaise > 0)
        ? "Enter an amount more than 0."
        : typedPaise > pool
          ? `No more than the excess, ${amt(pool)}.`
          : "";
  const problems = problem ? [problem] : [];
  const total = problem ? 0 : typedPaise;
  const allocated = {};
  let left = problem ? 0 : total;
  for (const r of byAge) {
    const take = Math.min(r.remaining, left);
    allocated[r.id] = take;
    left -= take;
  }
  const lines = byAge.filter((r) => allocated[r.id] > 0);
  const excess = list.reduce((t, r) => t + r.remaining, 0);
  const allPicked = free.length > 0 && free.every((r) => picked.has(r.id));
  const toggle = (id) => setPicked((x) => (x.has(id) ? new Set([...x].filter((y) => y !== id)) : new Set([...x, id])));
  const toggleAll = () => setPicked(allPicked ? new Set() : new Set(free.map((r) => r.id)));
  async function confirm() {
    if (!chosen.length || problems.length || busy) return;
    setBusy(true);
    setError("");
    try {
      setDone(
        await requestRefund({
          companyCode,
          asOf,
          lines: lines.map((r) => ({ receiptId: r.id, amount: allocated[r.id] / 100, receipt: r })),
        }),
      );
    } catch (e) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal wide title="Refund" onClose={done ? onDone : onClose}>
      <div className="modal-body rf-body">
        {/* The customer, as SAP holds the business partner: the refund pop-ups' card. */}
        <RefundCustomerCard customerNo={start.customer} customerName={start.customerName} companyCode={companyCode} customer={customer} />
        {/* What is there to refund, and what is chosen. */}
        {!done && (
          <div className="rf-summary" aria-label="Refund summary">
            <div>
              <span>Total Excess</span>
              <b>₹ {amt(excess)}</b>
            </div>
            <div>
              <span>Receipts Selected</span>
              <b>
                {chosen.length} of {list.length}
              </b>
            </div>
            <div className="rf-total">
              <span>Refund Amount</span>
              <b>₹ {amt(total)}</b>
            </div>
          </div>
        )}
        {done ? (
          <p className="notice info rf-done" role="status">
            {done.message}
          </p>
        ) : (
          <div className="rf-tree" role="tree" aria-label="The customer's receipts">
            <div className="rf-row rf-head">
              <span />
              <span>Receipt</span>
              <span>Sanction / Disbursement</span>
              <span className="num">Receipt Amount</span>
              <span className="num">Kept for Dues</span>
              <span className="num">Excess</span>
              <span className="num">Refund Amount (₹)</span>
            </div>
            {/* The root: the customer, ticking every receipt at once. */}
            <div className="rf-row rf-root" role="treeitem" aria-expanded={open}>
              <span>
                <input type="checkbox" aria-label="Refund every receipt" checked={allPicked} disabled={!free.length} onChange={toggleAll} />
              </span>
              <span>
                <button type="button" className="text-button rf-toggle" onClick={() => setOpen((o) => !o)} aria-label={open ? "Collapse" : "Expand"}>
                  {open ? "▾" : "▸"}
                </button>
                <b>{start.customerName || start.customer}</b> <small className="muted">{list.length} receipt{list.length === 1 ? "" : "s"}</small>
              </span>
              <span />
              <span className="num">{amt(list.reduce((t, r) => t + r.amount, 0))}</span>
              <span className="num">{amt(list.reduce((t, r) => t + (r.dues || 0), 0))}</span>
              <span className="num">
                <b>{amt(excess)}</b>
              </span>
              <span className="num">
                <input
                  aria-label="Refund amount of the customer"
                  inputMode="decimal"
                  value={typed ?? num(pool / 100)}
                  disabled={!chosen.length}
                  aria-invalid={!!problem}
                  onChange={(e) => setTyped(e.target.value)}
                />
                {problem && <small className="rc-err">{problem}</small>}
              </span>
            </div>
            {open &&
              list.map((r) => {
                const blocked = waiting.has(r.id);
                const on = picked.has(r.id);
                return (
                  <div key={r.id} className={"rf-row rf-leaf" + (blocked ? " blocked" : "")} role="treeitem">
                    <span>
                      <input type="checkbox" aria-label={`Refund receipt ${r.srNo}`} checked={on} disabled={blocked} onChange={() => toggle(r.id)} />
                    </span>
                    <span>
                      <b>{r.srNo}</b> <small className="muted">{date(r.date)}{r.utrNo ? ` · UTR ${r.utrNo}` : ""}</small>
                      {blocked && <small className="rf-wait">Awaiting the checker</small>}
                    </span>
                    <span>
                      {dash(r.sanctionNo)} / {dash(r.disbursementNo)}
                    </span>
                    <span className="num">{amt(r.amount)}</span>
                    <span className="num">{amt(r.dues || 0)}</span>
                    <span className="num">{amt(r.remaining)}</span>
                    <span className="num">{on && allocated[r.id] > 0 ? amt(allocated[r.id]) : ""}</span>
                  </div>
                );
              })}
          </div>
        )}
        {error && (
          <p className="rc-err" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className="modal-foot">
        {done ? (
          <Button onClick={onDone}>Close</Button>
        ) : (
          <>
            <Button secondary onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button onClick={confirm} loading={busy} disabled={!chosen.length || !!problems.length || busy}>
              Send for Approval{lines.length > 1 ? ` (${lines.length} receipts, ${amt(total)})` : ""}
            </Button>
          </>
        )}
      </footer>
    </Modal>
  );
}
