/*
 * What the Customer Onboarding portal tells LAS through SAP (no-database plan, 2026-11-27), read from T030 (sap/agreement-events.mjs) on
 * a timer, only with PORTAL_PATH_SAP=on; the portal's HTTP calls keep working beside it until the cutover.
 *
 *   agreement.signed     the customer signed an agreement: link the signed PDF, move the sanction to signed, start pledging
 *                        (portal-agreements.mjs signedFromSap)
 *   return.resubmitted   the customer corrected a returned record: for a loan application (obj_type LOAN_APP) the corrected terms go
 *                        to T001 and it is Pending again (portal-loan-pushback.mjs resubmittedFromSap). Any other type is logged and
 *                        passed over: no LAS handler for it yet.
 *   agreement.renewal_*  LAS reads T048 where it shows the task: no handler.
 */
import { sapPortalPath } from "../config.mjs";
import { signedFromSap } from "./portal-agreements.mjs";
import { resubmittedFromSap } from "./portal-loan-pushback.mjs";
import { sapService } from "./sap/customer.mjs";
import { pollAgreementEvents, readSigning } from "./sap/agreement-events.mjs";

export const EVENT_INTERVAL_MS = 30000;

/* The handlers by event action; `d` swaps the readers and the actions for the tests. */
export function portalEventHandlers(d = {}) {
  const signed = d.signedFromSap || signedFromSap;
  const resubmitted = d.resubmittedFromSap || resubmittedFromSap;
  const signing = d.readSigning || ((id) => readSigning(sapService("lasAgr"), id));
  return {
    "agreement.signed": async (e) => {
      const row = await signing(e.obj_key);
      return row ? signed(row) : { status: "error", reason: `agreement ${e.obj_key} has no signing row (T047)` };
    },
    "return.resubmitted": async (e) =>
      e.obj_type === "LOAN_APP" ? resubmitted(e) : { status: "error", reason: `no LAS handler yet for a ${e.obj_type} return` },
  };
}

/* One run; resolves { handled, skipped, errors, lastSeqNo }. */
export const pollPortalEvents = (d = {}) => pollAgreementEvents(d.core || sapService("lasCore"), portalEventHandlers(d), d);

let running = false;
/* The timer: every 30 seconds, one run at a time, a failed run logged and tried again. Off unless PORTAL_PATH_SAP=on. */
export function startPortalEvents() {
  if (!sapPortalPath()) return;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const out = await pollPortalEvents();
      if (out.handled || out.errors) console.log(`PORTAL_SAP_EVENTS handled=${out.handled} errors=${out.errors} cursor=${out.lastSeqNo}`);
    } catch (e) {
      console.error(`PORTAL_SAP_EVENTS_FAILED ${e.message}`);
    } finally {
      running = false;
    }
  };
  setInterval(tick, EVENT_INTERVAL_MS).unref();
  setTimeout(tick, 5000).unref();
  console.log("Portal events from SAP: reading T030 every 30 seconds (PORTAL_PATH_SAP=on)");
}
