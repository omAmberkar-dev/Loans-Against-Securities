import test from "node:test";
import assert from "node:assert/strict";
import { closureCandidates, maturityOf, readyRows } from "../server/services/closure-ready.mjs";

/*
 * The facilities ready for Loan Closure (human, 2026-11-17), as the Loan Closure page lists them: active, no
 * closure under way, every loan matured before the Key Date, nothing outstanding; an excess flagged.
 */
const fac = (id, over = {}) => ({ id, stage: 80, sanctionNo: `0000${id}`, companyCode: "9990", partner: "0700000001", partnerDesc: "Acme", sanction: 100000, currency: "INR", endDate: "3500-01-01", ...over });
const loan = (proposalId, maturity, principal = 1000) => ({ proposalId, maturity, principal });
const clear = { dues: 0, principal: 0, excess: 0, futureFlows: false };

test("a facility's maturity is its latest loan's, else its sanction's end date", () => {
  const p = fac("A");
  assert.equal(maturityOf(p, [loan("A", "2026-03-31"), loan("A", "2026-09-30"), loan("B", "2030-01-01")]), "2026-09-30");
  assert.equal(maturityOf(fac("C", { endDate: "2026-06-30" }), []), "2026-06-30");
});

test("candidates are active, matured strictly before the Key Date, and have no closure under way", () => {
  const proposals = [fac("A"), fac("B"), fac("C"), fac("D", { stage: 85 }), fac("E"), fac("F")];
  const loans = [loan("A", "2026-10-31"), loan("B", "2026-11-17"), loan("C", "2026-12-31"), loan("D", "2026-01-01"), loan("E", "2026-01-01"), loan("F", "2026-02-01"), loan("F", "2027-01-01")];
  const closures = [{ proposalId: "E", status: "Pending Approval" }];
  const ids = closureCandidates({ proposals, loans, closures, keyDate: "2026-11-17" }).map(({ p }) => p.id);
  // B matures on the Key Date itself (not yet past); C after it; D is closing; E has a closure; F still has a later loan.
  assert.deepEqual(ids, ["A"]);
});

test("a facility whose earlier closure was rejected is a candidate again", () => {
  const proposals = [fac("A")];
  const loans = [loan("A", "2026-01-01")];
  const closures = [{ proposalId: "A", status: "Rejected" }];
  assert.equal(closureCandidates({ proposals, loans, closures, keyDate: "2026-11-17" }).length, 1);
});

test("a facility with no drawdowns is listed whatever its end date, before maturity too (human, 2026-11-19)", () => {
  const proposals = [fac("A", { endDate: "2026-06-30" }), fac("B")];
  const found = closureCandidates({ proposals, loans: [], closures: [], keyDate: "2026-01-01" });
  assert.deepEqual(found.map(({ p }) => p.id), ["A", "B"]);
  assert.ok(found.every((c) => c.reason === "No drawdowns"));
});

test("a facility whose every drawdown is closed (nothing left to repay) is listed before maturity", () => {
  const proposals = [fac("A"), fac("B"), fac("C")];
  const loans = [loan("A", "2030-01-01", 0), loan("A", "2031-01-01", 0), loan("B", "2030-01-01", 0), loan("B", "2031-01-01", 500), loan("C", "2030-01-01", 700)];
  const found = closureCandidates({ proposals, loans, closures: [], keyDate: "2026-11-17" });
  // B still owes on one loan and has not matured; C owes and has not matured.
  assert.deepEqual(found.map((c) => [c.p.id, c.reason]), [["A", "All drawdowns closed"]]);
});

test("a matured facility with principal left is still listed as past maturity", () => {
  const found = closureCandidates({ proposals: [fac("A")], loans: [loan("A", "2026-01-01", 900)], closures: [], keyDate: "2026-11-17" });
  assert.deepEqual(found.map((c) => c.reason), ["Past maturity"]);
});

test("only a candidate with nothing outstanding is listed; an excess is carried, not hidden", () => {
  const candidates = ["A", "B", "C", "D", "E"].map((id) => ({ p: fac(id), maturity: "2026-10-01" }));
  const checks = {
    A: clear,
    B: { ...clear, dues: 10.5 },
    C: { ...clear, principal: 1000 },
    D: { ...clear, futureFlows: true },
    E: { ...clear, excess: 250.25 },
  };
  const rows = readyRows(candidates, (p) => checks[p.id], "2026-11-17");
  assert.deepEqual(rows.map((r) => [r.id, r.excess]), [["A", 0], ["E", 250.25]]);
  assert.equal(rows[0].daysPastMaturity, 47);
  assert.equal(rows[0].customerName, "Acme");
});

test("a facility whose dues could not be checked is never listed as clear", () => {
  const rows = readyRows([{ p: fac("A"), maturity: "2026-10-01" }], () => undefined, "2026-11-17");
  assert.deepEqual(rows, []);
});

test("rows run oldest maturity first", () => {
  const candidates = [
    { p: fac("B"), maturity: "2026-10-05" },
    { p: fac("A"), maturity: "2026-10-05" },
    { p: fac("C"), maturity: "2026-01-01" },
  ];
  assert.deepEqual(readyRows(candidates, () => clear, "2026-11-17").map((r) => r.id), ["C", "A", "B"]);
});
