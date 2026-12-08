/*
 * Sale of Securities (docs/SALE-OF-SECURITIES.md): every sale request of a company code as SAP holds it
 * (T019/T020), with TPI's change of account holder and sale order beside it. Raised from Limit
 * Monitoring's Authority to Sell (pages/sale/SaleRequestDialog.jsx). Two stages (human, 2026-11-17):
 *
 *   Collateral Invocation  the shares move to the lender's demat
 *     Invocation Approval    01 Raised: a checker approves (units per line) or rejects (reason)
 *     Invocation in Progress 02 Approved (TPI not yet taken: Send to TPI retries it), 03 Transfer Initiated
 *   Collateral Sale        TPI has the broker sell them
 *     Ready for Sale         04 Transferred: the maker initiates the sale (every transferred share)
 *     Sale Approval          09 Sale Raised: a checker approves (the order goes to TPI) or rejects (back to 04)
 *     Sale in Progress       10 Sale Initiated: with TPI
 *     Awaiting Receipt       05 Sold (TPI's figures and payment): the maker's Upload Receipt opens Create
 *                            Receipt with TPI's payment filled in; the receipt checker's approval of it
 *                            settles the sale (T003, T001) and allocates the proceeds (human, 2026-11-19:
 *                            no Receipt or Settle button here any more; sap/sale-settlement.mjs)
 *   Completed              06 Settled, 07 Rejected, 08 Cancelled
 *
 * Update from TPI copies TPI's outcomes into SAP (sale-request.controller.mjs postSaleSync).
 */
import React, { useEffect, useState } from "react";
import { SearchSelect } from "../components/Combo.jsx";
import { RefreshCw } from "lucide-react";
import {
  approveSale,
  approveSaleOrder,
  getCompanyCodes,
  getSaleRequests,
  initiateSale,
  rejectSale,
  rejectSaleOrder,
  syncSales,
} from "../api/endpoints.js";
import { handOff } from "../utils/handoff.js";
import { utrTypeLabel } from "./collections/receiptCodes.js";
import { StatusBadge } from "../components/Badge.jsx";
import { Button } from "../components/Button.jsx";
import { Modal } from "../components/Modal.jsx";
import { Panel } from "../components/Panel.jsx";
import { RemarksDialog } from "../components/RemarksDialog.jsx";
import { PushbackLog } from "../components/PushbackLog.jsx";
import { Table } from "../components/Table.jsx";
import { Skeleton } from "../components/Skeleton.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { DEFAULT_COMPANY_CODE } from "../utils/companyCode.js";
import { date, num } from "../utils/format.js";
import { RefundCustomerCard, useCustomerDetails } from "./collections/RefundRequests.jsx";
import "./collections/collections.css";

const VIEWS = {
  todo: { title: "Invocation Approval", statuses: ["01"] },
  progress: { title: "Invocation in Progress", statuses: ["02", "03"] },
  ready: { title: "Ready for Sale", hint: "Invocation completed", statuses: ["04"] },
  saleTodo: { title: "Sale Approval", statuses: ["09"] },
  saleProgress: { title: "Sale in Progress", statuses: ["10"] },
  settle: { title: "Awaiting Receipt", hint: "Sold: receipt, then settlement", statuses: ["05"] },
  done: { title: "Completed", statuses: ["06", "07", "08"] },
};
/* The page's two stages, each with its views (human, 2026-11-17: company code on the left, the two
   buttons Invocation and Sale, the stage's views under them, the list on the right). */
const STAGES = {
  invocation: {
    label: "Invocation",
    title: "Invocation of Securities",
    subtitle:
      "Sale requests raised from Limit Monitoring's Authority to Sell. A checker's approval sends TPI the change of account holder: the shares move to the lender's demat.",
    views: ["todo", "progress", "ready"],
  },
  sale: {
    label: "Sale",
    title: "Sale of Securities",
    subtitle:
      "Once the shares are in the lender's demat, the maker initiates the sale, a checker approves it and TPI sells them. For a sold sale the maker uploads the proceeds' receipt; its approval settles the sale.",
    views: ["saleTodo", "saleProgress", "settle", "done"],
  },
};
const stageOf = (view) => Object.keys(STAGES).find((k) => STAGES[k].views.includes(view));
const TONE = { "01": "amber", "02": "amber", "03": "amber", "04": "green", "05": "green", "06": "green", "07": "red", "08": "", "09": "amber", "10": "amber" };
const TPI_TEXT = { "03": "Transfer Initiated", "04": "Transferred", "07": "Transfer Rejected" };
const ORDER_TEXT = { "03": "Sale Initiated", "05": "Sold", "07": "Sale Rejected" };
/* TPI's word on a request: its sale order once there is one, else its transfer. */
const tpiText = (s) =>
  s.order ? ORDER_TEXT[s.order.status] || s.order.status : s.tpi ? TPI_TEXT[s.tpi.status] || s.tpi.status : s.status === "02" ? "Not sent yet" : "—";
const unpad = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");
/* The proceeds' receipt LAS made from TPI's payment (T019 ReceiptSrNo), as the workspace reads it, or null. */
const receiptOf = (receipts, s) =>
  /[1-9]/.test(s.receiptSrNo || "")
    ? (receipts || []).find((r) => r.companyCode === s.companyCode && unpad(r.srNo) === unpad(s.receiptSrNo)) || { srNo: s.receiptSrNo, missing: true }
    : null;
/* What the receipt of a Sold sale waits on, in words (human, 2026-11-17: "so that no user is confused what next
   is to be done"). An approved one has settled the sale; one still here (05) did not finish settling. */
const RECEIPT_STEP = {
  Pending: { tone: "amber", text: "Awaiting the receipt checker's approval; approving it settles the sale" },
  Approved: { tone: "amber", text: "Approved, but the sale did not settle: Update from Depository settles it" },
  Allocated: { tone: "amber", text: "Approved, but the sale did not settle: Update from Depository settles it" },
  Rejected: { tone: "red", text: "Rejected: upload the receipt again" },
  Reversed: { tone: "red", text: "Returned to the maker: correct it on Collections" },
};
/* A receipt that frees the sale for another upload. */
const reupload = (r) => !r || r.status === "Rejected";
/* TPI's payment of a sold sale's proceeds: UTR, date, and the net of its sold lines (TPI's order, else SAP's lines). */
function proceedsOf(s) {
  const o = s.order || {};
  const sold = (o.lines || []).filter((l) => l.status === "05");
  const net = sold.length ? sold.reduce((t, l) => t + (Number(l.netAmount) || 0), 0) : s.lines.reduce((t, l) => t + (Number(l.netAmount) || 0), 0);
  const day = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || "")) && !/^0000/.test(String(v)) ? String(v).slice(0, 10) : "");
  return {
    utrType: String(o.utrType || "").trim(),
    utrNo: String(o.utrNo || "").trim(),
    date: day(o.paymentDate) || day(o.settlementDate) || day(s.lines.find((l) => day(l.settlementDate))?.settlementDate),
    amount: Math.round(net * 100) / 100,
    contractNote: o.contractNote || s.lines.find((l) => l.contractNote)?.contractNote || "",
  };
}
const dash = (v) => (v === undefined || v === null || v === "" ? "—" : v);

export function SalePage() {
  const { checker, maker, data, go } = useWorkspace();
  const [companies, setCompanies] = useState([]);
  const [companyCode, setCompanyCode] = useState(DEFAULT_COMPANY_CODE);
  const [view, setView] = useState("todo");
  const [list, setList] = useState({ requests: null, error: "", tpiError: "" });
  const [note, setNote] = useState(null);
  const [busy, setBusy] = useState("");
  const [open, setOpen] = useState(null);
  const [rejecting, setRejecting] = useState(null);

  useEffect(() => {
    getCompanyCodes().then((r) => setCompanies((r.records || []).map((c) => ({ code: c.code, name: c.name }))), () => {});
  }, []);
  async function load() {
    if (!companyCode) return;
    setList((x) => ({ ...x, error: "" }));
    try {
      const r = await getSaleRequests(companyCode);
      setList({ requests: r.requests || [], error: "", tpiError: r.tpiError || "" });
    } catch (e) {
      setList({ requests: [], error: e.message || String(e), tpiError: "" });
    }
  }
  useEffect(() => {
    load();
  }, [companyCode]);

  async function run(key, fn) {
    setBusy(key);
    setNote(null);
    try {
      const r = await fn();
      setNote({ message: r.message });
    } catch (e) {
      setNote({ error: e.message || String(e) });
    } finally {
      setBusy("");
      load();
    }
  }
  const all = list.requests || [];
  const shown = all.filter((s) => VIEWS[view].statuses.includes(s.status));
  const count = (k) => all.filter((s) => VIEWS[k].statuses.includes(s.status)).length;
  const stage = stageOf(view);
  // Open work in a stage (Completed is not counted on its button).
  const stageCount = (k) => STAGES[k].views.filter((v) => v !== "done").reduce((t, v) => t + count(v), 0);

  const cols = [
    { key: "saleReqNo", label: "Sale Request No.", render: (s) => <b>{unpad(s.saleReqNo)}</b>, export: (s) => s.saleReqNo },
    { key: "status", label: "Status", render: (s) => <StatusBadge tone={TONE[s.status]}>{s.statusText}</StatusBadge>, export: (s) => s.statusText },
    { key: "customer", label: "Customer No.", render: (s) => unpad(s.customerNo), export: (s) => s.customerNo },
    { key: "customerName", label: "Customer Name", render: (s) => dash(s.customerName) },
    { key: "sanctionNo", label: "Sanction No.", render: (s) => dash(s.sanctionNo) },
    { key: "lines", label: "Securities", render: (s) => s.lines.map((l) => `${l.security} × ${num(l.approvedQty || l.proposedQty)}`).join(", ") },
    { key: "shortfall", label: "Shortfall (₹)", numeric: true, render: (s) => num(s.shortfall), export: (s) => s.shortfall },
    { key: "tpi", label: "TPI", render: tpiText, export: tpiText },
    { key: "createdBy", label: "Raised By", render: (s) => `${dash(s.createdBy)} · ${date(s.createdOn)}` },
    // The proceeds' receipt, where a sale has one (To Settle, Completed).
    ...(["settle", "done"].includes(view)
      ? [
          {
            key: "receipt",
            label: "Receipt",
            // The number alone; its status has a column of its own (human, 2026-11-19: no clutter beside the number).
            render: (s) => {
              const r = receiptOf(data?.receipts, s);
              return r ? <b className="sl-receipt-cell">{unpad(r.srNo)}</b> : "—";
            },
            export: (s) => receiptOf(data?.receipts, s)?.srNo || "",
          },
          {
            key: "receiptStatus",
            label: "Receipt Status",
            render: (s) => {
              const r = receiptOf(data?.receipts, s);
              // Nothing uploaded yet: a quiet grey pill, not a warning.
              if (!r) return s.status === "05" ? <StatusBadge tone="grey">Not uploaded</StatusBadge> : "—";
              // The receipt's own status, in that status's colour (Allocated green, Pending amber…).
              return r.missing ? "—" : <StatusBadge>{r.status}</StatusBadge>;
            },
            export: (s) => {
              const r = receiptOf(data?.receipts, s);
              return r ? (r.missing ? "" : r.status) : s.status === "05" ? "Not uploaded" : "";
            },
          },
        ]
      : []),
  ];
  return (
    <div className="rc-workflow sl-page">
      <header className="sl-head">
        <div>
          <h2>{STAGES[stage].title}</h2>
          <p>{STAGES[stage].subtitle}</p>
        </div>
        <Button secondary small onClick={() => run("sync", () => syncSales(companyCode))} loading={busy === "sync"} tip="Copy TPI's Transferred / Sold / Rejected into SAP">
          <RefreshCw size={13} /> Update from Depository
        </Button>
      </header>
      <aside className="sl-side">
        <label className="sl-company">
          <span>Company Code</span>
          <SearchSelect value={companyCode} onChange={(e) => setCompanyCode(e.target.value)}>
            {(companies.length ? companies : [{ code: DEFAULT_COMPANY_CODE }]).map((c) => (
              <option key={c.code} value={c.code}>
                {c.name ? `${c.code} - ${c.name}` : c.code}
              </option>
            ))}
          </SearchSelect>
        </label>
        <div className="sl-stages" role="tablist" aria-label="Stage">
          {Object.entries(STAGES).map(([k, st]) => (
            <button key={k} type="button" role="tab" aria-selected={stage === k} className={stage === k ? "active" : ""} onClick={() => stage !== k && setView(st.views[0])}>
              {st.label}
              {stageCount(k) > 0 && <span className="ra-count">{stageCount(k)}</span>}
            </button>
          ))}
        </div>
        <nav className="sl-views" aria-label={STAGES[stage].title}>
          {STAGES[stage].views.map((k) => (
            <button key={k} type="button" aria-current={view === k ? "page" : undefined} className={view === k ? "active" : ""} onClick={() => setView(k)}>
              <span>
                {VIEWS[k].title}
                {VIEWS[k].hint && <small>{VIEWS[k].hint}</small>}
              </span>
              <span className="ra-count">{count(k)}</span>
            </button>
          ))}
        </nav>
      </aside>
      <Panel
        className="rc-card sl-main"
        title={VIEWS[view].title}
        action={
          <Button secondary small onClick={load}>
            Refresh
          </Button>
        }
      >
        {note?.message && (
          <p className="notice info" role="status">
            {note.message}
          </p>
        )}
        {(note?.error || list.error) && (
          <p className="rc-err" role="alert">
            {note?.error || list.error}
          </p>
        )}
        {list.tpiError && (
          <p className="notice amber" role="note">
            TPI could not be read ({list.tpiError}).
          </p>
        )}
        {/* The first read from SAP and TPI: the table's shape, not an empty table. */}
        {list.requests === null ? (
          <Skeleton variant="table" rows={6} cols={8} label="Reading the sale requests from SAP" />
        ) : (
          <Table cols={cols} rows={shown.map((s) => ({ ...s, id: s.id }))} name="Sale requests" onRow={(s) => setOpen(s)} />
        )}
      </Panel>
      {open && (
        <SaleView
          sale={open}
          receipt={receiptOf(data?.receipts, open)}
          onUploadReceipt={() => {
            // Create Receipt opens with TPI's payment filled in (CreateReceiptTab.jsx prefill, purpose 04).
            const s = open,
              pay = proceedsOf(s);
            handOff("receipt", {
              companyCode: s.companyCode,
              sanctionNo: s.sanctionNo,
              customerName: s.customerName,
              saleReqNo: unpad(s.saleReqNo),
              amount: pay.amount,
              utrType: pay.utrType,
              utrNo: pay.utrNo,
              date: pay.date,
            });
            setOpen(null);
            go("collections");
          }}
          checker={checker}
          maker={maker}
          busy={!!busy}
          onClose={() => setOpen(null)}
          onApprove={(lines) => {
            const s = open;
            setOpen(null);
            run(s.id, () => approveSale({ companyCode: s.companyCode, saleReqNo: s.saleReqNo, lines }));
          }}
          onReject={() => {
            setRejecting({ sale: open, stage: open.status === "09" ? "sale" : "invocation" });
            setOpen(null);
          }}
          onInitiate={(remarks) => {
            const s = open;
            setOpen(null);
            run(s.id, () => initiateSale({ companyCode: s.companyCode, saleReqNo: s.saleReqNo, remarks }));
          }}
          onApproveSale={() => {
            const s = open;
            setOpen(null);
            run(s.id, () => approveSaleOrder({ companyCode: s.companyCode, saleReqNo: s.saleReqNo }));
          }}
        />
      )}
      {rejecting && (
        <RemarksDialog
          kind="reject"
          record={`${rejecting.stage === "sale" ? "the sale of " : ""}sale request ${unpad(rejecting.sale.saleReqNo)}`}
          label="Reason for rejecting"
          minLength={10}
          onClose={() => setRejecting(null)}
          onSubmit={(remarks) => {
            const { sale: s, stage } = rejecting;
            setRejecting(null);
            const reject = stage === "sale" ? rejectSaleOrder : rejectSale;
            return run(s.id, () => reject({ companyCode: s.companyCode, saleReqNo: s.saleReqNo, remarks }));
          }}
        />
      )}
    </div>
  );
}

/* One sale request: the customer, the facility's figures, each line (the checker sets the approved
   units of a Raised one), TPI's transfer and sale order; the step its status waits on. */
function SaleView({ sale: s, receipt, onUploadReceipt, checker, maker, busy, onClose, onApprove, onReject, onInitiate, onApproveSale }) {
  const customer = useCustomerDetails(s.customerNo);
  const decides = checker && s.status === "01";
  const retry = checker && s.status === "02";
  // The Collateral Sale: the maker initiates (04), a checker approves or rejects it (09).
  const initiates = maker && s.status === "04";
  const decidesSale = checker && s.status === "09";
  const [saleRemarks, setSaleRemarks] = useState("");
  const orderLine = (l) =>
    s.order?.lines?.find((x) => unpad(x.lineNo) === unpad(l.collLineNo)) || s.order?.lines?.find((x) => unpad(x.security) === unpad(l.security));
  const [units, setUnits] = useState(() => Object.fromEntries(s.lines.map((l) => [l.lineNum, String(l.approvedQty || l.proposedQty)])));
  const bad = s.lines.filter((l) => {
    const q = Number(units[l.lineNum]);
    return !Number.isInteger(q) || q < 0 || q > l.pledgedQty;
  });
  // By LineNo; else by security (an older pledge: TPI numbers its line itself, not as T003).
  const tpiLine = (l) => s.tpi?.lines?.find((x) => unpad(x.lineNo) === unpad(l.collLineNo)) || s.tpi?.lines?.find((x) => unpad(x.security) === unpad(l.security));
  // A Sold sale (human, 2026-11-19): TPI's payment shown; the maker uploads it as the proceeds' receipt
  // (Upload Receipt → Collections, filled in); the receipt checker's approval settles the sale.
  const soldSale = s.status === "05";
  const pay = soldSale ? proceedsOf(s) : null;
  const uploads = soldSale && maker && reupload(receipt);
  const soldLines = s.lines.filter((l) => l.approvedQty > 0);
  return (
    <Modal wide title="Sale of Securities" onClose={onClose}>
      <div className="modal-body rf-body sl-body">
        <RefundCustomerCard customerNo={s.customerNo} customerName={s.customerName} companyCode={s.companyCode} customer={customer} />
        <div className="rf-summary sl-summary">
          <div>
            <span>Sale Request</span>
            <b>{unpad(s.saleReqNo)}</b>
          </div>
          <div>
            <span>Status</span>
            <b>
              <StatusBadge tone={TONE[s.status]}>{s.statusText}</StatusBadge>
            </b>
          </div>
          <div>
            <span>Sanction · Os Amt</span>
            <b>
              {dash(s.sanctionNo)} · ₹ {num(s.osAmount)}
            </b>
          </div>
          <div className="rf-total">
            <span>Shortfall</span>
            <b>₹ {num(s.shortfall)}</b>
          </div>
        </div>
        {s.remarks && (
          <p className="notice amber" role="note">
            {s.remarks}
          </p>
        )}
        <details className="sl-pushbacks">
          <summary>Pushbacks</summary>
          <PushbackLog type="SALE" id={`${s.companyCode}/${s.saleReqNo}`} />
        </details>
        <div className="rf-tree" role="table" aria-label="Lines">
          <div className="rf-row sl-row rf-head" role="row">
            <span>Security</span>
            <span className="num">Pledged</span>
            <span className="num">Price (₹)</span>
            <span className="num">Proposed</span>
            <span className="num">{decides ? "Approve Units" : "Approved"}</span>
            <span className="num">TPI</span>
          </div>
          {s.lines.map((l) => (
            <div key={l.lineNum} className="rf-row sl-row" role="row">
              <span>
                <b>{l.security}</b> <small className="muted">{l.isin} · line {unpad(l.collLineNo)}</small>
              </span>
              <span className="num">{num(l.pledgedQty)}</span>
              <span className="num">{num(l.price)}</span>
              <span className="num">{num(l.proposedQty)}</span>
              <span className="num">
                {decides ? (
                  <input
                    aria-label={`Approved units of ${l.security}`}
                    inputMode="numeric"
                    value={units[l.lineNum]}
                    onChange={(e) => setUnits((x) => ({ ...x, [l.lineNum]: e.target.value.replace(/[^\d]/g, "") }))}
                  />
                ) : (
                  num(l.approvedQty)
                )}
              </span>
              <span className="num">
                {orderLine(l)
                  ? `${ORDER_TEXT[orderLine(l).status] || orderLine(l).status}${orderLine(l).soldQuantity != null ? ` · ${num(orderLine(l).soldQuantity)}` : ""}`
                  : tpiLine(l)
                    ? TPI_TEXT[tpiLine(l).status] || tpiLine(l).status
                    : "—"}
              </span>
            </div>
          ))}
        </div>
        {/* TPI's transfer and sale in one strip (human, 2026-11-20: no scroll in this pop-up). */}
        {(s.tpi || s.order) && (
          <dl className="sl-proceeds sl-status">
            {s.tpi && (
              <div>
                <dt>TPI</dt>
                <dd>
                  {TPI_TEXT[s.tpi.status] || s.tpi.status}
                  {s.tpi.tpiRef ? ` · ref ${s.tpi.tpiRef}` : ""}
                  {s.tpi.rejectReason ? ` · ${s.tpi.rejectReason}` : ""} · New holder's demat: {dash(s.targetDemat)}
                </dd>
              </div>
            )}
            {s.order && (
              <div>
                <dt>TPI sale</dt>
                <dd>
                  {ORDER_TEXT[s.order.status] || s.order.status}
                  {s.order.attempt > 1 ? ` (attempt ${s.order.attempt})` : ""}
                  {s.order.brokerRef ? ` · broker ref ${s.order.brokerRef}` : ""}
                  {s.order.contractNote ? ` · contract note ${s.order.contractNote}` : ""}
                  {s.order.rejectReason ? ` · ${s.order.rejectReason}` : ""}
                </dd>
              </div>
            )}
          </dl>
        )}
        {retry && <p className="notice amber">Approved in SAP, but TPI has not taken the change of account holder yet: Send to TPI retries it.</p>}
        {initiates && (
          <section className="sl-settle" aria-label="Initiate sale">
            <h4>Initiate Sale</h4>
            <p className="panel-note">
              Ownership is transferred: the shares are in the lender's demat ({dash(s.targetDemat)}). Every transferred share is put up for sale; after a checker approves, TPI has the broker sell them.
            </p>
            <label className="field">
              <span>Remarks (optional)</span>
              <input value={saleRemarks} maxLength={255} onChange={(e) => setSaleRemarks(e.target.value)} />
            </label>
          </section>
        )}
        {decidesSale && (
          <p className="notice info" role="note">
            The maker asks to sell every transferred share. Approve sends the sale order to TPI; Reject returns it to the maker.
          </p>
        )}
        {/* A Sold sale: TPI's figures and payment (read only), and where its receipt stands. */}
        {soldSale && (
          <section className="sl-settle" aria-label="Sale proceeds">
            <h4>Sale proceeds (from TPI)</h4>
            <div className="rf-tree" role="table">
              <div className="rf-row sl-settle-row rf-head" role="row">
                <span>Security</span>
                <span className="num">Moved</span>
                <span className="num">Units Sold</span>
                <span className="num">Rate (₹)</span>
                <span className="num">Charges (₹)</span>
              </div>
              {soldLines.map((l) => (
                <div key={l.lineNum} className="rf-row sl-settle-row" role="row">
                  <span>
                    <b>{l.security}</b> <small className="muted">line {unpad(l.collLineNo)}</small>
                  </span>
                  <span className="num">{num(l.transferredQty || l.approvedQty)}</span>
                  <span className="num">{num(l.soldQty)}</span>
                  <span className="num">{num(l.saleRate)}</span>
                  <span className="num">{num(l.charges)}</span>
                </div>
              ))}
            </div>
            {/* One compact strip; a long value is cut short and read in full on hover. */}
            <dl className="sl-proceeds">
              <div>
                <dt>UTR{pay.utrNo && pay.utrType ? ` · ${utrTypeLabel(pay.utrType) || pay.utrType}` : ""}</dt>
                <dd title={pay.utrNo || undefined}>{pay.utrNo || "Not given by TPI"}</dd>
              </div>
              <div>
                <dt>Payment Date</dt>
                <dd>{pay.date ? date(pay.date) : "—"}</dd>
              </div>
              <div>
                <dt>Contract Note</dt>
                <dd title={pay.contractNote || undefined}>{dash(pay.contractNote)}</dd>
              </div>
              <div className="sl-proceeds-net">
                <dt>Net Proceeds</dt>
                <dd>₹ {num(pay.amount)}</dd>
              </div>
            </dl>
            {receipt?.missing ? (
              <p className="panel-note">Receipt {unpad(receipt.srNo)} is in SAP but not loaded here yet. Refresh the page to see its status.</p>
            ) : receipt ? (
              <div className="sl-proceeds-receipt">
                <span>
                  Receipt <b>{unpad(receipt.srNo)}</b>
                  <i>·</i>₹ {num(receipt.amount)}
                  <i>·</i>UTR {receipt.utrNo}
                </span>
                <StatusBadge tone={RECEIPT_STEP[receipt.status]?.tone}>{RECEIPT_STEP[receipt.status]?.text || receipt.status}</StatusBadge>
              </div>
            ) : (
              <p className="panel-note">
                {maker
                  ? "Upload Receipt opens Create Receipt with TPI's payment filled in. Once a checker approves the receipt, the sale is settled (the sold shares come off the sanction's collateral) and the proceeds are allocated."
                  : "Waiting for the maker to upload the proceeds' receipt. Approving that receipt (Collections) settles the sale."}
              </p>
            )}
          </section>
        )}
      </div>
      <footer className="modal-foot">
        <Button secondary onClick={onClose}>
          Close
        </Button>
        {uploads && (
          <div className="button-row">
            <Button onClick={onUploadReceipt} disabled={busy || !(pay.amount > 0)} tip={pay.amount > 0 ? "" : "TPI has given no net proceeds for this sale yet"}>
              Upload Receipt
            </Button>
          </div>
        )}
        {initiates && (
          <div className="button-row">
            <Button onClick={() => onInitiate(saleRemarks.trim())} loading={busy} disabled={busy}>
              Initiate Sale
            </Button>
          </div>
        )}
        {decidesSale && (
          <div className="button-row">
            <Button secondary onClick={onReject} disabled={busy}>
              Reject Sale
            </Button>
            <Button onClick={onApproveSale} loading={busy} disabled={busy}>
              Approve Sale
            </Button>
          </div>
        )}
        {(decides || retry) && (
          <div className="button-row">
            {decides && (
              <Button secondary onClick={onReject} disabled={busy}>
                Reject
              </Button>
            )}
            <Button
              onClick={() => onApprove(s.lines.map((l) => ({ lineNum: l.lineNum, approvedQty: Number(units[l.lineNum]) })))}
              loading={busy}
              disabled={busy || !!bad.length}
            >
              {retry ? "Send to TPI" : "Approve"}
            </Button>
          </div>
        )}
      </footer>
    </Modal>
  );
}
