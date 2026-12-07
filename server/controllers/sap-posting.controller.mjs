/*
 * Postings to SAP the checker runs (human, 2026-10-15), each as SAP's service defines it
 * and each a test run unless the request says testRun: false:
 *
 *   GET  /api/sap/treasury-flows   a TRM deal's flows and their posting status (TreasuryFlow)
 *   POST /api/sap/flow-posting     TBB1 for one deal: PostFlows (integrations/sap/flow-posting.mjs)
 *   POST /api/sap/journal-entry    an FI journal entry: JournalEntry (integrations/sap/accounting-document.mjs)
 *
 * And the checker's Invoicing page (integrations/sap/invoice-report.mjs):
 *
 *   GET  /api/sap/invoice-report   the dues and fees of LAS's deals due in a range, To Be
 *                                  Invoiced or Invoiced as SAP's posting status says (read only)
 *   POST /api/sap/invoice-posting  Post to Finance for one deal: its picked flows checked live,
 *                                  then PostFlows up to their due date
 *
 * SAP's answer is the result: document numbers, fiscal years and what was posted are
 * SAP's. LAS keeps nothing.
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { postJournalEntry, readJournalEntry } from "../integrations/sap/accounting-document.mjs";
import { optionalSapService, sapService } from "../integrations/sap/customer.mjs";
import { postFlows, readDealFlows } from "../integrations/sap/flow-posting.mjs";
import { flowPayment, readCompanyDues } from "../integrations/sap/allocation.mjs";
import { lasDeals, postDealPenal, postInvoiceFlows, readDealPenal, readInvoiceReport } from "../integrations/sap/invoice-report.mjs";
import { customerMail, invoiceNotice, mailInvoicePosted, mailNote } from "../integrations/approval-mail.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";
import { DomainError } from "../services/index.mjs";

/* Posting is the checker's: refused before the request is read. */
function checkerOnly(user, message = "Only a checker can post to SAP.") {
  if (!["checker", "admin"].includes(user?.role)) throw new DomainError(message, 403);
}

export async function getTreasuryFlows({ res, url }) {
  const q = url.searchParams;
  // Each flow with its settlement (paid / partial / unpaid), what is paid and its balance, from
  // SAP's dues (T008); all null if T008 is unreadable.
  const [flows, dues] = await Promise.all([
    readDealFlows(sapService("trmFlowPost"), { companyCode: q.get("companyCode"), deal: q.get("deal") }),
    readCompanyDues(sapService("lasAllocation"), q.get("companyCode")),
  ]);
  // The cashflow is SAP's own flows (what its Cash Flow tab shows); T008 only gives each its
  // settlement, paid and balance. T008 can be behind the deal (deal 80000019, 2026-11-27: its
  // 1120 and interest dues differed from the deal's), so its amounts are never shown.
  // The deal's penal charges (flow 1430, calculated month by month, never posted) are listed with them, marked `calculated`. A failure to
  // work them out never fails the flows; `penalError` says so.
  let penalFlows = [],
    penalError = "";
  try {
    const penal = await readDealPenal(await loadWorkspace(), { companyCode: q.get("companyCode"), deal: q.get("deal") }, invoiceServices());
    penalError = penal.error || "";
    penalFlows = (penal.lines || [])
      .filter((l) => Number(l.amount) > 0)
      .map((l, i) => ({
        companyCode: q.get("companyCode"),
        deal: q.get("deal"),
        flowNumber: `PENAL-${i + 1}`,
        flowType: penal.flowType,
        flowName: penal.flowName,
        amount: l.amount,
        currency: "INR",
        direction: "+",
        paymentDate: l.to,
        dueDate: l.dueDate || l.to,
        postingStatus: "",
        calculated: true,
        calcFrom: l.from,
        calcTo: l.to,
        calcDays: l.days,
        baseAmount: l.base,
      }));
  } catch (e) {
    penalError = `The penal charges could not be worked out: ${e.message}`;
  }
  return sendJson(res, 200, { source: "sap", flows: [...flows.map((f) => ({ ...f, ...flowPayment(f, dues) })), ...penalFlows], penalError });
}

export async function postTreasuryFlows({ req, res, user }) {
  checkerOnly(user);
  const result = await postFlows(sapService("trmFlowPost"), await readJsonBody(req));
  return sendJson(res, 200, { source: "sap", ...result });
}

export async function postJournalEntryRequest({ req, res, user }) {
  checkerOnly(user);
  const result = await postJournalEntry(sapService("fiAccDoc"), await readJsonBody(req));
  return sendJson(res, 200, { source: "sap", ...result });
}

/* The services the Invoice Report reads (and posts through). */
export const invoiceServices = () => ({
  flows: sapService("trmFlowPost"),
  master: sapService("trmMaster"),
  allocation: sapService("lasAllocation"),
  dealItem: sapService("trmDealItem"),
  fi: sapService("fiAccDoc"),
  // The invoice register (ZFS_LAS_WEB_T010): SAP's invoice numbers, when configured.
  register: optionalSapService("lasInvoice"),
});

export async function getInvoiceReport({ res, url, user }) {
  checkerOnly(user, "The Invoice Report is for checkers.");
  const report = await readInvoiceReport(await loadWorkspace(), Object.fromEntries(url.searchParams), invoiceServices());
  return sendJson(res, 200, { source: "sap", ...report });
}

export async function getDealPenal({ res, url }) {
  const q = url.searchParams;
  const penal = await readDealPenal(await loadWorkspace(), { companyCode: q.get("companyCode"), deal: q.get("deal") }, invoiceServices());
  return sendJson(res, 200, { source: "sap", ...penal });
}

/* POST /api/sap/penal-posting { companyCode, deal, testRun }: the deal's unposted penal charges as 1430 AdditionalFlows (checker only). */
export async function postPenal({ req, res, user }) {
  checkerOnly(user);
  const result = await postDealPenal(await loadWorkspace(), await readJsonBody(req), invoiceServices());
  return sendJson(res, 200, { source: "sap", ...result });
}

export async function postInvoice({ req, res, user }) {
  checkerOnly(user);
  const body = await readJsonBody(req);
  const s = await loadWorkspace();
  const result = await postInvoiceFlows(s, body, invoiceServices());
  /* A real posting emails the customer its invoices' PDFs, as an approval does
     (approval-mail.mjs), copied to MAIL_BCC. The invoices are built from the posted flows,
     so it goes whether or not SAP's answer lists the FI documents (it did not always, and no
     email went: human, 2026-10-26). The email's outcome is told; it never undoes the posting. */
  if (!result.testRun) {
    const deal = lasDeals(s, result.companyCode).get(result.deal);
    // A portal customer finds it in the portal's Notification Center too (approval-mail.mjs).
    const email = await customerMail(() => mailInvoicePosted({ posting: result, deal }, { bp: sapService("bp") }), undefined, () => invoiceNotice({ posting: result, deal }, user.username));
    return sendJson(res, 200, { source: "sap", ...result, email: { ...email, note: mailNote(email, "invoice PDF") } });
  }
  return sendJson(res, 200, { source: "sap", ...result });
}

/* GET /api/sap/journal-entry?companyCode=&document=&fiscalYear= : one FI document with its lines, read only. */
export async function getJournalEntry({ res, url }) {
  const q = (k) => url.searchParams.get(k);
  const document = await readJournalEntry(sapService("fiAccDoc"), { companyCode: q("companyCode"), document: q("document"), fiscalYear: q("fiscalYear") });
  if (!document) throw new DomainError(`SAP holds no FI document ${q("document")}/${q("fiscalYear")} in company code ${q("companyCode")}.`, 404);
  return sendJson(res, 200, { source: "sap", document });
}
