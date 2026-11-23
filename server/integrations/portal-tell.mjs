/*
 * Tells one portal customer one notice from a place that has no mail to hang it on (2026-11-23): the sanction pipeline, the refund request
 * routes, the closure steps. Fire and forget: the action it follows already happened in SAP, so a notice that fails is logged, never thrown.
 * `partner` is the SAP business partner; the portal id is read from it (portal-events.mjs announce), so only a PORTAL-<id> customer is told.
 *
 * Under `node --test` nothing is sent unless a test injects `tell.announce`: a test must never reach SAP or the portal by accident.
 */
export const tell = { announce: null };

/* False under `node --test` unless a test injects `tell.announce`: callers that would read SAP only to build a notice check it first. */
export const canTell = () => !(process.env.NODE_TEST_CONTEXT && !tell.announce);

export async function tellCustomer(partner, notice) {
  if (!notice) return { skipped: "no notice" };
  if (process.env.NODE_TEST_CONTEXT && !tell.announce) return { skipped: "under test" };
  try {
    const run = tell.announce || (async (...args) => (await import("./portal-events.mjs")).announce(...args));
    return await run(partner, [notice]);
  } catch (e) {
    console.error(`PORTAL_NOTICE_FAILED ${notice.source_key}: ${e.message}`);
    return { error: e.message };
  }
}
