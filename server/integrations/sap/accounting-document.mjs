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

/*
 * A receipt's excess refunded (human, 2026-11-17: "we will pass document type SA and Credit side 100100"):
 * the receipt's posting turned round, one document per receipt refunded.
 *
 *   header  AccountingDocumentType SA; document and posting date the approval's; header text
 *           "Customer Refund"; DocumentReferenceID LASRF + the receipt's SrNo + "-" + `tag` (2 characters
 *           of the refund request), so a retry finds the document instead of posting a second
 *   item 1  D  the receipt's customer, debit (posting key 01), the refund amount
 *   item 2  G  GL 100100 (the bank, as receipts), credit (posting key 50), the refund amount
 * Both lines assigned to the sanction, as the receipt's.
 */
export const REFUND_DOCUMENT_TYPE = "SA";
export const refundDocumentReference = (srNo, tag) => `LASRF${text(srNo)}-${text(tag).toUpperCase().slice(0, 2)}`.slice(0, 16);

/*
 * One refund document for a customer's receipts refunded together (human, 2026-11-20: one FI document for the
 * customer's refund, not one per receipt). items: [{ r, amount }] in rupees. One customer debit per receipt, each
 * assigned to its own sanction, and the bank GL credited with the total. The reference is the request's first
 * receipt's SrNo + tag, so a retry of the same request finds the document it already posted.
 */
export function buildRefundJournalEntry(items, { companyCode, customerCode, referenceSrNo, tag, postingDate, reconGL = "" }) {
  if (!items.length) throw new DomainError("There is no receipt to refund.");
  const currency = items[0].r.currency || "INR";
  const values = items.map(({ r, amount }) => {
    const value = Math.round(Number(amount) * 100) / 100;
    if (!(value > 0)) throw new DomainError(`Receipt ${r.srNo} has no refund amount to post.`);
    return value;
  });
  const total = Math.round(values.reduce((t, v) => t + v, 0) * 100) / 100;
  const sanctions = [...new Set(items.map(({ r }) => text(r.sanctionNo).slice(0, 18)))];
  return {
    CompanyCode: companyCode,
    AccountingDocumentType: REFUND_DOCUMENT_TYPE,
    DocumentDate: postingDate,
    PostingDate: postingDate,
    DocumentReferenceID: refundDocumentReference(referenceSrNo, tag),
    AccountingDocumentHeaderText: "Customer Refund",
    TransactionCurrency: currency,
    _Item: [
      ...items.map(({ r }, i) => {
        const assignment = text(r.sanctionNo).slice(0, 18);
        return {
          LineCategory: "D",
          ...(reconGL && { GLAccount: reconGL }),
          Customer: customerCode,
          AmountInTransactionCurrency: values[i],
          TransactionCurrency: currency,
          ...(assignment && { AssignmentReference: assignment }),
          DocumentItemText: `Refund of receipt ${text(r.srNo)}`.slice(0, 50),
          DueCalculationBaseDate: postingDate,
        };
      }),
      {
        LineCategory: "G",
        GLAccount: BANK_GL_ACCOUNT,
        AmountInTransactionCurrency: -total,
        TransactionCurrency: currency,
        // One sanction: the credit is assigned to it, as each receipt's was; several sanctions: none.
        ...(sanctions.length === 1 && sanctions[0] && { AssignmentReference: sanctions[0] }),
        DocumentItemText: "Customer Refund",
      },
    ],
  };
}

/* The refund's document: the one SAP holds under its reference, else a new one. { number, fiscalYear,
   companyCode, reused }. Throws when SAP refused or the outcome is unknown; nothing is refunded then. */
async function postRefundBody(service, body, { companyCode, label }) {
  const filter = `CompanyCode eq '${quote(companyCode)}' and DocumentReferenceID eq '${quote(body.DocumentReferenceID)}'`;
  const found = await sapRequest(service, "GET", JOURNAL_ENTRY_SET, `$filter=${encodeURIComponent(filter)}`);
  if (found.status !== 200 || !Array.isArray(found.body?.value))
    throw sapFailed(
      `SAP could not be asked whether the refund document of ${label} already exists, so none was posted: ${odataErrorMessage(found.body, `HTTP ${found.status}.`)}`,
      found.status === 502 ? 503 : 502,
    );
  const existing = found.body.value.filter((x) => x.IsReversed !== true).map(documentOf).filter(Boolean)[0];
  if (existing) return { ...existing, reused: true };
  const res = await sapRequest(service, "POST", JOURNAL_ENTRY_SET, "", body);
  const doc = (res.status === 201 || res.status === 200) && documentOf(res.body);
  if (doc) return { ...doc, companyCode: doc.companyCode || companyCode, reused: false };
  if (res.status === 502 || res.status === 504)
    throw sapFailed(
      `SAP did not answer the posting of the refund document of ${label}, so it may or may not have been posted. ${odataErrorMessage(res.body)} Approving again finds it by its reference ${body.DocumentReferenceID} instead of posting a second one.`,
      503,
    );
  throw sapFailed(`SAP did not post the refund document of ${label}, so nothing was refunded: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
}

/* The refund request's one document, for the receipts refunded together: the one SAP holds under its reference,
   else a new one. { number, fiscalYear, companyCode, reused }. Throws when SAP refused or the outcome is unknown;
   nothing is refunded then. */
export async function postRefundRequestDocument(service, { companyCode, customerCode, items, referenceSrNo, tag, postingDate }) {
  const body = buildRefundJournalEntry(items, {
    companyCode,
    customerCode,
    referenceSrNo,
    tag,
    postingDate,
    reconGL: postingSettings(service, companyCode).reconGL,
  });
  const label = items.length === 1 ? `receipt ${items[0].r.srNo}` : `${items.length} receipts of customer ${customerCode}`;
  return postRefundBody(service, body, { companyCode, label });
}

/*
 * A journal entry posted as the caller gives it (the business's trade-invoice call on
 * ZFS_SD_FIACCDOC, human 2026-10-15): header and lines in LAS's names → the JournalEntry
 * create body, with the item numbers 1, 2, … as that call sent them. Checked: company
 * code, both dates, document type, currency; at least two lines, each a G/L line with its
 * account or a customer (D) line with its customer, a non-zero amount (signed: debit +,
 * credit −), and the lines summing to nothing. TestRun is true unless false is said. A
 * real posting needs a reference (DocumentReferenceID), which is looked up first so a
 * retry after a lost answer takes the document SAP already holds. SAP decides the rest.
 */
const paise = (v) => Math.round(Number(v) * 100);
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
export function buildJournalEntryRequest(input = {}) {
  const problems = [];
  const companyCode = text(input.companyCode).toUpperCase();
  const documentType = text(input.documentType).toUpperCase();
  const currency = text(input.currency).toUpperCase();
  const reference = text(input.reference);
  const headerText = text(input.headerText);
  const testRun = input.testRun !== false;
  if (!/^[A-Z0-9]{1,4}$/.test(companyCode)) problems.push("Enter the company code.");
  if (!isDate(text(input.documentDate))) problems.push("Document date must be a date (YYYY-MM-DD).");
  if (!isDate(text(input.postingDate))) problems.push("Posting date must be a date (YYYY-MM-DD).");
  if (!/^[A-Z0-9]{2}$/.test(documentType)) problems.push("Enter the document type (2 characters).");
  if (!/^[A-Z]{3}$/.test(currency)) problems.push("Enter the currency (3 letters).");
  if (reference.length > 16) problems.push("The reference is longer than SAP's 16 characters.");
  if (headerText.length > 25) problems.push("The header text is longer than SAP's 25 characters.");
  if (input.testRun !== undefined && typeof input.testRun !== "boolean") problems.push("Test run must be true or false.");
  if (!testRun && !reference) problems.push("A real posting needs a reference, so a retry finds the document instead of posting it twice.");
  const items = Array.isArray(input.items) ? input.items : [];
  if (items.length < 2) problems.push("A journal entry needs at least two lines.");
  const lines = items.map((it, i) => {
    const n = i + 1;
    const category = text(it.lineCategory || "G").toUpperCase();
    const glAccount = text(it.glAccount),
      customer = text(it.customer),
      itemText = text(it.text),
      valueDate = text(it.valueDate),
      assignment = text(it.assignment);
    const amount = paise(it.amount);
    if (!["G", "D"].includes(category)) problems.push(`Line ${n}: the line category is G (G/L account) or D (customer).`);
    if (category === "G" && !glAccount) problems.push(`Line ${n}: enter the G/L account.`);
    if (category === "D" && !customer) problems.push(`Line ${n}: enter the customer.`);
    if (!Number.isFinite(amount) || amount === 0) problems.push(`Line ${n}: enter an amount other than zero (debit +, credit −).`);
    if (itemText.length > 50) problems.push(`Line ${n}: the text is longer than SAP's 50 characters.`);
    if (valueDate && !isDate(valueDate)) problems.push(`Line ${n}: the value date must be a date (YYYY-MM-DD).`);
    return {
      AccountingDocumentItem: String(n),
      LineCategory: category,
      ...(glAccount && { GLAccount: glAccount }),
      ...(customer && { Customer: customer }),
      TransactionCurrency: currency,
      AmountInTransactionCurrency: amount / 100,
      ...(itemText && { DocumentItemText: itemText }),
      ...(valueDate && { ValueDate: valueDate }),
      ...(assignment && { AssignmentReference: assignment.slice(0, 18) }),
    };
  });
  const balance = items.reduce((s, it) => s + (Number.isFinite(paise(it.amount)) ? paise(it.amount) : 0), 0);
  if (items.length >= 2 && balance !== 0) problems.push(`The lines do not balance: debits and credits differ by ${(balance / 100).toFixed(2)}.`);
  if (problems.length) throw new DomainError(problems.join(" "));
  return {
    CompanyCode: companyCode,
    DocumentDate: text(input.documentDate),
    PostingDate: text(input.postingDate),
    AccountingDocumentType: documentType,
    ...(reference && { DocumentReferenceID: reference }),
    ...(headerText && { AccountingDocumentHeaderText: headerText }),
    TransactionCurrency: currency,
    TestRun: testRun,
    _Item: lines,
  };
}

/* The unreversed document SAP holds under a reference in a company code, or null. A read
   that fails throws: LAS then cannot know there is none, so it must not post. */
export async function findDocumentByReference(service, companyCode, reference) {
  const filter = `CompanyCode eq '${quote(companyCode)}' and DocumentReferenceID eq '${quote(reference)}'`;
  const res = await sapRequest(service, "GET", JOURNAL_ENTRY_SET, `$filter=${encodeURIComponent(filter)}`);
  if (res.status !== 200 || !Array.isArray(res.body?.value))
    throw sapFailed(
      `SAP could not be asked whether reference ${reference} is already posted in company code ${companyCode}, so nothing was posted: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`,
      res.status === 502 ? 503 : 502,
    );
  return res.body.value.filter((x) => x.IsReversed !== true).map(documentOf).filter(Boolean)[0] || null;
}

/*
 * Post (or test-run) a journal entry. Returns { testRun, request, document, reused }: the
 * document SAP made (null when a test run numbers none), or the one it already held under
 * the reference. Throws when SAP refused, and when its answer to a real posting was lost
 * (it may have posted then; posting again finds it by the reference).
 */
export async function postJournalEntry(service, input) {
  const body = buildJournalEntryRequest(input);
  const where = `company code ${body.CompanyCode}${body.DocumentReferenceID ? `, reference ${body.DocumentReferenceID}` : ""}`;
  const withCompany = (doc) => doc && { ...doc, companyCode: doc.companyCode || body.CompanyCode };
  if (!body.TestRun) {
    const existing = await findDocumentByReference(service, body.CompanyCode, body.DocumentReferenceID);
    if (existing) return { testRun: false, request: body, document: withCompany(existing), reused: true };
  }
  const res = await sapRequest(service, "POST", JOURNAL_ENTRY_SET, "", body);
  if (res.status === 201 || res.status === 200) {
    const doc = documentOf(res.body);
    if (body.TestRun) return { testRun: true, request: body, document: withCompany(doc), reused: false };
    if (doc) {
      console.log(`[FI] journal entry posted, ${where}: ${doc.number}/${doc.fiscalYear}`);
      return { testRun: false, request: body, document: withCompany(doc), reused: false };
    }
    throw sapFailed(`SAP answered HTTP ${res.status} without an accounting document number (${where}). Check JournalEntry in SAP before posting again.`, 502);
  }
  if (res.status === 502 || res.status === 504) {
    if (!body.TestRun) console.error(`[FI] journal entry, ${where}: no answer from SAP (HTTP ${res.status}); it may or may not have been posted.`);
    throw sapFailed(
      body.TestRun
        ? `SAP did not answer the test run (${where}); a test run posts nothing, so it can be run again. ${odataErrorMessage(res.body)}`
        : `SAP did not answer the posting (${where}), so it may or may not have been posted. ${odataErrorMessage(res.body)} Posting again finds a posted document by its reference instead of posting a second one.`,
      503,
    );
  }
  throw sapFailed(`SAP did not ${body.TestRun ? "test-run" : "post"} the journal entry (${where}): ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
}

/*
 * One FI document as SAP holds it (JournalEntry with its _Item lines), to show that a posting is in SAP
 * (human, 2026-11-17: the refund's FI document with "a hyper link to see it is created in sap properly").
 * null when SAP holds none; throws when SAP cannot be read.
 */
export async function readJournalEntry(service, { companyCode, document, fiscalYear }) {
  const cc = text(companyCode),
    no = text(document),
    fy = text(fiscalYear);
  if (!cc || !no || !/^\d{4}$/.test(fy)) throw new DomainError("Give the company code, the document number and its fiscal year.");
  const path = `${JOURNAL_ENTRY_SET}(CompanyCode='${quote(cc)}',FiscalYear='${quote(fy)}',AccountingDocument='${quote(no)}')`;
  const res = await sapRequest(service, "GET", path, "$expand=_Item");
  if (res.status === 404) return null;
  if (res.status !== 200)
    throw new DomainError(`SAP could not read FI document ${no}/${fy}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);
  const h = res.body || {};
  return {
    companyCode: text(h.CompanyCode),
    number: text(h.AccountingDocument),
    fiscalYear: text(h.FiscalYear),
    type: text(h.AccountingDocumentType),
    documentDate: text(h.DocumentDate),
    postingDate: text(h.PostingDate),
    period: text(h.FiscalPeriod),
    reference: text(h.DocumentReferenceID),
    headerText: text(h.AccountingDocumentHeaderText),
    currency: text(h.TransactionCurrency),
    createdBy: text(h.AccountingDocCreatedByUser),
    reversed: h.IsReversed === true,
    reverseDocument: /[1-9]/.test(text(h.ReverseDocument)) ? `${text(h.ReverseDocument)}/${text(h.ReverseDocumentFiscalYear)}` : "",
    items: (h._Item || []).map((i) => ({
      item: text(i.AccountingDocumentItem),
      category: text(i.LineCategory),
      glAccount: text(i.GLAccount),
      customer: text(i.Customer),
      supplier: text(i.Supplier),
      amount: Number(i.AmountInTransactionCurrency) || 0,
      currency: text(i.TransactionCurrency),
      assignment: text(i.AssignmentReference),
      text: text(i.DocumentItemText),
    })),
  };
}
