/*
 * The invoice register: ZFS_LAS_WEB_T010 through ZFS_SD_LASINVOICE (service "lasInvoice",
 * OData V4, published 2026-11-09), entity LasInvoice, one row per invoiced flow, keyed by
 * CompanyCode, ProductType, SanctionNo, DisbursementNo, DueDate and FlowType. ABAP and the
 * decisions behind it: docs/abap/ZFS_LAS_WEB_T010-invoice-register.md.
 *
 * SAP numbers the invoices (number range ZFS_LAS05, R019's rules and format "FY:26-27/n"): a
 * Dues row takes the number of a Dues row of the same customer and group tag in the same due
 * month; a GST row (1915/1916/1917) its fee's; a fee a new one. LAS only creates the rows,
 * one request at a time (the rows before are then in SAP's database for its reuse lookups),
 * and sets PostStatus:
 *
 *   before TBB1   each flow the posting will post gets its row, PostStatus 01 (Pending), and
 *                 SAP's number; a row left at 01 by an earlier failed posting is reused, so
 *                 no number is spent twice. No number, no posting.
 *   after TBB1    each flow SAP shows posted gets PostStatus 02; SAP then fills the FI
 *                 document, fiscal year, calc period, days and base from VTBFHAPO.
 *
 * GroupTag is "LAS" on every row: LAS's own invoices (src/pages/collections/invoiceReport.js
 * invoiceKey) are Dues per company code, customer and month, and each fee alone, which is
 * exactly SAP's reuse rule with one group.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readAll } from "./security-class.mjs";

export const INVOICE_SET = "LasInvoice";
export const PENDING_STATUS = "01";
export const POSTED_STATUS = "02";
export const GROUP_TAG = "LAS";
export const GST_FLOWS = ["1915", "1916", "1917"];

const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");
const quote = (v) => String(v ?? "").replace(/'/g, "''");
const failed = (message, code = 502) => Object.assign(new DomainError(message, code), { audit: "SAP_LAS_INVOICE_FAILED" });

/* One flow's register key, as LAS compares them: the deal without leading zeros. */
export const invoiceKeyOf = (x) => [text(x.companyCode ?? x.CompanyCode), unpadded(x.disbursementNo ?? x.DisbursementNo), text(x.flowType ?? x.FlowType), text(x.dueDate ?? x.DueDate)].join("|");

/* The entity path of one row (DueDate is an Edm.Date: unquoted). */
export const invoicePath = (k) =>
  `${INVOICE_SET}(CompanyCode='${quote(k.CompanyCode)}',ProductType='${quote(k.ProductType)}',SanctionNo='${quote(k.SanctionNo)}',DisbursementNo='${quote(k.DisbursementNo)}',DueDate=${text(k.DueDate)},FlowType='${quote(k.FlowType)}')`;

/*
 * A flow about to be posted → its row: the key, and what LAS knows of it. No InvoiceNo (SAP's),
 * no FI document or calc fields (SAP's, after posting). `flow` as postInvoiceFlows describes it
 * ({ flowType, flowName, dueDate, amount, productType }), `deal` as lasDeals has it.
 */
export function buildInvoiceRow(companyCode, deal, flow) {
  const interest = flow.flowType === "1200";
  return {
    CompanyCode: companyCode,
    ProductType: text(flow.productType),
    SanctionNo: text(deal.sanctionNo),
    DisbursementNo: text(deal.deal),
    DueDate: flow.dueDate,
    FlowType: flow.flowType,
    FlowDescription: text(flow.flowName).slice(0, 100),
    Customer: text(deal.customer),
    InvoiceAmount: Math.abs(Number(flow.amount) || 0),
    Currency: text(flow.currency) || "INR",
    InterestCalcMethod: interest ? text(deal.calcMethod).slice(0, 10) : "",
    InterestRate: interest && deal.rate != null ? Number(deal.rate) : 0,
    GroupTag: GROUP_TAG,
    PostStatus: PENDING_STATUS,
  };
}

/* One row as SAP holds it, or null. */
async function readRow(service, key) {
  const res = await sapRequest(service, "GET", invoicePath(key));
  if (res.status === 404) return null;
  if (res.status !== 200)
    throw failed(`SAP did not return the invoice row of flow ${key.FlowType} due ${key.DueDate} on deal ${key.DisbursementNo}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);
  return res.body;
}

/*
 * Before TBB1: every flow the posting will post gets its row and SAP's invoice number, fees
 * before their GST (a GST row takes its fee's number). A row already there is reused: one left
 * Pending by a failed posting keeps its number. Any refusal stops the posting before TBB1.
 * Returns [{ key, invoiceNo, created }] in the flows' order.
 */
export async function registerInvoices(service, companyCode, deal, flows) {
  const ordered = [...flows].sort((a, b) => GST_FLOWS.includes(a.flowType) - GST_FLOWS.includes(b.flowType));
  const out = [];
  for (const flow of ordered) {
    const row = buildInvoiceRow(companyCode, deal, flow);
    const what = `flow ${row.FlowType} due ${row.DueDate} on deal ${row.DisbursementNo}`;
    let held = await readRow(service, row);
    let created = false;
    if (!held) {
      const res = await sapRequest(service, "POST", INVOICE_SET, "", row);
      if (res.status === 502)
        throw failed(`SAP could not be reached, so ${what} got no invoice number and nothing was posted. ${odataErrorMessage(res.body)} Post again: an invoice row SAP did save is reused.`, 503);
      if (res.status !== 201 && res.status !== 200)
        throw failed(`SAP gave ${what} no invoice number, so nothing was posted: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`);
      held = text(res.body?.InvoiceNo) ? res.body : await readRow(service, row);
      created = true;
    }
    const invoiceNo = text(held?.InvoiceNo);
    if (!invoiceNo) throw failed(`SAP saved the invoice row of ${what} without an invoice number, so nothing was posted. Check number range ZFS_LAS05.`);
    out.push({ key: invoiceKeyOf(row), flowId: flow.id, invoiceNo, created });
  }
  return out;
}

/*
 * After TBB1: the rows of the flows SAP now shows posted go to PostStatus 02 (SAP completes
 * them from VTBFHAPO). Never throws: the posting stands; what could not be marked is returned
 * ({ completed, errors }) for the checker to see.
 */
export async function completeInvoices(service, companyCode, deal, postedFlows) {
  let completed = 0;
  const errors = [];
  for (const flow of postedFlows) {
    const key = buildInvoiceRow(companyCode, deal, flow);
    try {
      const held = await readRow(service, key);
      if (!held) throw new Error("it has no invoice row");
      if (text(held.PostStatus) === POSTED_STATUS) {
        completed++;
        continue;
      }
      const res = await sapRequest(service, "PATCH", invoicePath(key), "", { PostStatus: POSTED_STATUS }, { "if-match": held["@odata.etag"] || "*" });
      if (res.status < 200 || res.status > 299) throw new Error(odataErrorMessage(res.body, `HTTP ${res.status}.`));
      completed++;
    } catch (e) {
      errors.push(`flow ${key.FlowType} due ${key.DueDate}: ${e.message}`);
    }
  }
  return { completed, errors };
}

/* The register's rows of a company code due in a range, by invoiceKeyOf. */
export async function readInvoiceRegister(service, { companyCode, dueFrom, dueTo }) {
  const filter = `CompanyCode eq '${quote(companyCode)}' and DueDate ge ${dueFrom} and DueDate le ${dueTo}`;
  const rows = await readAll(service, INVOICE_SET, `$filter=${encodeURIComponent(filter)}`, "invoice register");
  return new Map(rows.map((r) => [invoiceKeyOf(r), r]));
}
