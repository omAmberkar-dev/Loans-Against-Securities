/*
 * The agreement events LAS reads from SAP (no-database plan, 2026-11-27), in place of the portal's HTTP calls. SAP's T030 (service
 * "lasCore", entity LasEvent) holds one row per event, in global order (`seq_no`); LAS is the consumer "LAS" of those with
 * target_app 'LAS', and its place is the cursor row T089 (entity LasEventCursor, key consumer, last_seq_no).
 *
 *   agreement.signed               obj_type AGREEMENT, obj_key = agreement_id; written by SAP in the transaction that creates the
 *                                  customer's T047 row (the signing evidence). LAS reads the T047 row and does what it did on the
 *                                  portal's HTTP event: links the signed PDF the portal put in DMS (T047 signed_doc_number) in T015,
 *                                  moves the sanction to the signed stage and starts pledging.
 *   agreement.renewal_requested    LAS reads the T048 row itself where it shows the task; nothing to do here.
 *   agreement.renewal_withdrawn
 *
 * The reading rules (LASCC-Re-Architecture's contract): read target_app 'LAS' with seq_no greater than (last_seq_no - 50), in order;
 * drop repeats by source_key (the window re-reads some) and then by obj_key + action (a repeated update writes a second row); move the
 * cursor only after the batch was handled. A handler that throws stops the batch there, the cursor stays before it, and the next run
 * tries again; a handler that answers { status: "error" } is a bad row (logged, skipped, the cursor passes it).
 */
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { DomainError } from "../../services/index.mjs";
import { readAll } from "./security-class.mjs";

export const CONSUMER = "LAS";
export const WINDOW = 50;
const ok = (res) => res.status >= 200 && res.status < 300;
const quote = (v) => String(v ?? "").replace(/'/g, "''");
const cursorPath = `LasEventCursor(consumer='${CONSUMER}')`;
const refused = (what, res) => new DomainError(`SAP ${res.status === 502 ? "could not be reached, so" : "refused"} ${what}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);

/* { lastSeqNo, etag, exists }: where LAS had got to. */
export async function readCursor(core, deps = {}) {
  const res = await (deps.request || sapRequest)(core, "GET", cursorPath);
  if (res.status === 404) return { lastSeqNo: 0, exists: false };
  if (!ok(res)) throw refused("the event cursor", res);
  return { lastSeqNo: Number(res.body?.last_seq_no) || 0, etag: res.body?.["@odata.etag"], exists: true };
}

/* The cursor moved to `seqNo` (created on the first run). */
export async function writeCursor(core, cursor, seqNo, deps = {}) {
  const request = deps.request || sapRequest;
  const res = cursor.exists
    ? await request(core, "PATCH", cursorPath, "", { last_seq_no: seqNo }, { "If-Match": cursor.etag || "*" })
    : await request(core, "POST", "LasEventCursor", "", { consumer: CONSUMER, last_seq_no: seqNo });
  if (!ok(res)) throw refused("the event cursor", res);
}

/* The events for LAS after the cursor, oldest first, repeats dropped (by source_key, then by obj_key + action). */
export async function readNewEvents(core, lastSeqNo, deps = {}) {
  const from = Math.max(0, lastSeqNo - WINDOW);
  const filter = `$filter=${encodeURIComponent(`target_app eq 'LAS' and seq_no gt ${from}`)}&$orderby=seq_no`;
  const rows = (await (deps.readAll || readAll)(core, "LasEvent", filter, "events for LAS")).sort((a, b) => Number(a.seq_no) - Number(b.seq_no));
  const seenKey = new Set();
  const seenAction = new Set();
  const out = [];
  for (const e of rows) {
    if (seenKey.has(e.source_key)) continue;
    seenKey.add(e.source_key);
    // Already handled: at or before the cursor (the window only re-reads them to catch a row committed late).
    if (Number(e.seq_no) <= lastSeqNo) continue;
    const once = `${e.obj_key}|${e.action}`;
    if (seenAction.has(once)) continue;
    seenAction.add(once);
    out.push(e);
  }
  return out;
}

/* The customer's signing evidence row (T047) of an agreement, or null. */
export async function readSigning(agr, agreementId, deps = {}) {
  const res = await (deps.request || sapRequest)(agr, "GET", `LasAgreementSigning(agreement_id='${quote(agreementId)}')`);
  if (res.status === 404) return null;
  if (!ok(res)) throw refused(`the signing row of agreement ${agreementId}`, res);
  return res.body;
}

/*
 * One run: handlers: { "agreement.signed": async (event) => ({ status: "done" | "duplicate" | "error", reason? }) }. An action with no
 * handler is passed over. Resolves { handled, skipped, errors, lastSeqNo }.
 */
export async function pollAgreementEvents(core, handlers, deps = {}) {
  const cursor = await readCursor(core, deps);
  const events = await readNewEvents(core, cursor.lastSeqNo, deps);
  const log = deps.log || ((m) => console.error(m));
  const result = { handled: 0, skipped: 0, errors: 0, lastSeqNo: cursor.lastSeqNo };
  let reached = cursor.lastSeqNo;
  try {
    for (const e of events) {
      const handler = handlers[e.action];
      if (!handler) result.skipped++;
      else {
        const out = await handler(e);
        if (out?.status === "error") {
          result.errors++;
          log(`AGREEMENT_EVENT_ERROR seq=${e.seq_no} ${e.action} ${e.obj_key}: ${out.reason || "bad row"}`);
        } else result.handled++;
      }
      reached = Number(e.seq_no);
    }
  } finally {
    // The cursor passes only what was handled or skipped on purpose; a handler that threw leaves it before that event.
    if (reached > cursor.lastSeqNo) {
      await writeCursor(core, cursor, reached, deps);
      result.lastSeqNo = reached;
    }
  }
  return result;
}
