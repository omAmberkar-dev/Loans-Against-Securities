/*
 * A sanction's security pledge, for the customer portal's Sanction Tracker (2026-11-23): the customer journey API sends each sanction a
 * `pledge` block worked out by LAS's OWN pledging logic (src/utils/pledging.js pledgingOf, the one the maker's and checker's screens read),
 * from TPI's records of the application, never a status of the portal's own making.
 *
 *   state      not_started   TPI holds no pledge of it yet
 *              initiated     the pledge was sent to TPI and not every line is Pledged yet (a retry sends more lines: still initiated)
 *              pledged       every line of it is Pledged in TPI (or SAP's own PledgedOn, which the sanction pipeline writes only once
 *                            every line read Pledged, says so when TPI cannot be read now)
 *              attention     TPI shows a status LAS does not count as pledged (an unexpected code), or the collateral changed after
 *                            pledging: said, never shown as pledged
 *              unknown       TPI could not be read and SAP has no marker: neither started nor pledged is claimed
 *   initiatedOn / pledgedOn   the day TPI first received it / the day its last line was Pledged ("" until it happened)
 *   lines      [{ isin, quantity, status, on }] the securities as TPI holds them (never a demat number)
 *   message    TPI's words for `attention`
 *
 * TPI has no "failed" status (pledging.js: only Initiated and Pledged), so a pledge that did not go through simply stays initiated.
 * A read of TPI that fails never fails the journey: every sanction then reads `unknown` (or `pledged` where SAP says so).
 */
import { lineStatusText, pledgingOf } from "../../src/utils/pledging.js";
import { readPledging } from "./tpi-pledging.mjs";

const text = (v) => String(v ?? "").trim();
const day = (v) => (/^\d{4}-\d{2}-\d{2}/.test(text(v)) ? text(v).slice(0, 10) : "");

export const PLEDGE_STATE = { notStarted: "not_started", initiated: "initiated", pledged: "pledged", attention: "attention", unknown: "unknown" };

/* One application's pledge block. `pledging` is TPI's list ({ records, truncated, error }), or { error } when it could not be read. */
export function pledgeOf(p, pledging) {
  const v = pledgingOf(p, pledging);
  const lines = (v.lines || []).map((l) => ({ isin: text(l.isin), quantity: l.quantity ?? null, status: lineStatusText(l), on: day(l.updatedAt || l.createdAt) }));
  const marker = day(p?.pledgedOn);
  const block = (state, extra = {}) => ({ state, initiatedOn: day(v.submittedAt), pledgedOn: "", lines, ...extra });
  if (v.code === "pledged" || v.code === "extra") return block(PLEDGE_STATE.pledged, { pledgedOn: day(v.pledgedAt) || marker });
  if (v.code === "initiated") return block(PLEDGE_STATE.initiated);
  if (v.code === "other" || v.code === "changed") return block(PLEDGE_STATE.attention, { message: text(v.label) });
  // No record in TPI, or TPI unreadable: SAP's own marker still proves a pledge that was confirmed; otherwise nothing is claimed.
  if (marker) return block(PLEDGE_STATE.pledged, { pledgedOn: marker });
  if (v.code === "none" && !v.incomplete) return block(PLEDGE_STATE.notStarted);
  return block(PLEDGE_STATE.unknown);
}

/*
 * TPI's list for the journey: read (cached five seconds by readPledging), and { error } when it cannot be. Under `node --test` nothing is read
 * unless a test injects `deps.readPledging`: a test must never reach TPI by accident.
 */
export async function readTpiPledging(deps = {}) {
  const read = deps.readPledging || (process.env.NODE_TEST_CONTEXT ? null : readPledging);
  if (!read) return { error: "TPI is not read here." };
  try {
    return await read({ timeout: 8000 });
  } catch (e) {
    console.error(`CUSTOMER_PLEDGE_NOT_READ: ${e.message}`);
    return { error: e.message || "TPI could not be read." };
  }
}
