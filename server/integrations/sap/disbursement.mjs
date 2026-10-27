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

export const DISBURSEMENT_CATEGORY = "10";
export const POSTED = "2";
export const disbursing = new Set(); // "<company code>/<deal>" being posted right now

/*
 * Disburses one settled deal. Returns
 *   { disbursed: true, dueDate, documents }       posted now (SAP's FI documents)
 *   { disbursed: true, dueDate, already: true }   it was posted before
 *   { disbursed: false, dueDate, notDue: true }   due after today; posted on the day
 * and throws when SAP refused or did not answer.
 */
export async function disburseDeal(companyCode, deal, service, today = localStamp().date) {
  const key = `${companyCode}/${deal}`;
  if (disbursing.has(key)) throw new DomainError(`Deal ${key} is being disbursed right now; refresh in a moment.`, 409);
  disbursing.add(key);
  try {
    const flows = (await readDealFlows(service, { companyCode, deal })).filter((f) => f.flowCategory === DISBURSEMENT_CATEGORY);
    if (!flows.length) throw new DomainError(`SAP's deal ${key} has no disbursement flow (category ${DISBURSEMENT_CATEGORY}) to post.`, 502);
    const dueDate = flows.map((f) => f.dueDate || f.paymentDate).sort().at(-1);
    if (flows.every((f) => f.postingStatus === POSTED)) return { disbursed: true, dueDate, already: true };
    if (dueDate > today) return { disbursed: false, dueDate, notDue: true };
    const { documents } = await postFlows(service, { companyCode, deal, dueDate, testRun: false });
    return { disbursed: true, dueDate, documents };
  } finally {
    disbursing.delete(key);
  }
}

/* The FI documents of a posting, for a message: "100000123/2026, …". */
export const documentsText = (documents = []) => documents.map((d) => `${d.accountingDocument}/${d.fiscalYear}`).join(", ");
