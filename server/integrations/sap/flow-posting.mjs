/*
 * TBB1 flow posting of TRM deals: the custom OData V4 service ZFS_SD_TRMFLOWPOST (service
 * "trmFlowPost" in config/sap-services.json). Contract from its $metadata, read 2026-10-15,
 * and the call the business ran on DS4 (human, 2026-10-15):
 *
 *   TreasuryFlow   the deals' flows ("TBB1 flow posting: TRM deal flows"), read only: not
 *                  insertable, updatable or deletable. Key CompanyCode (4),
 *                  FinancialTransaction (13), FinancialInstrumentActivity (5),
 *                  FinTransFlowCreationDate, FinTransFlowCreationTime, FinTransFlowNumber (4).
 *                  Each flow's type and category, amount, currency and direction, payment
 *                  and due dates, posting date, posting status, block reason and release.
 *   PostFlows      a static action (bound to the collection, no entity key):
 *                    POST TreasuryFlow/com.sap.gateway.srvd_a2x.zfs_sd_trmflowpost.v0001.PostFlows
 *                    { CompanyCode, FinancialTransaction, DueDate?, PostingDate?,
 *                      DocumentDate?, TestRun }
 *                  answers the FI documents it made: AccountingDocument, FiscalYear,
 *                  ReferenceKey, PostingDate, AccountingPrinciple, ValuationArea, IsTestRun,
 *                  CompanyCode, FinancialTransaction. No ETag; CSRF as every write.
 *
 * SAP chooses which of the deal's flows it posts, as TBB1 does for a deal and a due date:
 * LAS sends no flow, amount or document number, and SAP's answer is the result.
 * VERIFY REQUIRED: whether DueDate posts the flows due up to it or on it, and what each
 * FinTransFlowPostingStatus value means ("0" and "1" seen on 2026-10-15).
 *
 * The service has no idempotency key. When SAP's answer is lost (no answer, or the
 * gateway's timeout), the posting may or may not have happened: it is not retried, and the
 * deal's flows (readDealFlows) show their posting status to check before posting again.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";

export const FLOW_SET = "TreasuryFlow";
export const POST_FLOWS = "com.sap.gateway.srvd_a2x.zfs_sd_trmflowpost.v0001.PostFlows";
const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v ?? "").replace(/'/g, "''");
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const sapFailed = (message, status) => Object.assign(new DomainError(message, status), { audit: "SAP_FLOW_POSTING_FAILED" });

/*
 * The PostFlows request, checked: company code and deal required; the three dates optional,
 * ISO when given (left out when blank, SAP's own default then applies); TestRun true unless
 * the caller says false in so many words, so nothing posts by accident.
 */
export function buildPostFlows(input = {}) {
  const problems = [];
  const companyCode = text(input.companyCode);
  const deal = text(input.deal);
  if (!/^[A-Z0-9]{1,4}$/i.test(companyCode)) problems.push("Enter the company code.");
  if (!/^\d{1,13}$/.test(deal)) problems.push("Enter the deal (Financial Transaction): up to 13 digits.");
  const dates = {};
  for (const [key, field, label] of [
    ["dueDate", "DueDate", "Due date"],
    ["postingDate", "PostingDate", "Posting date"],
    ["documentDate", "DocumentDate", "Document date"],
  ]) {
    const v = text(input[key]);
    if (!v) continue;
    if (!ISO_DATE.test(v) || Number.isNaN(Date.parse(v))) problems.push(`${label} must be a date (YYYY-MM-DD).`);
    else dates[field] = v;
  }
  if (input.testRun !== undefined && typeof input.testRun !== "boolean") problems.push("Test run must be true or false.");
  if (problems.length) throw new DomainError(problems.join(" "));
  return { CompanyCode: companyCode.toUpperCase(), FinancialTransaction: deal, ...dates, TestRun: input.testRun !== false };
}

/* One FI document PostFlows answered, in LAS's names. */
export const postingResultOf = (r) => ({
  companyCode: text(r.CompanyCode),
  deal: text(r.FinancialTransaction),
  accountingDocument: text(r.AccountingDocument),
  fiscalYear: text(r.FiscalYear),
  postingDate: text(r.PostingDate),
  referenceKey: text(r.ReferenceKey),
  accountingPrinciple: text(r.AccountingPrinciple),
  valuationArea: text(r.ValuationArea),
  testRun: r.IsTestRun === true,
});

/*
 * Run TBB1 for one deal. Returns { testRun, request, documents } with SAP's documents as it
 * answered them (none when it found nothing to post). Throws when SAP refused, and when its
 * answer was lost: then a real posting may have happened, and the message says to check
 * the deal's flows before posting again.
 */
export async function postFlows(service, input) {
  const body = buildPostFlows(input);
  const what = `deal ${body.FinancialTransaction} in company code ${body.CompanyCode}`;
  const res = await sapRequest(service, "POST", `${FLOW_SET}/${POST_FLOWS}`, "", body);
  if (res.status === 200 || res.status === 201 || res.status === 204) {
    const rows = Array.isArray(res.body?.value) ? res.body.value : [];
    const documents = rows.map(postingResultOf);
    if (!body.TestRun)
      console.log(`[TBB1] ${what} posted, due ${body.DueDate || "(SAP default)"}: ${documents.map((d) => `${d.accountingDocument}/${d.fiscalYear}`).join(", ") || "no documents"}`);
    return { testRun: body.TestRun, request: body, documents };
  }
  // No answer (502, client.mjs) or the gateway's timeout (504): SAP may have posted.
  if (res.status === 502 || res.status === 504) {
    if (!body.TestRun) console.error(`[TBB1] ${what}: no answer from SAP (HTTP ${res.status}); the posting may or may not have happened.`, JSON.stringify(body));
    throw sapFailed(
      body.TestRun
        ? `SAP did not answer the test run for ${what}; a test run posts nothing, so it can be run again. ${odataErrorMessage(res.body)}`
        : `SAP did not answer the posting of ${what}, so it may or may not have been posted. ${odataErrorMessage(res.body)} Check the deal's flows' posting status in SAP before posting again.`,
      503,
    );
  }
  throw sapFailed(`SAP did not ${body.TestRun ? "test-run" : "post"} the flows of ${what}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
}

/* One TreasuryFlow row, in LAS's names. */
export const treasuryFlowOf = (f) => ({
  companyCode: text(f.CompanyCode),
  deal: text(f.FinancialTransaction),
  activity: text(f.FinancialInstrumentActivity),
  flowNumber: text(f.FinTransFlowNumber),
  createdOn: text(f.FinTransFlowCreationDate),
  createdAt: text(f.FinTransFlowCreationTime),
  productType: text(f.FinancialInstrumentProductType),
  transactionType: text(f.FinancialInstrTransactionType),
  flowCategory: text(f.FinTransFlowCategory),
  flowType: text(f.FinTransFlowType),
  amount: f.FinTransFlowPaytAmt === null || f.FinTransFlowPaytAmt === undefined || f.FinTransFlowPaytAmt === "" ? null : Number(f.FinTransFlowPaytAmt),
  currency: text(f.FinTransFlowPaytAmtCrcy),
  direction: text(f.FinTransFlowPaytAmtDirection),
  paymentDate: text(f.FinTransFlowPaymentDate),
  dueDate: text(f.FinTransFlowPaymentDueDate),
  postingDate: text(f.FinTransFlowPostingDate),
  postingStatus: text(f.FinTransFlowPostingStatus),
  postingBlockReason: text(f.FinTransFlowPostingBlkgReason),
  postingReleased: f.FinTransFlowPostingRelease === true,
  paymentRequest: text(f.PaymentRequest),
});

/* Every TreasuryFlow field but FinTransFlowPostingDate: DS4 answers HTTP 500 for a posted
   flow when it is selected ("Property 'FinTransFlowPostingDate' has invalid value
   '01.01.20'", 2026-10-15), so a deal with a posted flow could not be read at all. */
export const DEAL_FLOW_SELECT = [
  "CompanyCode",
  "FinancialTransaction",
  "FinancialInstrumentActivity",
  "FinTransFlowNumber",
  "FinTransFlowCreationDate",
  "FinTransFlowCreationTime",
  "FinancialInstrumentProductType",
  "FinancialInstrTransactionType",
  "FinTransFlowCategory",
  "FinTransFlowType",
  "FinTransFlowPaytAmt",
  "FinTransFlowPaytAmtCrcy",
  "FinTransFlowPaytAmtDirection",
  "FinTransFlowPaymentDate",
  "FinTransFlowPaymentDueDate",
  "FinTransFlowPostingStatus",
  "FinTransFlowPostingBlkgReason",
  "FinTransFlowPostingRelease",
  "PaymentRequest",
].join(",");

/* SAP's posting status texts (FTR_DISPLAY's "Posting Status (Name)"; TreasuryFlow carries the
   code only). A code not listed is shown as stored. */
export const POSTING_STATUS_TEXT = { 1: "Release", 2: "Posted" };

/*
 * A transaction's raw TreasuryFlow rows (facility or deal), under the Transaction set's names
 * with the texts that set carries and TreasuryFlow does not: FinTransFlowTypeName from the flow
 * types (readFlowTypes' Map, may be empty) and FinTransFlowPostingStatusName. Null when SAP
 * refuses the read; SAP out of reach throws.
 */
export async function readTransactionFlows(service, { companyCode, deal }, flowTypes = new Map()) {
  const filter = `CompanyCode eq '${quote(companyCode)}' and FinancialTransaction eq '${quote(deal)}'`;
  const res = await sapRequest(service, "GET", FLOW_SET, `$filter=${encodeURIComponent(filter)}&$select=${DEAL_FLOW_SELECT}`);
  if (res.status === 502) throw new DomainError(`SAP could not be reached, so the flows of ${deal} could not be shown. ${odataErrorMessage(res.body)}`, 503);
  if (res.status !== 200 || !Array.isArray(res.body?.value)) return null;
  return res.body.value.map((f) => ({
    ...f,
    FinTransFlowTypeName: f.FinTransFlowTypeName || flowTypes.get(text(f.FinTransFlowType))?.name || "",
    FinTransFlowPostingStatusName: f.FinTransFlowPostingStatusName || POSTING_STATUS_TEXT[text(f.FinTransFlowPostingStatus)] || "",
  }));
}

/* A deal's flows as SAP holds them now, by payment date (postingDate is not read: see
   DEAL_FLOW_SELECT). A failed read throws. */
export async function readDealFlows(service, { companyCode, deal } = {}) {
  const cc = text(companyCode),
    d = text(deal);
  if (!cc || !d) throw new DomainError("Enter the company code and the deal.");
  const filter = `CompanyCode eq '${quote(cc)}' and FinancialTransaction eq '${quote(d)}'`;
  const res = await sapRequest(service, "GET", FLOW_SET, `$filter=${encodeURIComponent(filter)}&$select=${DEAL_FLOW_SELECT}&$orderby=${encodeURIComponent("FinTransFlowPaymentDate,FinTransFlowNumber")}`);
  if (res.status !== 200 || !Array.isArray(res.body?.value))
    throw new DomainError(`SAP could not read the flows of deal ${d} in company code ${cc}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);
  return res.body.value.map(treasuryFlowOf);
}
