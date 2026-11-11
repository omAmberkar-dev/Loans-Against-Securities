/*
 * Disbursement of a drawdown's TRM deal (human, 2026-10-27): once the checker's Approve has
 * settled the deal, its disbursement flow (category 10, type 1106 on LAS's deals) is posted to
 * Finance by TBB1, the same PostFlows the Invoicing page runs (flow-posting.mjs), real (not a
 * test run), with the disbursement's due date as DueDate: SAP posts the flows due up to that
 * date, so a fee due on the disbursement date is posted with it, as TBB1 does.
 *
 * The flows are read first: a disbursement already posted (status "2") is not posted again,
 * which also settles a posting whose answer was lost, and one due after today is left for its
 * day (drawdown-settler.mjs posts it then). One deal at a time.
 */
import { DomainError, localStamp } from "../../services/index.mjs";
import { postFlows, readDealFlows } from "./flow-posting.mjs";
import { completeInvoices, registerInvoices } from "./invoice-register.mjs";

export const DISBURSEMENT_CATEGORY = "10";
export const POSTED = "2";
export const disbursing = new Set(); // "<company code>/<deal>" being posted right now

/*
 * Disburses one settled deal. Returns
 *   { disbursed: true, dueDate, documents }       posted now (SAP's FI documents)
 *   { disbursed: true, dueDate, already: true }   it was posted before
 *   { disbursed: false, dueDate, notDue: true }   due after today; posted on the day
 * and throws when SAP refused or did not answer.
 *
 * `invoicing` (optional; the checker's Approve, irate.mjs): { register, deal, productType,
 * names }. The fees TBB1 posts with the disbursement are invoiced automatically, so they are
 * numbered in the invoice register first (ZFS_LAS_WEB_T010, invoice-register.mjs: each fee its
 * own number, GST its fee's), marked posted after, and returned as `feeInvoices` for the
 * customer's email (human, 2026-11-09: "when the auto invoice is generated for fees we need to
 * generate the mail also"). A numbering SAP refuses never stops the disbursement: the fee is
 * posted without its number and `invoiceErrors` says so.
 */
export async function disburseDeal(companyCode, deal, service, today = localStamp().date, invoicing = null) {
  const key = `${companyCode}/${deal}`;
  if (disbursing.has(key)) throw new DomainError(`Deal ${key} is being disbursed right now; refresh in a moment.`, 409);
  disbursing.add(key);
  try {
    const all = await readDealFlows(service, { companyCode, deal });
    const flows = all.filter((f) => f.flowCategory === DISBURSEMENT_CATEGORY);
    if (!flows.length) throw new DomainError(`SAP's deal ${key} has no disbursement flow (category ${DISBURSEMENT_CATEGORY}) to post.`, 502);
    const dueDate = flows.map((f) => f.dueDate || f.paymentDate).sort().at(-1);
    if (flows.every((f) => f.postingStatus === POSTED)) return { disbursed: true, dueDate, already: true };
    if (dueDate > today) return { disbursed: false, dueDate, notDue: true };
    // The fees TBB1 posts with it: every other unposted flow due by the disbursement's date.
    const due = (f) => f.dueDate || f.paymentDate;
    const fees = invoicing?.register
      ? all
          .filter((f) => f.flowCategory !== DISBURSEMENT_CATEGORY && f.postingStatus !== POSTED && due(f) <= dueDate)
          .map((f) => ({
            id: `${f.flowType}|${due(f)}|${f.flowNumber}`,
            flowType: f.flowType,
            flowName: invoicing.names?.get?.(f.flowType) || "",
            dueDate: due(f),
            amount: Math.abs(Number(f.amount) || 0),
            productType: f.productType || invoicing.productType || "",
            currency: f.currency || "INR",
          }))
      : [];
    const invoiceErrors = [];
    let numbered = [];
    if (fees.length)
      try {
        numbered = await registerInvoices(invoicing.register, companyCode, invoicing.deal, fees);
      } catch (e) {
        invoiceErrors.push(`the fee was posted without an invoice number: ${e.message}`);
      }
    const { documents } = await postFlows(service, { companyCode, deal, dueDate, testRun: false });
    let feeInvoices = [];
    if (numbered.length) {
      try {
        const after = await readDealFlows(service, { companyCode, deal });
        const posted = new Set(after.filter((f) => f.postingStatus === POSTED).map((f) => `${f.flowType}|${due(f)}`));
        const postedFees = fees.filter((f) => posted.has(`${f.flowType}|${f.dueDate}`));
        const done = await completeInvoices(invoicing.register, companyCode, invoicing.deal, postedFees);
        invoiceErrors.push(...done.errors);
        const numberOf = new Map(numbered.map((n) => [n.flowId, n.invoiceNo]));
        feeInvoices = postedFees.map((f) => ({ ...f, invoiceNo: numberOf.get(f.id) || "" }));
      } catch (e) {
        invoiceErrors.push(`the fee invoices could not be completed after posting (${e.message})`);
      }
    }
    return {
      disbursed: true,
      dueDate,
      documents,
      ...(feeInvoices.length && { feeInvoices }),
      ...(invoiceErrors.length && { invoiceErrors }),
    };
  } finally {
    disbursing.delete(key);
  }
}

/* The FI documents of a posting, for a message: "100000123/2026, …". */
export const documentsText = (documents = []) => documents.map((d) => `${d.accountingDocument}/${d.fiscalYear}`).join(", ");
