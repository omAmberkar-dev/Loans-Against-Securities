/*
 * Applications the maker has sent to the checker (2026-11-23). SAP keeps such an application as Status 01 (pending) all
 * the time, so the send itself is kept here, by LAS: the checker's queue reads it when the workspace loads, and the
 * application shows at sanction approval (stage 30) until the checker decides it.
 *
 * The record is a list of application ids (`companyCode/srNo`), with who sent it and when. Where it is kept depends on
 * where the code runs, so this module holds no storage of its own: the server registers a file store
 * (integrations/sent-to-checker-store.mjs) and the browser, where the SAP routes also run, registers one that calls the
 * backend (src/local-api/router.js). Nothing here is a database.
 *
 *   sentToCheckerIds()                    the ids sent and not yet decided: string[]
 *   markSentToChecker(id, by, sent)       sent true when the maker sends it; false when the checker decides it
 *   setSentToCheckerStore({ read, write })  registers where the record is kept
 */
let store = {
  // Until a store is registered (a test, or an environment that registers none), nothing is recorded.
  read: async () => [],
  write: async () => {},
};

export const setSentToCheckerStore = (impl) => {
  store = impl;
};

export const sentToCheckerIds = async () => {
  try {
    const ids = await store.read();
    return Array.isArray(ids) ? ids.map(String) : [];
  } catch {
    // An unreadable record is the same as none: the applications then show where SAP has them.
    return [];
  }
};

export const markSentToChecker = (id, by, sent) => store.write(String(id), String(by || ""), sent === true);
