/*
 * The Payment Monitor page (human, 2026-11-17), after the SAP program ZFS_DEMO_R010 "Payment
 * Monitor", paying LAS's drawdown disbursements with F110 (human, 2026-11-17: "Currently the payment
 * montior odata for f111 but we have to do is F110 ... all the transaction posted Tbb1 will show in
 * to be posted once f110 done for that flow then will go to posted tab"). From the OData V4 service
 * ZFS_SB_F110PAYMENT_O4_API (service "f110Payment" in config/sap-services.json):
 *
 *   the rows         F110Payment: each disbursement flow (MM1106-) of a TRM deal that TBB1 has
 *                    posted, as its subledger line in the TBB1 document (customer or supplier;
 *                    reversed documents left out), limited to the TRM product types LAS's drawdowns
 *                    are made with (config/product-types.json drawdownProductType: 23A, 23E, 23F)
 *                    and to one company code when given. Key: company code, TBB1 document, fiscal
 *                    year, line item
 *   To be posted /   the line is open / cleared: its ClearingDocument is the F110 payment document
 *   Posted           (e.g. TBB1 0600000251 paid by F110 2000000227, run 20261117 IN002)
 *   Initiate payment the bound action InitiateF110Payment: SAP runs F110 for exactly that line
 *                    (run ID LSnnn of the day, proposal, then the payment run) and answers with the
 *                    line as it stands after the run. The checker's only (controller)
 *
 * The service has no idempotency key: when SAP's answer is lost, F110 may or may not have paid, so it
 * is not retried and the message says to read again.
 */
import { DomainError } from "../../services/index.mjs";
import { PRODUCT_TYPES } from "../../../src/utils/productTypes.js";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readAll } from "./security-class.mjs";

export const F110_SET = "F110Payment";
export const INITIATE_F110 = "com.sap.gateway.srvd_a2x.zfs_sd_f110payment.v0001.InitiateF110Payment";

const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v ?? "").replace(/'/g, "''");
/* A row's id: company code | TBB1 document | fiscal year | line item, as SAP keys it. */
const ROW_ID = /^([A-Z0-9]{1,4})\|(\d{10})\|(\d{4})\|(\d{3})$/;

/* The TRM product types of LAS's drawdown deals, once each, in configuration order. */
export const drawdownProductTypes = (products = PRODUCT_TYPES) => [...new Set(products.map((p) => text(p.drawdownProductType)).filter(Boolean))];

/* The fields the page uses. */
export const F110_SELECT = [
  "CompanyCode",
  "AccountingDocument",
  "FiscalYear",
  "AccountingDocumentItem",
  "CompanyName",
  "FinancialTransaction",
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
  "AccountType",
  "Customer",
  "Supplier",
  "PostingDate",
  "NetDueDate",
  "PaymentMethod",
  "PaymentBlockingReason",
  "HouseBank",
  "ClearingDocument",
  "ClearingFiscalYear",
  "ClearingDate",
].join(",");

/* The $filter: the drawdown product types, and the company code when one is given. */
export function paymentMonitorFilter({ companyCode } = {}, productTypes = drawdownProductTypes()) {
  const code = text(companyCode);
  if (code && !/^[A-Z0-9]{1,4}$/i.test(code)) throw new DomainError("Enter a company code of up to 4 characters.");
  if (!productTypes.length) throw new DomainError("No drawdown product type is configured (config/product-types.json).", 500);
  const types = `(${productTypes.map((t) => `ProductType eq '${quote(t)}'`).join(" or ")})`;
  return code ? `CompanyCode eq '${quote(code.toUpperCase())}' and ${types}` : types;
}

/* SAP's "" or null for "none", as null for a date. */
const dateOf = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(text(v)) ? text(v) : null);
/* SAP's names with their codes ("9990 - …"): the text after the code. */
const nameOf = (v, code) => text(v).replace(new RegExp(`^0*${text(code).replace(/^0+/, "")}\\s*-\\s*`), "") || text(v);
/* A fiscal year SAP leaves empty ("0000" or "0"), as blank. */
const yearOf = (v) => (/^0*$/.test(text(v)) ? "" : text(v));

/* SAP's internal form of a number the OData service sends without its leading zeros (ALPHA
   conversion: document "600000217", line "1"); the action's key takes the internal form. */
const alphaIn = (v, width) => (/^\d+$/.test(text(v)) ? text(v).padStart(width, "0") : text(v));
export const rowIdOf = (r) =>
  `${text(r.CompanyCode)}|${alphaIn(r.AccountingDocument, 10)}|${text(r.FiscalYear)}|${alphaIn(r.AccountingDocumentItem, 3)}`;

/* One F110Payment row, in LAS's names. */
export function paymentRowOf(r) {
  const clearingDocument = text(r.ClearingDocument);
  const accountType = text(r.AccountType);
  const paymentBlock = text(r.PaymentBlockingReason);
  return {
    id: rowIdOf(r),
    companyCode: text(r.CompanyCode),
    companyName: nameOf(r.CompanyName, r.CompanyCode),
    deal: text(r.FinancialTransaction),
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
    // The TBB1 document's subledger line F110 pays.
    accountingDocument: text(r.AccountingDocument),
    fiscalYear: text(r.FiscalYear),
    item: text(r.AccountingDocumentItem),
    postingDate: dateOf(r.PostingDate),
    netDueDate: dateOf(r.NetDueDate),
    // D customer, K supplier: who F110 pays.
    accountType,
    account: text(accountType === "K" ? r.Supplier : r.Customer),
    // Blank: F110 takes the methods allowed in the account's master record.
    paymentMethod: text(r.PaymentMethod),
    paymentBlock,
    houseBank: text(r.HouseBank),
    // The F110 payment document that cleared the line.
    clearingDocument,
    clearingFiscalYear: yearOf(r.ClearingFiscalYear),
    clearingDate: dateOf(r.ClearingDate),
    posted: !!clearingDocument,
    payable: !clearingDocument && !paymentBlock,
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
  const rows = await readAll(service, F110_SET, `$filter=${encodeURIComponent(filter)}&$select=${F110_SELECT}`, "payment monitor");
  return { productTypes, ...splitPayments(rows.map(paymentRowOf)) };
}

/* The entity key of a row id, for the action's URL. */
export function keyOf(id) {
  const m = ROW_ID.exec(text(id));
  if (!m) throw new DomainError("Select a line to pay (company code, TBB1 document, fiscal year and line item).");
  const [, companyCode, document, year, item] = m;
  return `CompanyCode='${companyCode}',AccountingDocument='${document}',FiscalYear='${year}',AccountingDocumentItem='${item}'`;
}

/* InitiateF110Payment for one line. Throws SAP's refusal, or that the answer was lost and F110 may
   have paid. */
async function initiateOne(service, id) {
  const res = await sapRequest(service, "POST", `${F110_SET}(${keyOf(id)})/${INITIATE_F110}`, "", {});
  if (res.status === 200 || res.status === 201 || res.status === 204) {
    console.log(`[Payment Monitor] InitiateF110Payment ${id}: HTTP ${res.status}`);
    return res.body && typeof res.body === "object" && res.body.AccountingDocument ? paymentRowOf(res.body) : null;
  }
  if (res.status === 502 || res.status === 504) {
    console.error(`[Payment Monitor] InitiateF110Payment ${id}: no answer from SAP (HTTP ${res.status}); F110 may or may not have paid.`);
    throw Object.assign(
      new DomainError(`SAP did not answer, so F110 may or may not have paid. ${odataErrorMessage(res.body)} Refresh the Payment Monitor before trying again.`, 503),
      { lost: true },
    );
  }
  throw new DomainError(`SAP did not pay: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
}

/*
 * Initiate payment for one transaction's selected lines (`ids`, or one `id`): F110 for each in
 * turn, as the payment monitor app sends its flows. Stops at the first line SAP refuses, or whose
 * answer is lost, and says how many were sent before it; never retried. Returns the lines as SAP
 * answers them after the run.
 */
export async function initiatePayment(service, { id, ids } = {}) {
  const list = (Array.isArray(ids) ? ids : [id]).map(text).filter(Boolean);
  if (!list.length) throw new DomainError("Select a line to pay (company code, TBB1 document, fiscal year and line item).");
  list.forEach(keyOf);
  if (new Set(list).size !== list.length) throw new DomainError("A line was selected twice.");
  if (list.length > 50) throw new DomainError("Initiate payment for up to 50 lines at a time.");
  const rows = [];
  for (const one of list) {
    try {
      rows.push(await initiateOne(service, one));
    } catch (e) {
      if (rows.length) e.message = `${rows.length} of ${list.length} lines were sent to F110, then: ${e.message}`;
      throw e;
    }
  }
  return { row: rows[0] ?? null, rows };
}
