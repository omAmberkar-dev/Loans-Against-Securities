/*
 * A loan closure's documents in SAP DMS (human, 2026-11-17): the Loan Closure Letter and the No Dues
 * Certificate, filed once the closure is done. The upload is the one the customer documents use (service
 * "lasDms", ZFS_SB_ALMDMSDOC_O4_API: POST Document/SAP__self.Upload {FileName, MimeType, Description,
 * Content}, Content base64url WITH its "=" padding, L-707); DSA's own backend files its invoices the same
 * way (it sends no DMS category either). SAP's document number is kept on the closure row (LetterDocNo,
 * CertDocNo): that row is the link, so no link table and no DMS category are needed yet. A DMS category
 * for closure documents, and a link row like T017's, are for the SAP team to add if they want the
 * documents found by category (docs/LOAN-CLOSURE.md, open points).
 *
 * The upload has no idempotency key, so a request that got no answer may have stored the file: the error
 * says so, and the processor (which tries a failed step again) is the only caller.
 */
import { DomainError } from "../../services/errors.mjs";
import { toSapBase64 } from "../../services/customer-document-rules.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { optionalSapService } from "./customer.mjs";

const unpad = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");

/* Files one document of a closure: returns SAP DMS's document number (no leading zeros).
   m: { closure, document: { title, name, bytes } }. */
export async function storeClosureDocument({ closure, document }, { service = optionalSapService("lasDms") } = {}) {
  if (!service) throw new DomainError("SAP DMS (lasDms) is not set up in config/sap-services.json.", 503);
  const body = {
    FileName: document.name,
    MimeType: "application/pdf",
    // DMS's Description holds 40.
    Description: `${document.title} ${closure.closureNo}`.slice(0, 40),
    Content: toSapBase64(Buffer.from(document.bytes).toString("base64")),
  };
  const res = await sapRequest(service, "POST", "Document/SAP__self.Upload", "", body);
  if (res.status === 502 || res.status === 504)
    throw new DomainError(`SAP DMS did not answer, so the ${document.title} may or may not have been stored. ${odataErrorMessage(res.body)}`, 503);
  if (res.status < 200 || res.status > 299)
    throw new DomainError(`SAP DMS refused the ${document.title}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
  const number = unpad(res.body?.DocumentNumber);
  if (!number) throw new DomainError(`SAP DMS answered HTTP ${res.status} without a document number for the ${document.title}.`, 502);
  return number;
}
