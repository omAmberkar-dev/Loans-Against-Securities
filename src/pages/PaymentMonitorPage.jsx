/*
 * Payment Monitor (human, 2026-11-17): below Prepayment in the sidebar, after the SAP program
 * ZFS_DEMO_R010 "Payment Monitor" and its web app (fi-paymon_v001.html). The disbursement flows of
 * LAS's drawdown deals (the TRM product types of config/product-types.json) from
 * ZFS_SB_PAYMENTMONITOR_O4_API, on two tabs:
 *
 *   To be posted   flows whose payment request SAP has not cleared. As the app (human, 2026-11-17:
 *                  "bring the same initiate logic and post logic"): a checker ticks one
 *                  transaction (all its flows; ticking another replaces it), the bar shows what is
 *                  selected, Initiate Payment opens the payment sheet (Txn No, amount, payer and
 *                  payee banks), and confirming sends each selected flow to SAP's InitiatePayment in
 *                  turn (test run, then the payment run), stopping at the first SAP refuses. LAS
 *                  then reads again until the transaction shows as posted (30 × 1.5 s, as the app)
 *   Posted         flows SAP shows cleared, with the clearing document and date
 *
 * Company Code opens on 9990 when SAP lists it. Every read is SAP's now
 * (server/integrations/sap/payment-monitor.mjs); LAS keeps nothing.
 */
import React, { useEffect, useMemo, useState } from "react";
import { getCompanyCodes, getPaymentMonitor, initiatePayment } from "../api/endpoints.js";
import { Button } from "../components/Button.jsx";
import { Combo } from "../components/Combo.jsx";
import { Loader } from "../components/Loader.jsx";
import { Modal } from "../components/Modal.jsx";
import { Panel } from "../components/Panel.jsx";
import { RefreshButton } from "../components/RefreshButton.jsx";
import { Table } from "../components/Table.jsx";
import { Tabs } from "../components/Tabs.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { defaultCompanyCode } from "../utils/companyCode.js";
import { date, num } from "../utils/format.js";
import { alphaOut } from "../utils/sapNumber.js";
import { companyOptions } from "./collections/receiptOptions.js";
import "./collections/collections.css";
import "./paymentMonitor.css";

const dash = (v) => (v === undefined || v === null || v === "" ? "—" : v);
const docText = (doc, year) => (doc ? `${alphaOut(doc)}${year ? ` / ${year}` : ""}` : "—");
/* A transaction: its company code and deal (the app's txnKey). */
const txnKey = (r) => `${r.companyCode}|${r.deal}`;
/* The app's wait for the payment to show as posted: 30 reads, 1.5 s apart. */
const WAIT_READS = 30;
const WAIT_MS = 1500;
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/* The columns both tabs share, then each tab's own. */
const BASE_COLS = [
  { key: "deal", label: "Drawdown No", render: (r) => <b>{alphaOut(r.deal)}</b>, export: (r) => alphaOut(r.deal) },
  { key: "partnerName", label: "Customer", render: (r) => `${alphaOut(r.partner)} – ${r.partnerName}`, export: (r) => `${alphaOut(r.partner)} – ${r.partnerName}` },
  { key: "productType", label: "Product type", render: (r) => `${r.productType} – ${r.productTypeName}`, export: (r) => `${r.productType} – ${r.productTypeName}` },
  { key: "flowName", label: "Flow", render: (r) => `${r.flowType} – ${r.flowName}`, export: (r) => `${r.flowType} – ${r.flowName}` },
  { key: "dueDate", label: "Due date", render: (r) => date(r.dueDate), export: (r) => r.dueDate || "" },
  { key: "amount", label: "Amount", render: (r) => num(r.amount) },
  { key: "currency", label: "Currency" },
  { key: "accountingDocument", label: "Accounting doc", render: (r) => docText(r.accountingDocument, r.fiscalYear), export: (r) => docText(r.accountingDocument, r.fiscalYear) },
  { key: "paymentRequest", label: "Payment request", render: (r) => dash(alphaOut(r.paymentRequest)), export: (r) => alphaOut(r.paymentRequest) },
];
const POSTED_COLS = [
  ...BASE_COLS,
  { key: "clearingDocument", label: "Clearing doc", render: (r) => dash(alphaOut(r.clearingDocument)), export: (r) => alphaOut(r.clearingDocument) },
  { key: "clearingDate", label: "Cleared on", render: (r) => date(r.clearingDate), export: (r) => r.clearingDate || "" },
];

/* What is ticked (the app's selectedSummary): transactions, flow lines and totals per currency. */
export function selectedSummary(rows, selected) {
  const picked = rows.filter((r) => selected && txnKey(r) === selected);
  const totals = {};
  for (const r of picked) totals[r.currency || "—"] = (totals[r.currency || "—"] || 0) + (Number(r.amount) || 0);
  return { rows: picked, txnCount: picked.length ? 1 : 0, lineCount: picked.length, totals };
}

export function PaymentMonitorPage() {
  const { checker, setError, setNotice } = useWorkspace();
  const [tab, setTab] = useState("topost");
  const [companyCode, setCompanyCode] = useState("");
  const [companies, setCompanies] = useState({ loading: true });
  const [reads, setReads] = useState(0);
  const [monitor, setMonitor] = useState({ loading: false, error: "", toPost: [], posted: [], productTypes: [] });
  const [selected, setSelected] = useState("");
  const [sheet, setSheet] = useState(null);

  useEffect(() => {
    let live = true;
    getCompanyCodes().then(
      (r) => {
        if (!live) return;
        setCompanies({ records: r.records || [] });
        setCompanyCode((c) => c || defaultCompanyCode(r.records || []));
      },
      (e) => live && setCompanies({ error: e.message || "The company codes could not be loaded." }),
    );
    return () => {
      live = false;
    };
  }, []);

  /* SAP's Payment Monitor for the company code; read again on a change or Refresh. */
  useEffect(() => {
    if (!companyCode) return undefined;
    let live = true;
    setMonitor((m) => ({ ...m, loading: true, error: "" }));
    getPaymentMonitor(companyCode).then(
      (r) => live && setMonitor({ loading: false, error: "", toPost: r.toPost || [], posted: r.posted || [], productTypes: r.productTypes || [] }),
      (e) => live && setMonitor({ loading: false, error: e.message || "SAP's Payment Monitor could not be read.", toPost: [], posted: [], productTypes: [] }),
    );
    return () => {
      live = false;
    };
  }, [companyCode, reads]);
  // A new company code or read starts with nothing ticked that is no longer to be posted.
  useEffect(() => {
    if (selected && !monitor.toPost.some((r) => txnKey(r) === selected)) setSelected("");
  }, [monitor.toPost, selected]);

  const summary = useMemo(() => selectedSummary(monitor.toPost, selected), [monitor.toPost, selected]);
  /* The app's checkbox: one transaction at a time; ticking it again clears it. */
  const toggle = (r) => setSelected((s) => (s === txnKey(r) ? "" : txnKey(r)));
  const toPostCols = checker
    ? [
        {
          key: "select",
          label: "",
          render: (r) => (
            <input
              type="checkbox"
              aria-label={`Select drawdown ${alphaOut(r.deal)}`}
              checked={txnKey(r) === selected}
              onClick={(e) => e.stopPropagation()}
              onChange={() => toggle(r)}
            />
          ),
        },
        ...BASE_COLS,
      ]
    : BASE_COLS;

  /* Initiate payment confirmed: each selected flow to SAP in turn, then wait for it to post. */
  async function pay(rows) {
    const deal = alphaOut(rows[0].deal);
    await initiatePayment(rows.map((r) => r.id));
    setNotice(`Payment request accepted for Txn ${deal}. Waiting for completion…`);
    let posted = false;
    for (let i = 0; i < WAIT_READS && !posted; i++) {
      await pause(WAIT_MS);
      const r = await getPaymentMonitor(companyCode).catch(() => null);
      posted = !!r?.posted?.some((x) => x.companyCode === rows[0].companyCode && x.deal === rows[0].deal);
    }
    setSheet(null);
    setSelected("");
    setReads((n) => n + 1);
    if (posted) setNotice(`Payment initiated successfully for Txn ${deal}.`);
    else setNotice(`SAP accepted the payment for Txn ${deal}, but it does not show as posted yet. Refresh in a moment.`);
  }

  const rows = tab === "posted" ? monitor.posted : monitor.toPost;
  const types = monitor.productTypes.join(", ");
  return (
    <div className="rc-workflow">
      <Panel
        title="Payment Monitor"
        action={
          <div style={{ display: "flex", gap: 8, alignItems: "center", minWidth: 280 }}>
            <Combo
              label="Company Code"
              options={companyOptions(companies.records || [])}
              value={companyCode}
              onChange={setCompanyCode}
              busy={companies.loading}
              placeholder={companies.error ? "Company codes unavailable" : "Company Code"}
            />
            <RefreshButton onRefresh={() => setReads((n) => n + 1)} />
          </div>
        }
      >
        <p className="panel-note">
          Disbursement flows of the drawdown deals{types ? ` (product types ${types})` : ""}, as SAP's payment monitor shows them.
        </p>
        {companies.error && <p className="error" role="alert">{companies.error}</p>}
        <Tabs
          items={[
            ["topost", `To be posted (${monitor.toPost.length})`],
            ["posted", `Posted (${monitor.posted.length})`],
          ]}
          active={tab}
          onSelect={setTab}
        />
        {tab === "topost" && checker && (
          <div className="pm-post-bar" role="status">
            <span>
              {summary.txnCount ? (
                <>
                  <b>{summary.txnCount}</b> transaction selected • <b>{summary.lineCount}</b> flow line(s)
                  {Object.entries(summary.totals).map(([cur, amt]) => (
                    <span key={cur}>
                      {" "}
                      • <b>{num(amt)}</b> {cur}
                    </span>
                  ))}
                </>
              ) : (
                "No transactions selected"
              )}
            </span>
            <Button type="button" disabled={summary.txnCount !== 1} onClick={() => setSheet(summary.rows)}>
              Initiate Payment
            </Button>
          </div>
        )}
        {monitor.loading ? (
          <Loader label="Reading SAP's payment monitor" />
        ) : monitor.error ? (
          <p className="error" role="alert">{monitor.error}</p>
        ) : (
          <Table
            key={tab}
            layoutId={`payment-monitor-${tab}`}
            name={tab === "posted" ? "Posted payments" : "Payments to be posted"}
            cols={tab === "posted" ? POSTED_COLS : toPostCols}
            rows={rows}
            rowKey={(r) => r.id}
            exportLabel
            initialPageSize={15}
            initialSort={[{ col: "dueDate", desc: false }]}
            emptyMessage={
              tab === "posted"
                ? "SAP shows no cleared payment for the drawdown deals of this company code."
                : "SAP shows no disbursement flow waiting for payment for the drawdown deals of this company code."
            }
          />
        )}
      </Panel>
      {sheet && <InitiatePaymentModal rows={sheet} onClose={() => setSheet(null)} onConfirm={pay} onError={setError} />}
    </div>
  );
}

/* The app's payment sheet: "Do you really want to initiate the payment?" with the transaction,
   its amount and the payer's and payee's bank details, as SAP's payment request holds them. */
function InitiatePaymentModal({ rows, onClose, onConfirm, onError }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const t = rows[0];
  const amount = rows.reduce((a, r) => a + (Number(r.amount) || 0), 0);
  async function confirm() {
    setBusy(true);
    setError("");
    try {
      await onConfirm(rows);
    } catch (e) {
      const message = `Payment failed: ${e.message || "SAP did not start the payment."}`;
      setError(message);
      onError?.(message);
      setBusy(false);
    }
  }
  const line = (label, value, section = "") => (
    <div className="pm-sheet-row" key={`${section}${label}`}>
      <span>{label}</span>
      <b>{dash(value)}</b>
    </div>
  );
  return (
    <Modal title="Initiate Payment" subtitle={`Txn ${alphaOut(t.deal)} · ${t.partnerName}`} onClose={busy ? () => {} : onClose}>
      <div className="ra-modal-body">
        <p className="pm-question">Do you really want to initiate the payment?</p>
        <div className="pm-sheet">
          {line("Txn No", alphaOut(t.deal))}
          <div className="pm-sheet-row">
            <span>Amt</span>
            <b>{num(amount)}</b>
            <span>Curr</span>
            <b>{dash(t.currency)}</b>
          </div>
          <div className="pm-sheet-head">Payer</div>
          {line("Bank Name", t.houseBank, "payer")}
          {line("Account Number", t.payerAccount, "payer")}
          {line("Account holder", t.accountHolder, "payer")}
          {line("House Bank", t.houseBank)}
          {line("Acc ID", t.accountId)}
          {line("Bank Country", t.bankCountry)}
          <div className="pm-sheet-head">Payee</div>
          {line("Bank Name", t.bankKey || t.partnerBank, "payee")}
          {line("Account Number", t.payeeAccount, "payee")}
          {line("Account holder", t.payeeName, "payee")}
          {line("Partner Bank", t.partnerBank)}
          {line("Bank Key", t.bankKey)}
        </div>
        {!t.paymentRequest && (
          <p className="panel-note" role="note">
            SAP has no payment request for this transaction, so it will refuse the payment.
          </p>
        )}
        {error && <p className="error" role="alert">{error}</p>}
      </div>
      <footer className="modal-foot ra-foot">
        <small>
          {rows.length} flow line(s). SAP runs a test run first and starts the payment run only when it passes. This is a real payment.
        </small>
        <div>
          <Button type="button" secondary onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" onClick={confirm} loading={busy}>
            {busy ? "Posting…" : "Initiate Payment"}
          </Button>
        </div>
      </footer>
    </Modal>
  );
}
