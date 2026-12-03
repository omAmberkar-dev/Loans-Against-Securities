/*
 * The applications the maker has sent to the checker, kept on the application's own SAP row (LasSanction, T001, service "lasSanction") instead
 * of data/sent-to-checker.json (AGENTS.md; services/sent-to-checker.mjs). SAP keeps such an application at Status 01 the whole time, so the
 * send is two columns of the row, exposed on 2026-12-03 (ZFS_R_LASSANCTIONTP, ZFS_C_LASSANCTIONTP and the behaviour mapping):
 *
 *   SentToCheckerBy (100)  who sent it        SentToCheckerAt (DateTimeOffset)  when; empty while it is with the maker
 *
 *   readSentIdsFromSap(service)              the ids ("<companyCode>/<SrNo>") of the rows whose SentToCheckerAt really holds a value
 *   writeSentToSap(service, id, by, sent)    sent true: sets both; false: clears both (a row that is not marked is left untouched, so a decision
 *                                            on an application that was never sent writes nothing). The row's ETag is sent with the PATCH.
 *
 * The id is the workspace's: company code and serial number as SAP holds them. A row SAP does not have is a 404 when sending, and nothing to clear
 * when clearing. Whether the status restructure (one status that says where a record is) replaces this later is a separate decision.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { LAS_SANCTION_SET, lasSanctionPath } from "./loan-sanction.mjs";
import { readAll } from "./security-class.mjs";

const text = (v) => String(v ?? "").trim();
const ok = (res) => res.status >= 200 && res.status < 300;
const refused = (what, res) =>
  new DomainError(`SAP ${res.status === 502 ? "could not be reached, so" : "refused"} ${what}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);

/* A real timestamp: null, empty, or SAP's initial value (year 0001) is not a send. */
const isSet = (v) => !!text(v) && !/^0001-01-01|^0000/.test(text(v));
export const idOf = (row) => `${text(row.CompanyCode)}/${text(row.SrNo)}`;

function splitId(id) {
  const at = String(id).indexOf("/");
  if (at < 1 || at === String(id).length - 1) throw new DomainError(`"${id}" is not an application id (company code/serial number).`, 400);
  return { companyCode: String(id).slice(0, at), srNo: String(id).slice(at + 1) };
}

/* The filter is not used: SAP stores an empty timestamp as an initial value, so `SentToCheckerAt ne null` is true for every row (found 2026-12-03: all 61
   applications came back). Only the three columns are read, and a row is "sent" when its SentToCheckerAt really holds a value. */
export async function readSentIdsFromSap(service, deps = {}) {
  const rows = await (deps.readAll || readAll)(service, LAS_SANCTION_SET, "$select=CompanyCode,SrNo,SentToCheckerBy,SentToCheckerAt", "applications sent to the checker");
  return rows.filter((r) => isSet(r.SentToCheckerAt)).map(idOf);
}

export async function writeSentToSap(service, id, by, sent, deps = {}) {
  const request = deps.request || sapRequest;
  const { companyCode, srNo } = splitId(id);
  const path = lasSanctionPath(companyCode, srNo);
  const read = await request(service, "GET", path);
  if (read.status === 404) {
    if (!sent) return;
    throw new DomainError(`SAP has no application ${id}, so its send to the checker cannot be kept.`, 404);
  }
  if (!ok(read)) throw refused(`the application ${id}`, read);
  const marked = isSet(read.body?.SentToCheckerAt);
  if (!sent && !marked) return;
  const etag = read.body?.["@odata.etag"];
  if (!etag) throw new DomainError(`SAP did not return application ${id} with an ETag (HTTP ${read.status}).`, 502);
  const fields = sent
    ? { SentToCheckerBy: text(by).slice(0, 100), SentToCheckerAt: (deps.now || (() => new Date().toISOString()))() }
    : { SentToCheckerBy: "", SentToCheckerAt: null };
  const res = await request(service, "PATCH", path, "", fields, { "if-match": etag });
  if (!ok(res)) throw refused(`the ${sent ? "send to the checker" : "clearing of the send"} of application ${id}`, res);
}
