/*
 * How a customer's Loan Closure request (workspace/portal-closure-store.mjs, the backend's own store) and SAP's closure row find each other
 * (2026-11-23). Pure, with no file access, because it also runs in the browser build (relay mode runs LAS's commands there, where the
 * backend's store cannot be read): the maker's Initiate starts the closure's own Initiate remark (ZinitRemarks) with "Customer request
 * CR-XXXXXXXX", so the link lives in SAP, and everything here reads it from the closure.
 */
export const REQUEST_MARK = "Customer request";
// CR-… for a request kept in the file, CL-… once SAP numbers it (ZFS_LAS23).
const MARKED = /^Customer request ((?:CR|CL)-[A-Z0-9]{8})\b/;
const text = (v) => String(v ?? "").trim();

/* The Initiate remark for a request (SAP's limit, 200): the mark and the id first, then the customer's own words as far as they fit. */
export const markedRemark = (id, note = "") => `${REQUEST_MARK} ${id}${text(note) ? `: ${text(note)}` : ""}`.slice(0, 200);

/* The request a closure answers (its id), or "" for one the maker started on their own. */
export const requestIdOfClosure = (closure) => MARKED.exec(text(closure?.initRemarks))?.[1] || "";

/* The closure of a request: the first one made on its facility that carries its mark (the facility's later closures are the maker's own). */
export const closureOfRequest = (r, closures = []) =>
  (closures || [])
    .filter((c) => c.proposalId === r.proposalId && requestIdOfClosure(c) === r.id)
    .sort((a, b) => Number(a.closureNo) - Number(b.closureNo))[0];

/* The id a closure is told to the customer under (the notification's application_ref, the portal's Loan Closure row): the customer's request
   that led to it, else CLS-<company code>-<closure no.> for one the maker started on their own. `fromCustomer` says which. */
export function closureRefOf(closure) {
  const id = requestIdOfClosure(closure);
  return id ? { ref: id, fromCustomer: true } : { ref: `CLS-${text(closure?.companyCode)}-${text(closure?.closureNo)}`, fromCustomer: false };
}
