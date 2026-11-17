/*
 * The Payment Monitor page (human, 2026-11-17), after the SAP program ZFS_DEMO_R010 "Payment
 * Monitor": the disbursement flows of LAS's drawdown deals and the payment of each, from the
 * OData V4 service ZFS_SB_PAYMENTMONITOR_O4_API (service "paymentMonitor" in
 * config/sap-services.json). What R010 does and where LAS takes it from:
 *
 *   the flows        ZFS_CDS_RAP_004 (every row) → PaymentMonitor, limited to the TRM product
 *                    types LAS's drawdowns are made with (config/product-types.json
 *                    drawdownProductType: 23A, 23E, 23F) and to one company code when given
 *   To be posted /   a row whose payment request (PAYRQ) has no clearing document is to be
 *   Posted           posted; one with a ClearingDocument is posted (R010's two tabs)
 *   Initiate payment POST_LC_FLOWS: BAPI_PAYMENTREQ_STARTPAYMENT on the flow's payment request,
 *                    a test run first, then the payment run → the bound action InitiatePayment
 *                    (SAP runs both steps; it refuses a flow without a payment request, msg 112,
 *                    and one already cleared, msg 113). The checker's only (controller). As the
 *                    payment monitor app (fi-paymon_v001.html, createPaymentViaOData): one
 *                    transaction at a time, InitiatePayment for each of its selected flows in
 *                    turn, stopping at the first SAP refuses
 *   VIEW_TXN / BP /  FTR_DISPLAY, the partner, FB03 → shown as the row's deal, partner and
 *   VIEW_ACC_DOC     accounting document; no SAP GUI is opened from the browser
 *
 * The service has no idempotency key: when SAP's answer to InitiatePayment is lost, the payment
 * run may or may not have started, so it is not retried and the message says to read again.
 */
import { DomainError } from "../../services/index.mjs";
import { PRODUCT_TYPES } from "../../../src/utils/productTypes.js";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readAll } from "./security-class.mjs";

export const PAYMENT_MONITOR_SET = "PaymentMonitor";
export const INITIATE_PAYMENT = "com.sap.gateway.srvd_a2x.zfs_sd_paymentmonitor.v0001.InitiatePayment";

const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v ?? "").replace(/'/g, "''");
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* The TRM product types of LAS's drawdown deals, once each, in configuration order. */
export const drawdownProductTypes = (products = PRODUCT_TYPES) => [...new Set(products.map((p) => text(p.drawdownProductType)).filter(Boolean))];

/* The fields the page uses (SAP__Messages and the payee's bank details left out). */
export const PAYMENT_MONITOR_SELECT = [
  "PositionGuid",
  "CompanyCode",
  "CompanyName",
  "FinancialTransaction",
  "ActivityText",
  "Partner",
  "PartnerName",
  "ProductType",
  "ProductTypeText",
  "TransactionType",
  "TransactionTypeText",
  "StartDate",
  "EndDate",
  "DueDate",
  "FlowType",
  "FlowTypeText",
  "Amount",
  "Currency",
  "AccountingDocument",
  "FiscalYear",
  "PaymentRequest",
  "PaymentDueDate",
  "PayeeName",
  "AccountId",
  "HouseBank",
  "PayerAccount",
  "PartnerBankType",
  "PayeeBankCountry",
  "PayeeAccount",
  "PayeeBankNumber",
  "PayeeBankKey",
  "AccountHolder",
  "ClearingDate",
  "ClearingDocument",
].join(",");

/* The $filter: the drawdown product types, and the company code when one is given. */
export function paymentMonitorFilter({ companyCode } = {}, productTypes = drawdownProductTypes()) {
  const code = text(companyCode);
  if (code && !/^[A-Z0-9]{1,4}$/i.test(code)) throw new DomainError("Enter a company code of up to 4 characters.");
  if (!productTypes.length) throw new DomainError("No drawdown product type is configured (config/product-types.json).", 500);
  const types = `(${productTypes.map((t) => `ProductType eq '${quote(t)}'`).join(" or ")})`;
  return code ? `CompanyCode eq '${quote(code.toUpperCase())}' and ${types}` : types;
}

/* SAP's "" for "none", R010's blank, as null for a date. */
const dateOf = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(text(v)) ? text(v) : null);
/* SAP's names with their codes ("9990 - …"): the text after the code. */
const nameOf = (v, code) => text(v).replace(new RegExp(`^0*${text(code).replace(/^0+/, "")}\\s*-\\s*`), "") || text(v);

/* One PaymentMonitor row, in LAS's names. */
export function paymentRowOf(r) {
  const clearingDocument = text(r.ClearingDocument);
  const paymentRequest = text(r.PaymentRequest);
  return {
    id: text(r.PositionGuid),
    companyCode: text(r.CompanyCode),
    companyName: nameOf(r.CompanyName, r.CompanyCode),
    deal: text(r.FinancialTransaction),
    activity: text(r.ActivityText),
    partner: text(r.Partner),
    partnerName: nameOf(r.PartnerName, r.Partner),
    productType: text(r.ProductType),
    productTypeName: nameOf(r.ProductTypeText, r.ProductType),
    transactionType: text(r.TransactionType),
    transactionTypeName: nameOf(r.TransactionTypeText, r.TransactionType),
    startDate: dateOf(r.StartDate),
    endDate: dateOf(r.EndDate),
    dueDate: dateOf(r.DueDate),
    flowType: text(r.FlowType),
    flowName: text(r.FlowTypeText),
    amount: r.Amount === null || r.Amount === undefined || r.Amount === "" ? null : Number(r.Amount),
    currency: text(r.Currency),
    accountingDocument: text(r.AccountingDocument),
    // "0" when SAP has no TRM document for the flow (the view's outer join).
    fiscalYear: /^0*$/.test(text(r.FiscalYear)) ? "" : text(r.FiscalYear),
    paymentRequest,
    paymentDueDate: dateOf(r.PaymentDueDate),
    payeeName: text(r.PayeeName),
    // The payment's bank details (PAYRQ), for the Initiate Payment sheet.
    accountId: text(r.AccountId),
    houseBank: text(r.HouseBank),
    payerAccount: text(r.PayerAccount),
    partnerBank: text(r.PartnerBankType),
    bankCountry: text(r.PayeeBankCountry),
    payeeAccount: text(r.PayeeAccount),
    payeeBankNumber: text(r.PayeeBankNumber),
    bankKey: text(r.PayeeBankKey),
    accountHolder: text(r.AccountHolder),
    clearingDate: dateOf(r.ClearingDate),
    clearingDocument,
    posted: !!clearingDocument,
    // What Initiate payment can act on: a payment request not yet cleared (R010's POST_LC_FLOWS).
    payable: !!paymentRequest && !clearingDocument,
  };
}

/* The rows by tab, each by due date then deal. */
export function splitPayments(rows) {
  const byDue = (a, b) => String(a.dueDate || "").localeCompare(String(b.dueDate || "")) || a.deal.localeCompare(b.deal);
  return {
    toPost: rows.filter((r) => !r.posted).sort(byDue),
    posted: rows.filter((r) => r.posted).sort(byDue),
  };
}

/* The Payment Monitor of a company code (every company when blank), from SAP now. */
export async function readPaymentMonitor(service, query = {}) {
  const productTypes = drawdownProductTypes();
  const filter = paymentMonitorFilter(query, productTypes);
  const rows = await readAll(
    service,
    PAYMENT_MONITOR_SET,
    `$filter=${encodeURIComponent(filter)}&$select=${PAYMENT_MONITOR_SELECT}`,
    "payment monitor",
  );
  return { productTypes, ...splitPayments(rows.map(paymentRowOf)) };
}

/* InitiatePayment for one flow (its PositionGuid). Throws SAP's refusal, or that the answer was
   lost and the payment run may have started. */
async function initiateOne(service, guid) {
  const res = await sapRequest(service, "POST", `${PAYMENT_MONITOR_SET}(PositionGuid=${guid})/${INITIATE_PAYMENT}`, "", {});
  if (res.status === 200 || res.status === 201 || res.status === 204) {
    console.log(`[Payment Monitor] InitiatePayment ${guid}: HTTP ${res.status}`);
    return res.body && typeof res.body === "object" && res.body.PositionGuid ? paymentRowOf(res.body) : null;
  }
  if (res.status === 502 || res.status === 504) {
    console.error(`[Payment Monitor] InitiatePayment ${guid}: no answer from SAP (HTTP ${res.status}); the payment run may or may not have started.`);
    throw Object.assign(
      new DomainError(`SAP did not answer, so the payment run may or may not have started. ${odataErrorMessage(res.body)} Refresh the Payment Monitor before trying again.`, 503),
      { lost: true },
    );
  }
  throw new DomainError(`SAP did not start the payment: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
}

/*
 * Initiate payment for one transaction's selected flows (`ids`, or one `id`): InitiatePayment on
 * each in turn, as the payment monitor app does. SAP checks each payment request (present, not
 * cleared), runs the test run and then the payment run. Stops at the first flow SAP refuses, or
 * whose answer is lost, and says how many were paid before it; never retried. Returns the rows as
 * SAP answers them after the run.
 */
export async function initiatePayment(service, { id, ids } = {}) {
  const list = (Array.isArray(ids) ? ids : [id]).map(text).filter(Boolean);
  if (!list.length || list.some((g) => !GUID.test(g))) throw new DomainError("Select a flow to pay (its SAP position GUID).");
  if (new Set(list).size !== list.length) throw new DomainError("A flow was selected twice.");
  if (list.length > 50) throw new DomainError("Initiate payment for up to 50 flows at a time.");
  const rows = [];
  for (const guid of list.map((g) => g.toLowerCase())) {
    try {
      rows.push(await initiateOne(service, guid));
    } catch (e) {
      if (rows.length) e.message = `${rows.length} of ${list.length} flows were sent to SAP's payment run, then: ${e.message}`;
      throw e;
    }
  }
  return { row: rows[0] ?? null, rows };
}
