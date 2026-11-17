import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { forgetPledging, requestUnpledge, unpledgeState } from "../server/integrations/tpi-pledging.mjs";
import { processClosure, simulatedSaleNo } from "../server/integrations/closure-processor.mjs";
import { closureFromSap } from "../server/services/closure.mjs";
import { CLOSURE_STATUS, STEP_STATE } from "../src/utils/closure.js";

/*
 * The steps of a loan closure after the approval (human, 2026-11-17): TPI unpledge (asked once, then
 * polled until every line reads Unpledged), the simulated sale, the documents (emailed once, filed in DMS
 * once each) and CIBIL. Every outside call is a stand-in; the unpledge call goes to a local HTTP server.
 */
const P = {
  id: "9990/10000191",
  stage: 85,
  companyCode: "9990",
  sapSrNo: "10000191",
  sanctionNo: "0000100451",
  partner: "0700000709",
  partnerDesc: "Osprey Security Solutions",
  sanction: 2500000,
  currency: "INR",
  startDate: "2026-04-01",
  endDate: "2027-03-31",
  collateralLines: [
    { securityClass: "400117", isin: "INE040A01034", quantity: 1000, transaction: "71000055" },
    { securityClass: "400118", isin: "INE002A01018", quantity: 500, transaction: "71000056" },
  ],
};
const row = (over = {}) => ({
  Zbukrs: "9990",
  ZclosureNo: "0000000007",
  Zsrno: "10000191",
  ZsanctionNo: "0000100451",
  Zstatus: "02",
  ZinitBy: "maker",
  ZinitOn: "2026-11-17",
  ZapprBy: "checker",
  _Lines: [
    { ZlineNo: "00000001", Zsecurity: "400117", Zisin: "INE040A01034", Zquantity: 1000 },
    { ZlineNo: "00000002", Zsecurity: "400118", Zisin: "INE002A01018", Zquantity: 500 },
  ],
  ...over,
});
const tpiList = (statusDescs) => ({
  records: [{ sanctionNo: "10000191", lines: statusDescs.map((d) => ({ status: d === "Unpledged" ? "03" : "02", statusDesc: d })) }],
});

/* Stand-ins that record what they were asked. */
function makeDeps({ lists, mailResult = { sent: true, to: "c@x.in", mode: "live", toFromSap: true }, storeFail, sell } = {}) {
  const calls = { requests: [], saves: [], lines: [], mails: [], stored: [], sold: [] };
  const queue = [...lists];
  return {
    calls,
    readPledging: async () => (queue.length > 1 ? queue.shift() : queue[0]),
    requestUnpledge: async (n) => calls.requests.push(n),
    updateLine: async (c, no, f) => calls.lines.push([no, f]),
    sell: async ({ closure, line }) => {
      calls.sold.push(line.lineNo);
      return sell ? sell(line) : simulatedSaleNo(closure, line.lineNo);
    },
    mail: async (m) => (calls.mails.push(m.documents.map((d) => d.name)), mailResult),
    store: async ({ document }) => {
      if (storeFail === document.key) throw new Error("DMS is down");
      calls.stored.push(document.key);
      return document.key === "letter" ? "4900001" : "4900002";
    },
    save: async (c, f) => calls.saves.push(f),
    now: () => new Date("2026-11-18T10:00:00Z"),
  };
}

test("unpledgeState: found, every line Unpledged, and the lines still waiting", () => {
  assert.deepEqual(unpledgeState(tpiList(["Pledged", "Unpledged"]), "10000191"), { found: true, lines: 2, waiting: 1, unpledged: false });
  assert.equal(unpledgeState(tpiList(["Unpledged", "unpledged"]), "0010000191").unpledged, true, "case and zero padding do not matter");
  assert.deepEqual(unpledgeState(tpiList(["Pledged"]), "99"), { found: false, lines: 0, waiting: 0, unpledged: false });
  assert.equal(unpledgeState({ records: [{ sanctionNo: "5", lines: [] }] }, "5").unpledged, false, "no lines is not unpledged");
});

test("requestUnpledge POSTs { SanctionNo } to TPI's request-unpledge URL, and says TPI's refusal", async () => {
  const seen = [];
  let answer = { status: 200, body: { ok: true } };
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    seen.push([req.method, req.url, JSON.parse(raw)]);
    res.writeHead(answer.status, { "content-type": "application/json" });
    res.end(JSON.stringify(answer.body));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-unpledge-")), "verification.json");
  writeFileSync(file, JSON.stringify({ UNPLEDGE: `http://127.0.0.1:${server.address().port}/api/v1/pledging/request-unpledge` }));
  process.env.VERIFICATION_SERVICES_CONFIG = file;
  try {
    const ok = await requestUnpledge("10000191");
    assert.equal(ok.status, 200);
    assert.deepEqual(seen[0], ["POST", "/api/v1/pledging/request-unpledge", { SanctionNo: "10000191" }]);
    answer = { status: 422, body: { error: "Sanction not found" } };
    await assert.rejects(requestUnpledge("1"), /TPI refused the unpledge request \(HTTP 422\): Sanction not found/);
  } finally {
    delete process.env.VERIFICATION_SERVICES_CONFIG;
    forgetPledging();
    await new Promise((r) => server.close(r));
  }
});

test("pledge step: asks TPI once, then only waits, writing nothing while nothing changes", async () => {
  const deps = makeDeps({ lists: [tpiList(["Pledged", "Pledged"])] });
  const closure = closureFromSap(row());
  const first = await processClosure(closure, P, deps);
  assert.deepEqual([first.stoppedAt, first.status], ["pledge", STEP_STATE.running]);
  assert.deepEqual(deps.calls.requests, ["10000191"]);
  assert.equal(deps.calls.saves.length, 1);
  assert.equal(deps.calls.saves[0].ZpledgeStatus, "02");
  assert.match(deps.calls.saves[0].ZpledgeNote, /Unpledge requested from TPI.*2 of 2 lines still pledged/);

  // Next run: the row says Running, so no second request; the wording changes once, then not again.
  const running = closureFromSap(row({ ZpledgeStatus: "02", ZpledgeNote: deps.calls.saves[0].ZpledgeNote }));
  await processClosure(running, P, deps);
  assert.equal(deps.calls.requests.length, 1, "asked once");
  assert.match(deps.calls.saves[1].ZpledgeNote, /^Waiting for TPI: 2 of 2/);
  const waiting = closureFromSap(row({ ZpledgeStatus: "02", ZpledgeNote: deps.calls.saves[1].ZpledgeNote }));
  await processClosure(waiting, P, deps);
  assert.equal(deps.calls.saves.length, 2, "an unchanged poll writes nothing");
  assert.equal(deps.calls.mails.length, 0, "later steps wait for the unpledge");
});

test("pledge step: no TPI record fails in words; already Unpledged needs no request", async () => {
  const none = makeDeps({ lists: [{ records: [] }] });
  const r = await processClosure(closureFromSap(row()), P, none);
  assert.equal(r.status, STEP_STATE.failed);
  assert.match(none.calls.saves[0].ZpledgeNote, /no pledging record for Request Id 10000191/);
  assert.equal(none.calls.requests.length, 0);

  const done = makeDeps({ lists: [tpiList(["Unpledged", "Unpledged"])] });
  await processClosure(closureFromSap(row()), P, done);
  assert.equal(done.calls.requests.length, 0);
  assert.equal(done.calls.saves[0].ZpledgeStatus, "03");
  assert.match(done.calls.saves[0].ZpledgeAt, /^2026-11-18T10:00:00/);
});

test("once Unpledged: the simulated sale, the email, both DMS copies, CIBIL, then Completed", async () => {
  const deps = makeDeps({ lists: [tpiList(["Unpledged", "Unpledged"])] });
  const out = await processClosure(closureFromSap(row()), P, deps);
  assert.deepEqual(out, { completed: true });
  // Simulated sale: a number per line, no real deal.
  assert.deepEqual(deps.calls.lines.map(([no, f]) => [no, f.ZsaleTransaction]), [
    ["00000001", "SIM00007001"],
    ["00000002", "SIM00007002"],
  ]);
  assert.equal(simulatedSaleNo({ closureNo: "7" }, "00000002"), "SIM00007002");
  // The documents: one email with both PDFs, then each filed.
  assert.deepEqual(deps.calls.mails, [["Loan_Closure_Letter_100451.pdf", "No_Dues_Certificate_100451.pdf"]]);
  assert.deepEqual(deps.calls.stored, ["letter", "certificate"]);
  const fields = deps.calls.saves.flatMap((s) => Object.keys(s));
  for (const f of ["ZmailedOn", "ZdmsRef", "ZdmsCert", "ZcibilStatus", "ZsaleStatus", "ZletterStatus"]) assert.ok(fields.includes(f), `${f} saved`);
  assert.equal(deps.calls.saves.at(-1).Zstatus, "05");
  assert.match(deps.calls.saves.at(-1).ZclosedOn, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(deps.calls.saves.find((s) => s.ZsaleNote).ZsaleNote, /Sale deals posted at purchase price: SIM00007001, SIM00007002/);
  assert.deepEqual(deps.calls.sold, ["00000001", "00000002"]);
});

test("a failed email stores nothing; a retry after the email does not send it again; DMS retries only what is missing", async () => {
  const unpledged = [tpiList(["Unpledged", "Unpledged"])];
  const noMail = makeDeps({ lists: unpledged, mailResult: { sent: false, error: "mailbox down" } });
  const r = await processClosure(closureFromSap(row({ ZpledgeStatus: "03", ZsaleStatus: "03" })), P, noMail);
  assert.deepEqual([r.stoppedAt, r.status], ["documents", STEP_STATE.failed]);
  assert.match(noMail.calls.saves.at(-1).ZletterNote, /The customer was not emailed: mailbox down/);
  assert.equal(noMail.calls.stored.length, 0);

  // The email went, the certificate could not be filed.
  const flaky = makeDeps({ lists: unpledged, storeFail: "certificate" });
  const r2 = await processClosure(closureFromSap(row({ ZpledgeStatus: "03", ZsaleStatus: "03" })), P, flaky);
  assert.equal(r2.status, STEP_STATE.failed);
  assert.match(r2.note, /The No Dues Certificate was not filed in SAP DMS: DMS is down/);
  assert.equal(flaky.calls.mails.length, 1);
  assert.ok(flaky.calls.saves.some((s) => s.ZmailedOn) && flaky.calls.saves.some((s) => s.ZdmsRef === "4900001"));

  // Next run: the row has ZmailedOn and the letter's number, so only the certificate is filed.
  const retry = makeDeps({ lists: unpledged });
  const done = await processClosure(
    closureFromSap(row({ ZpledgeStatus: "03", ZsaleStatus: "03", ZletterStatus: "04", ZmailedOn: "2026-11-18T10:00:00Z", ZdmsRef: "4900001" })),
    P,
    retry,
  );
  assert.deepEqual(done, { completed: true });
  assert.equal(retry.calls.mails.length, 0, "the customer is not emailed twice");
  assert.deepEqual(retry.calls.stored, ["certificate"]);
});

test("sale step: a failed line is tried again alone, and one with no answer from SAP is never tried again on its own", async () => {
  const unpledged = [tpiList(["Unpledged", "Unpledged"])];
  const base = { ZpledgeStatus: "03" };
  // Line 2 is refused: line 1 keeps its deal, the step fails in words, nothing later runs.
  const refusing = makeDeps({
    lists: unpledged,
    sell: (line) => {
      if (line.lineNo === "00000002") throw Object.assign(new Error("Valuation class is not allowed"), { status: 502 });
      return "71009001";
    },
  });
  const r = await processClosure(closureFromSap(row(base)), P, refusing);
  assert.deepEqual([r.stoppedAt, r.status], ["collateral", STEP_STATE.failed]);
  assert.match(r.note, /Sale not posted for security 400118: Valuation class is not allowed/);
  assert.deepEqual(
    refusing.calls.lines.map(([no, f]) => [no, f.ZsaleTransaction || f.ZsaleStatus]),
    [["00000001", "71009001"], ["00000002", "04"]],
  );
  assert.equal(refusing.calls.mails.length, 0, "the documents wait for the sale");

  // Next run: line 1 has its deal (the row says so), line 2 failed: only line 2 is sold.
  const retry = makeDeps({ lists: unpledged, sell: () => "71009002" });
  const again = await processClosure(
    closureFromSap(
      row({
        ...base,
        ZsaleStatus: "04",
        _Lines: [
          { ZlineNo: "00000001", Zsecurity: "400117", Zquantity: 1000, ZsaleTransaction: "71009001", ZsaleStatus: "03" },
          { ZlineNo: "00000002", Zsecurity: "400118", Zquantity: 500, ZsaleStatus: "04", ZerrorMsg: "Valuation class is not allowed" },
        ],
      }),
    ),
    P,
    retry,
  );
  assert.deepEqual(retry.calls.sold, ["00000002"]);
  assert.deepEqual(again, { completed: true });

  // No answer from SAP: SAP may have made the deal, so the line is marked and NOT tried again by itself.
  const silent = makeDeps({
    lists: unpledged,
    sell: () => {
      throw Object.assign(new Error("SAP could not be reached. SAP may still have created it: check the deals."), { status: 503 });
    },
  });
  await processClosure(closureFromSap(row(base)), P, silent);
  assert.match(silent.calls.lines[0][1].ZerrorMsg, /^Outcome unknown: /);
  const later = makeDeps({ lists: unpledged, sell: () => "71009999" });
  const held = await processClosure(
    closureFromSap(row({ ...base, _Lines: [{ ZlineNo: "00000001", Zsecurity: "400117", Zquantity: 1000, ZsaleStatus: "04", ZerrorMsg: "Outcome unknown: SAP could not be reached." }] })),
    P,
    later,
  );
  assert.equal(later.calls.sold.length, 0, "left for operations to check");
  assert.match(held.note, /Outcome unknown/);
});
