import test from "node:test";
import assert from "node:assert/strict";
import { pollAgreementEvents, readCursor, readNewEvents, readSigning } from "../server/integrations/sap/agreement-events.mjs";

/*
 * Reading the agreement events from SAP (integrations/sap/agreement-events.mjs) against injected fakes: only events for LAS after the
 * cursor, in order; the window re-read and repeats dropped (source_key, then obj_key + action); the cursor moved only after the batch,
 * not past a handler that threw, and past a bad row. No SAP is called.
 */
const core = { key: "lasCore" };
const ev = (seq, action = "agreement.signed", key = "A1", source = `S${seq}`) => ({ seq_no: String(seq), action, obj_key: key, source_key: source, target_app: "LAS" });
const fake = ({ events = [], cursor = null } = {}) => {
  const writes = [];
  return {
    writes,
    deps: {
      readAll: async (_s, _set, query) => {
        writes.push({ read: decodeURIComponent(query) });
        return events;
      },
      request: async (_s, method, path, _q, body, headers) => {
        if (method === "GET") return cursor ? { status: 200, body: { last_seq_no: cursor, "@odata.etag": 'W/"C"' } } : { status: 404, body: {} };
        writes.push({ method, path, body, headers });
        return { status: 201, body: {} };
      },
      log: () => {},
    },
  };
};

test("no cursor yet: everything for LAS is new; the first run creates the cursor at the last event handled", async () => {
  const { writes, deps } = fake({ events: [ev(1), ev(2, "agreement.renewal_requested", "A2")] });
  const seen = [];
  const out = await pollAgreementEvents(core, { "agreement.signed": async (e) => (seen.push(e.seq_no), { status: "done" }) }, deps);
  assert.deepEqual(seen, ["1"]);
  assert.deepEqual([out.handled, out.skipped, out.errors, out.lastSeqNo], [1, 1, 0, 2]);
  const write = writes.find((w) => w.method);
  assert.deepEqual([write.method, write.path, write.body], ["POST", "LasEventCursor", { consumer: "LAS", last_seq_no: 2 }]);
});

test("the read asks for target_app LAS after (cursor - 50), and rows at or before the cursor are not handled again", async () => {
  const { writes, deps } = fake({ events: [ev(98), ev(100), ev(101)], cursor: 100 });
  const seen = [];
  await pollAgreementEvents(core, { "agreement.signed": async (e) => (seen.push(Number(e.seq_no)), { status: "done" }) }, deps);
  assert.match(writes[0].read, /target_app eq 'LAS' and seq_no gt 50/);
  assert.deepEqual(seen, [101]);
  const patch = writes.find((w) => w.method === "PATCH");
  assert.deepEqual([patch.path, patch.body, patch.headers["If-Match"]], ["LasEventCursor(consumer='LAS')", { last_seq_no: 101 }, 'W/"C"']);
});

test("repeats are dropped by source_key, and a second row of the same action on the same record is handled once", async () => {
  const events = await readNewEvents(core, 0, { readAll: async () => [ev(1, "agreement.renewal_withdrawn", "A1", "X"), ev(2, "agreement.renewal_withdrawn", "A1", "X"), ev(3, "agreement.renewal_withdrawn", "A1", "Y"), ev(4, "agreement.signed", "A1", "Z")] });
  assert.deepEqual(events.map((e) => e.seq_no), ["1", "4"]);
});

test("a handler that throws leaves the cursor before that event; the events before it are kept", async () => {
  const { writes, deps } = fake({ events: [ev(1), ev(2, "agreement.signed", "A2"), ev(3, "agreement.signed", "A3")] });
  await assert.rejects(
    pollAgreementEvents(core, { "agreement.signed": async (e) => { if (e.obj_key === "A2") throw new Error("SAP down"); return { status: "done" }; } }, deps),
    /SAP down/,
  );
  assert.equal(writes.find((w) => w.method).body.last_seq_no, 1);
});

test("a bad row is counted, logged and passed; nothing handled and nothing new moves no cursor", async () => {
  const logs = [];
  const { writes, deps } = fake({ events: [ev(5)], cursor: 4 });
  const out = await pollAgreementEvents(core, { "agreement.signed": async () => ({ status: "error", reason: "no signed document" }) }, { ...deps, log: (m) => logs.push(m) });
  assert.deepEqual([out.handled, out.errors, out.lastSeqNo], [0, 1, 5]);
  assert.match(logs[0], /AGREEMENT_EVENT_ERROR seq=5 agreement.signed A1: no signed document/);
  const quiet = fake({ events: [], cursor: 4 });
  await pollAgreementEvents(core, {}, quiet.deps);
  assert.equal(quiet.writes.filter((w) => w.method).length, 0);
  assert.ok(writes.some((w) => w.method === "PATCH"));
});

test("the cursor and the signing row: 404 is none, a refusal is SAP's words", async () => {
  assert.deepEqual(await readCursor(core, { request: async () => ({ status: 404, body: {} }) }), { lastSeqNo: 0, exists: false });
  assert.equal(await readSigning({ key: "lasAgr" }, "9990-1-1", { request: async () => ({ status: 404, body: {} }) }), null);
  await assert.rejects(readSigning({ key: "lasAgr" }, "9990-1-1", { request: async () => ({ status: 400, body: { error: { message: { value: "Nope" } } } }) }), (e) => e.status === 502 && /Nope/.test(e.message));
});
