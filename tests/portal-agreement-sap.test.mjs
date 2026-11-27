import test from "node:test";
import assert from "node:assert/strict";
import { AgreementError, signedFromSap } from "../server/integrations/portal-agreements.mjs";
import { SANC_STAGE } from "../src/utils/sanctionAgreement.js";

/*
 * The signed agreement from SAP (portal-agreements.mjs signedFromSap) against injected fakes: a row with no signed document, a
 * customer without that agreement, an agreement no longer open or re-issued are bad rows (logged and passed over); a signed one is
 * a duplicate; a good one is linked and recorded from the DMS document the portal put there (no bytes), and pledging starts; a
 * refusal of the document itself is a bad row, an SAP failure is thrown to be tried again. No SAP is called.
 */
const row = (extra = {}) => ({ agreement_id: "9990-10000265-1", customer_id: "CR00000076", signed_doc_number: "0000000000000010000005200", signed_sha256: "ab".repeat(32), issued_sha256: "cd".repeat(32), ...extra });
const ctxOf = (extra = {}) => ({
  p: { id: "9990/10000265", companyCode: "9990", sapSrNo: "10000265", sancStage: SANC_STAGE.offered, checkerApprovedOn: "2026-11-26" },
  state: { current: { version: 1 } },
  offer: { version: 1, sha256: "cd".repeat(32) },
  signedDoc: null,
  services: { documents: {} },
  ...extra,
});
const harness = (ctx, record = async () => ({})) => {
  const calls = { record: [], pledge: [] };
  return {
    calls,
    deps: {
      today: "2026-11-27",
      owner: async () => {
        if (ctx instanceof Error) throw ctx;
        return ctx;
      },
      record: async (...args) => (calls.record.push(args), record(...args)),
      pledge: async (p) => (calls.pledge.push(p), { initiated: true }),
    },
  };
};

test("a good row: the signed DMS document is recorded by number (no bytes), the offer's hash is the original, and pledging starts", async () => {
  const { calls, deps } = harness(ctxOf());
  assert.deepEqual(await signedFromSap(row(), deps), { status: "done" });
  const [p, input, services, opts] = calls.record[0];
  assert.equal(p.sapSrNo, "10000265");
  assert.deepEqual(input, { existing: { docNumber: "10000005200" }, by: "PORTAL", originalSha256: "cd".repeat(32), signedSha256: "ab".repeat(32) });
  assert.deepEqual([services, opts], [{ documents: {} }, { today: "2026-11-27" }]);
  assert.equal(calls.pledge[0].sancStage, SANC_STAGE.signed);
});

test("a row with no signed document is a bad row and the stage is not moved", async () => {
  const { calls, deps } = harness(ctxOf());
  const out = await signedFromSap(row({ signed_doc_number: "" }), deps);
  assert.equal(out.status, "error");
  assert.match(out.reason, /no signed_doc_number/);
  assert.equal(calls.record.length, 0);
});

test("an agreement the customer does not have, one already signed, one past its day and a re-issued one", async () => {
  assert.equal((await signedFromSap(row(), harness(new AgreementError(404, "agreement_not_found", "No such agreement.")).deps)).status, "error");
  assert.deepEqual(await signedFromSap(row(), harness(ctxOf({ signedDoc: { sha256: "ab".repeat(32) } })).deps), { status: "duplicate" });
  const late = harness(ctxOf({ p: { ...ctxOf().p, checkerApprovedOn: "2020-01-01" } }));
  assert.match((await signedFromSap(row(), late.deps)).reason, /no longer open/);
  const reissued = harness(ctxOf());
  const out = await signedFromSap(row({ issued_sha256: "ee".repeat(32) }), reissued.deps);
  assert.match(out.reason, /re-issued/);
  assert.equal(reissued.calls.record.length, 0);
});

test("a refusal of the document is a bad row; an SAP failure is thrown, and pledging did not start", async () => {
  const refusing = harness(ctxOf(), async () => { throw Object.assign(new Error("The signed agreement must be a PDF file."), { status: 422 }); });
  const out = await signedFromSap(row(), refusing.deps);
  assert.equal(out.status, "error");
  assert.match(out.reason, /must be a PDF/);
  assert.equal(refusing.calls.pledge.length, 0);
  const down = harness(ctxOf(), async () => { throw Object.assign(new Error("SAP could not be reached"), { status: 503 }); });
  await assert.rejects(signedFromSap(row(), down.deps), /could not be reached/);
  assert.equal(down.calls.pledge.length, 0);
});
