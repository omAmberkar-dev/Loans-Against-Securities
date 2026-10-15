/*
 * The FI accounting document a receipt's approval posts: one JournalEntry of the custom
 * OData V4 service ZFS_SD_FIACCDOC (service "fiAccDoc" in config/sap-services.json).
 * Contract from its $metadata, read 2026-10-14:
 *
 *   JournalEntry       key CompanyCode (4), FiscalYear (4), AccountingDocument (10).
 *                      Insertable; neither updatable nor deletable (the bound action
 *                      Reverse undoes a document). Header: AccountingDocumentType (2),
 *                      DocumentDate, PostingDate (Edm.Date), DocumentReferenceID (16),
 *                      AccountingDocumentHeaderText (25), TransactionCurrency (3), TestRun.
 *   _Item              the lines, a composition: created only inside the JournalEntry POST
 *                      (JournalEntryItem is not insertable on its own). LineCategory (1),
 *                      GLAccount, Customer, AmountInTransactionCurrency (Edm.Decimal, signed:
 *                      debit +, credit -), TransactionCurrency, DocumentItemText (50),
 *                      ValueDate, DueCalculationBaseDate.
 *   reads              the query requires a CompanyCode filter ("Filter on CompanyCod is
 *                      required", ZFS_TRM_MSG/141); DocumentReferenceID can be filtered.
 *
 * The posting follows the customer receipt the business gave as the model (document type
 * FI, 1000/100001255/2027): line 1 G, the bank GL account, debit; line 2 D, the customer,
 * credit. The metadata marks no field mandatory, so SAP's own checks decide the rest.
 *
 * The posting (human, 2026-10-14, e.g. company code 9990):
 *   item 1  Dr  posting key 40  GL 100100, the bank, for every receipt (BANK_GL_ACCOUNT)
 *   item 2  Cr  posting key 11  the receipt's customer (CustomerNo)
 * The service has no posting key field: LineCategory G / D and the amount's sign carry it.
 *
 * What the receipt does not carry comes from the service's defaults:
 *   DocumentType          "FI", as the model receipt
 *   CustomerReconAccounts company code → the customer line's GLAccount; blank leaves it to
 *                         SAP. VERIFY REQUIRED: whether ZFS_SD_FIACCDOC derives it from the
 *                         customer master
 *
 * One document per receipt: DocumentReferenceID is "LASRCT" + the receipt's SrNo (unique
 * across company codes, ZFS_LAS03). Before posting, that reference is looked up, so an
 * approval retried after SAP posted (a lost answer, or a receipt update that failed) takes
 * the document SAP already holds instead of posting a second one.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";

export const JOURNAL_ENTRY_SET = "JournalEntry";
const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v ?? "").replace(/'/g, "''");
const sapFailed = (message, status) => Object.assign(new DomainError(message, status), { audit: "SAP_ACCOUNTING_DOCUMENT_FAILED" });

/* The reference that ties a document to its receipt: 6 + 8 characters of SAP's 16. */
export const receiptDocumentReference = (srNo) => `LASRCT${text(srNo)}`;

/* The bank GL account every receipt debits (human, 2026-10-14). */
export const BANK_GL_ACCOUNT = "100100";

/* The service's settings for a company code. */
export function postingSettings(service, companyCode) {
  const d = service?.defaults || {};
  return { documentType: text(d.DocumentType) || "FI", bankGL: BANK_GL_ACCOUNT, reconGL: text(d.CustomerReconAccounts?.[companyCode]) };
}

/*
 * A receipt (receiptFromSap) → the JournalEntry create body, shaped as the customer receipt
 * the business gave as the model (1000/100001255/2027, type FI, entered 20.09.2026 by
 * ZFS_LMSDEMO_R010): dated and posted on the Receipt Date (12.09.2026 there, a backdated
 * entry), no ValueDate (SAP set the entry day there), both lines assigned to the sanction
 * (AssignmentReference 100392 there; VERIFY REQUIRED that it is the sanction). A Receipt
 * Date in a closed period is SAP's to refuse; the receipt then stays pending.
 */
export function buildJournalEntry(r, settings, postingDate = r.date) {
  const amount = Math.round(Number(r.amount) * 100) / 100;
  if (!(amount > 0)) throw new DomainError(`Receipt ${r.srNo} has no amount to post.`);
  const currency = r.currency || "INR";
  const assignment = text(r.sanctionNo).slice(0, 18);
  return {
    CompanyCode: r.companyCode,
    AccountingDocumentType: settings.documentType,
    DocumentDate: postingDate,
    PostingDate: postingDate,
    DocumentReferenceID: receiptDocumentReference(r.srNo),
    AccountingDocumentHeaderText: "Customer Receipt",
    TransactionCurrency: currency,
    _Item: [
      {
        LineCategory: "G",
        GLAccount: settings.bankGL,
        AmountInTransactionCurrency: amount,
        TransactionCurrency: currency,
        ...(assignment && { AssignmentReference: assignment }),
        DocumentItemText: "Customer Receipt",
      },
      {
        LineCategory: "D",
        ...(settings.reconGL && { GLAccount: settings.reconGL }),
        Customer: r.customerCode,
        AmountInTransactionCurrency: -amount,
        TransactionCurrency: currency,
        ...(assignment && { AssignmentReference: assignment }),
        DueCalculationBaseDate: postingDate,
      },
    ],
  };
}

/* SAP's number for a document: AccountingDocument, never all zeros. */
const documentOf = (row) => {
  const number = text(row?.AccountingDocument);
  return number && /[1-9]/.test(number) ? { number, fiscalYear: text(row.FiscalYear), companyCode: text(row.CompanyCode) } : null;
};

/*
 * The document SAP already holds for a receipt, or null. A reversed one does not count. A
 * read that fails throws: without it LAS cannot know there is no document, so it must not
 * post one.
 */
export async function findReceiptDocument(service, r) {
  const filter = `CompanyCode eq '${quote(r.companyCode)}' and DocumentReferenceID eq '${quote(receiptDocumentReference(r.srNo))}'`;
  const res = await sapRequest(service, "GET", JOURNAL_ENTRY_SET, `$filter=${encodeURIComponent(filter)}`);
  if (res.status !== 200 || !Array.isArray(res.body?.value))
    throw sapFailed(
      `SAP could not be asked whether receipt ${r.srNo} already has an accounting document, so none was posted and the receipt stays pending: ` +
        odataErrorMessage(res.body, `HTTP ${res.status}.`),
      res.status === 502 ? 503 : 502,
    );
  const found = res.body.value.filter((x) => x.IsReversed !== true).map(documentOf).filter(Boolean);
  return found[0] || null;
}

/*
 * The receipt's accounting document: the one SAP holds for it, else a new one. Returns
 * { number, fiscalYear, companyCode, reused }. Throws when SAP refused or the outcome is
 * unknown; nothing is approved then.
 */
export async function postReceiptDocument(service, r) {
  const settings = postingSettings(service, r.companyCode);
  const existing = await findReceiptDocument(service, r);
  if (existing) return { ...existing, reused: true };
  const body = buildJournalEntry(r, settings);
  const res = await sapRequest(service, "POST", JOURNAL_ENTRY_SET, "", body);
  const doc = (res.status === 201 || res.status === 200) && documentOf(res.body);
  if (doc) return { ...doc, companyCode: doc.companyCode || r.companyCode, reused: false };
  // No answer (502, client.mjs) or the gateway's timeout (504): SAP may have posted it.
  if (res.status === 502 || res.status === 504)
    throw sapFailed(
      `SAP did not answer the posting of receipt ${r.srNo}'s accounting document, so it may or may not have been posted. ${odataErrorMessage(res.body)} ` +
        `The receipt stays pending; approving it again finds a posted document by its reference ${body.DocumentReferenceID} instead of posting a second one.`,
      503,
    );
  if (res.status === 201 || res.status === 200)
    throw sapFailed(
      `SAP answered HTTP ${res.status} without an accounting document number for receipt ${r.srNo}. The receipt stays pending; check JournalEntry reference ${body.DocumentReferenceID} in company code ${r.companyCode}.`,
      502,
    );
  throw sapFailed(`SAP did not post receipt ${r.srNo}'s accounting document, so the receipt stays pending: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
}
