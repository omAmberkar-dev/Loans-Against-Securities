import test from "node:test";
import assert from "node:assert/strict";
import { PLEDGE_STATE, pledgeOf, readTpiPledging } from "../server/integrations/customer-pledge.mjs";

/*
 * A sanction's security pledge for the portal's Sanction Tracker (2026-11-23): LAS's own pledging logic (pledgingOf) over TPI's records, never a
 * status of the portal's own. TPI has only Initiated (01) and Pledged (02); a retry sends more lines; a pledge is never claimed that TPI (or SAP's
 * own PledgedOn) does not confirm.
 */
const P = { companyCode: "9990", sapSrNo: "10000191", collateralLines: [{ securityClass: "400117", lineNo: "00000001", quantity: 1000 }, { securityClass: "400118", lineNo: "00000002", quantity: 500 }] };
const line = (security, status, over = {}) => ({ id: 1, lineNo: security === "400117" ? "00000001" : "00000002", security, isin: security === "400117" ? "INE040A01034" : "INE002A01018", dematNumber: "1203320000012345", quantity: security === "400117" ? 1000 : 500, status, statusDesc: "", createdAt: "2026-11-20T10:00:00", updatedAt: "2026-11-20T10:00:00", ...over });
const record = (lines) => ({ records: [{ companyCode: "9990", sanctionNo: "10000191", lines }] });

test("no TPI record: not started; a list that may be cut off or unreadable claims nothing", () => {
  assert.equal(pledgeOf(P, { records: [] }).state, PLEDGE_STATE.notStarted);
  assert.equal(pledgeOf(P, { records: [], truncated: true }).state, PLEDGE_STATE.unknown);
  assert.equal(pledgeOf(P, { error: "TPI is down" }).state, PLEDGE_STATE.unknown);
  // Another application's record is not this one's.
  assert.equal(pledgeOf(P, { records: [{ companyCode: "9990", sanctionNo: "55", lines: [line("400117", "02")] }] }).state, PLEDGE_STATE.notStarted);
});

test("initiated: any line still 01, with the day TPI first received it, and no pledged date", () => {
  const b = pledgeOf(P, record([line("400117", "02", { updatedAt: "2026-11-21T09:00:00" }), line("400118", "01")]));
  assert.equal(b.state, PLEDGE_STATE.initiated);
  assert.equal(b.initiatedOn, "2026-11-20");
  assert.equal(b.pledgedOn, "");
});

test("pledged only once every line is 02: the actual dates, the securities by ISIN, and never a demat number", () => {
  const b = pledgeOf(P, record([line("400117", "02", { updatedAt: "2026-11-21T09:00:00" }), line("400118", "02", { updatedAt: "2026-11-22T11:30:00" })]));
  assert.equal(b.state, PLEDGE_STATE.pledged);
  assert.deepEqual([b.initiatedOn, b.pledgedOn], ["2026-11-20", "2026-11-22"]);
  assert.deepEqual(b.lines.map((l) => [l.isin, l.quantity, l.status]), [["INE040A01034", 1000, "Pledged"], ["INE002A01018", 500, "Pledged"]]);
  assert.ok(!JSON.stringify(b).includes("1203320000012345"), "the demat number never reaches the customer");
});

test("a retry (more lines sent while another is still 01) stays initiated, and the first initiation date is kept", () => {
  const b = pledgeOf(P, record([line("400117", "02"), line("400118", "01", { id: 2, createdAt: "2026-11-20T10:00:00" }), line("400118", "01", { id: 3, createdAt: "2026-11-22T08:00:00" })]));
  assert.equal(b.state, PLEDGE_STATE.initiated);
  assert.equal(b.initiatedOn, "2026-11-20");
});

test("an unexpected TPI status, or collateral changed after pledging, needs attention and is never shown as pledged", () => {
  const odd = pledgeOf(P, record([line("400117", "02"), line("400118", "03", { statusDesc: "Unpledge requested" })]));
  assert.equal(odd.state, PLEDGE_STATE.attention);
  assert.equal(odd.message, "Unpledge requested");
  assert.equal(odd.pledgedOn, "");
  // Both lines pledged, but the application now holds a different quantity than TPI pledged.
  const changed = pledgeOf({ ...P, collateralLines: [{ securityClass: "400117", lineNo: "00000001", quantity: 1500 }, P.collateralLines[1]] }, record([line("400117", "02"), line("400118", "02")]));
  assert.equal(changed.state, PLEDGE_STATE.attention);
  assert.equal(changed.pledgedOn, "");
});

test("SAP's own PledgedOn (written by the sanction pipeline only after every line read Pledged) stands when TPI cannot be read or holds no record", () => {
  const withMarker = { ...P, pledgedOn: "2026-11-22" };
  assert.deepEqual([pledgeOf(withMarker, { error: "down" }).state, pledgeOf(withMarker, { error: "down" }).pledgedOn], [PLEDGE_STATE.pledged, "2026-11-22"]);
  assert.equal(pledgeOf(withMarker, { records: [] }).state, PLEDGE_STATE.pledged);
  // TPI still outranks it for the dates when it can be read and shows every line pledged.
  assert.equal(pledgeOf(withMarker, record([line("400117", "02", { updatedAt: "2026-11-23T08:00:00" }), line("400118", "02", { updatedAt: "2026-11-23T08:00:00" })])).pledgedOn, "2026-11-23");
  // An initiated pledge is not turned into a pledged one by the marker's absence or presence elsewhere.
  assert.equal(pledgeOf(P, record([line("400117", "01"), line("400118", "01")])).state, PLEDGE_STATE.initiated);
});

test("reading TPI: injected, cached by the reader; a failure is { error } and never throws; nothing is read under test unless injected", async () => {
  assert.deepEqual(await readTpiPledging({ readPledging: async () => ({ records: [] }) }), { records: [] });
  const failed = await readTpiPledging({ readPledging: async () => { throw new Error("TPI refused the pledging list (HTTP 502)."); } });
  assert.match(failed.error, /HTTP 502/);
  // Under node --test and with nothing injected, TPI is not called at all (a test must never reach it by accident).
  assert.match((await readTpiPledging()).error, /not read/);
});
