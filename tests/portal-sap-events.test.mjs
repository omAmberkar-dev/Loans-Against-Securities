import test from "node:test";
import assert from "node:assert/strict";
import { pollPortalEvents, portalEventHandlers } from "../server/integrations/portal-sap-events.mjs";

/*
 * The portal's events read from SAP (integrations/portal-sap-events.mjs): each action goes to its handler with the T047 row read for
 * an agreement; a return of another type than a loan application, and a signed event with no signing row, are bad rows; the
 * cursor passes what was handled. Handlers and SAP are doubles.
 */
const ev = (seq, action, obj_type, obj_key) => ({ seq_no: String(seq), source_key: `S${seq}`, action, obj_type, obj_key, target_app: "LAS" });

test("agreement.signed reads the T047 row and hands it to the signed handler; a missing row is a bad row", async () => {
  const seen = [];
  const h = portalEventHandlers({
    readSigning: async (id) => (id === "9990-1-1" ? { agreement_id: id } : null),
    signedFromSap: async (row) => (seen.push(row.agreement_id), { status: "done" }),
  });
  assert.deepEqual(await h["agreement.signed"](ev(1, "agreement.signed", "AGREEMENT", "9990-1-1")), { status: "done" });
  assert.deepEqual(seen, ["9990-1-1"]);
  assert.match((await h["agreement.signed"](ev(2, "agreement.signed", "AGREEMENT", "9990-9-9"))).reason, /no signing row/);
});

test("return.resubmitted: a loan application goes to the loan handler, another type is a bad row", async () => {
  const seen = [];
  const h = portalEventHandlers({ resubmittedFromSap: async (e) => (seen.push(e.obj_key), { status: "done" }) });
  assert.deepEqual(await h["return.resubmitted"](ev(3, "return.resubmitted", "LOAN_APP", "9990/10000254")), { status: "done" });
  assert.deepEqual(seen, ["9990/10000254"]);
  assert.match((await h["return.resubmitted"](ev(4, "return.resubmitted", "DRAWDOWN", "9990/1"))).reason, /no LAS handler yet for a DRAWDOWN/);
});

test("a run reads the events, handles them, and moves the cursor past them", async () => {
  const writes = [];
  const out = await pollPortalEvents({
    core: { key: "lasCore" },
    log: () => {},
    readAll: async () => [ev(5, "return.resubmitted", "LOAN_APP", "9990/10000254"), ev(6, "agreement.renewal_requested", "AGREEMENT", "9990-1-1")],
    request: async (_s, method, path, _q, body) => {
      if (method === "GET") return { status: 404, body: {} };
      writes.push({ method, path, body });
      return { status: 201, body: {} };
    },
    resubmittedFromSap: async () => ({ status: "done" }),
  });
  assert.deepEqual([out.handled, out.skipped, out.errors, out.lastSeqNo], [1, 1, 0, 6]);
  assert.deepEqual(writes[0].body, { consumer: "LAS", last_seq_no: 6 });
});
