process.env.PORTAL_API_URL ||= "https://portal.test";
import test from "node:test";
import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/*
 * A customer's drawdown request from the portal (human, 2026-11-16): LAS's own drawdownRequest, run
 * as the portal pseudo-user through the maker's pipeline (one LasDrawdown row, Status 01), then
 * Customer → maker (forward / return with a remark / reject) → checker (Approve, refused until the
 * maker forwards). A returned request is corrected by the customer: a PATCH of the same row, never a
 * second POST. "SAP" is a stand-in gateway and the relays recorders in front of it; the workspace is
 * built from the stand-in's rows by LAS's own workspaceFromSap. Never real SAP nor a real relay.
 */
const KEY = "test-drawdown-key";
const PASSWORD = "portal-drawdown-test-pw";
const TECH_USER = "Basic " + Buffer.from(`tech:${PASSWORD}`).toString("base64");

/* The stand-in SAP: LasDrawdown rows (POST numbers them; GET / PATCH by key, with ETags). */
const sap = { rows: new Map(), next: 1, writes: [] };
const rowKey = (cc, sr) => `${cc}/${sr}`;
sap.server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://sap");
  const json = (status, body, headers = {}) => {
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(body === undefined ? "" : JSON.stringify(body));
  };
  if (req.headers["x-csrf-token"] === "Fetch") return json(200, {}, { "x-csrf-token": "tok" });
  let raw = "";
  for await (const c of req) raw += c;
  const p = decodeURIComponent(url.pathname);
  const body = raw ? JSON.parse(raw) : undefined;
  if (req.method !== "GET") sap.writes.push({ method: req.method, path: p, body });
  if (req.method === "POST" && p === "/lasDrawdown/LasDrawdown") {
    if (req.headers["x-csrf-token"] !== "tok") return json(403, { error: { message: { value: "CSRF token validation failed" } } });
    const row = { ...body, SrNo: String(sap.next++).padStart(8, "0"), TransactionNo: "", CreatedDate: "2026-11-16", CreatedTime: "10:00:00", "@odata.etag": "W/1" };
    sap.rows.set(rowKey(row.CompanyCode, row.SrNo), row);
    return json(201, row);
  }
  const one = /^\/lasDrawdown\/LasDrawdown\(CompanyCode='(\w+)',SrNo='(\w+)'\)$/.exec(p);
  if (one) {
    const r = sap.rows.get(rowKey(one[1], one[2]));
    if (!r) return json(404, { error: { message: { value: "Not found" } } });
    if (req.method === "GET") return json(200, r);
    if (req.method === "PATCH") {
      if (req.headers["if-match"] !== r["@odata.etag"]) return json(412, { error: { message: { value: "ETag" } } });
      Object.assign(r, body, { "@odata.etag": `W/${Number(r["@odata.etag"].slice(2)) + 1}` });
      return json(200, r);
    }
  }
  return json(400, { error: { message: { value: `stand-in SAP has no ${req.method} ${p}` } } });
});
await new Promise((r) => sap.server.listen(0, "127.0.0.1", r));
sap.base = `http://127.0.0.1:${sap.server.address().port}`;

async function recorder() {
  const r = { seen: [] };
  r.server = createServer((req, res) => {
    r.seen.push({ method: req.method, url: req.url, authorization: req.headers.authorization });
    const target = new URL(sap.base);
    const up = request({ host: target.hostname, port: target.port, method: req.method, path: req.url, headers: req.headers }, (u) => {
      res.writeHead(u.statusCode, u.headers);
      u.pipe(res);
    });
    up.on("error", () => res.writeHead(502).end());
    req.pipe(up);
  });
  await new Promise((done) => r.server.listen(0, "127.0.0.1", done));
  r.base = `http://127.0.0.1:${r.server.address().port}`;
  return r;
}
const direct = await recorder();
const jobRelay = await recorder();
const tabRelay = await recorder();

const dir = mkdtempSync(path.join(tmpdir(), "las-portal-dd-"));
const store = path.join(dir, "portal-drawdowns.json");
const ENV = ["SAP_TRANSPORT", "SAP_JOB_RELAY_URL", "SAP_RELAY_URL", "SAP_SERVICES_CONFIG", "PORTAL_JOURNEY_KEY", "PORTAL_DRAWDOWN_STORE"];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
process.env.SAP_SERVICES_CONFIG = path.join(dir, "sap-services.json");
process.env.SAP_PORTAL_DD_TEST_PASSWORD = PASSWORD;
process.env.PORTAL_JOURNEY_KEY = KEY;
process.env.PORTAL_DRAWDOWN_STORE = store;
const DEFAULTS = { StatusProperty: "Status", RemarksProperty: "Remark", RepaymentTypeProperty: "PrincipleRepaymentType", RepaymentFreqProperty: "PrincipleRepaymentFreq" };
const service = (name, extra = {}) => ({ kind: "odata", auth: "tech", client: "100", tlsVerify: false, timeoutMs: 2000, base: `${direct.base}/${name}`, ...extra });
writeFileSync(
  process.env.SAP_SERVICES_CONFIG,
  JSON.stringify({
    auth: { tech: { kind: "basic", systemId: "TEST", user: "tech", passwordEnv: "SAP_PORTAL_DD_TEST_PASSWORD" } },
    services: { bp: service("bp"), lasSanction: service("lasSanction"), lasDrawdown: service("lasDrawdown", { defaults: DEFAULTS }) },
  }),
);
const relayMode = () => {
  process.env.SAP_TRANSPORT = "relay";
  process.env.SAP_RELAY_URL = tabRelay.base;
  process.env.SAP_JOB_RELAY_URL = jobRelay.base;
};
const serverMode = () => {
  delete process.env.SAP_TRANSPORT;
  delete process.env.SAP_JOB_RELAY_URL;
};

/* The customers' T001 rows: 84 has an approved Regular credit line (1,000,000), an approved Term Loan
   and a pending application; 85 an approved line of their own. */
const line = { Security: "INFY01", Quantity: 1000, CollateralValue: 10000, LtvPct: 50, MaxLoanAmount: 5000000, PurTransaction: "5000001" };
const APPS = [
  { CompanyCode: "9990", SrNo: "00000011", Status: "02", CustomerCode: "0700000461", CustomerName: "Osprey", LoanType: "20A", RequestedAmount: 1000000, StartDate: "2026-01-01", EndDate: "2027-12-31", Currency: "INR", MaxLoanAmount: 5000000, SanctionNo: "100451", _Collateral: [line] },
  { CompanyCode: "9990", SrNo: "00000012", Status: "02", CustomerCode: "0700000461", CustomerName: "Osprey", LoanType: "20C", RequestedAmount: 500000, StartDate: "2026-01-01", EndDate: "2027-12-31", Currency: "INR", MaxLoanAmount: 5000000, SanctionNo: "100452", _Collateral: [line] },
  { CompanyCode: "9990", SrNo: "00000013", Status: "01", CustomerCode: "0700000461", CustomerName: "Osprey", LoanType: "20A", RequestedAmount: 300000, StartDate: "2026-01-01", EndDate: "2027-12-31", Currency: "INR", MaxLoanAmount: 5000000, SanctionNo: "", _Collateral: [line] },
  { CompanyCode: "9990", SrNo: "00000021", Status: "02", CustomerCode: "0700000999", CustomerName: "Other", LoanType: "20A", RequestedAmount: 800000, StartDate: "2026-01-01", EndDate: "2027-12-31", Currency: "INR", MaxLoanAmount: 5000000, SanctionNo: "100460", _Collateral: [line] },
];
/* A drawdown the maker raised in LAS on 84's line (no portal record), and one on 85's. */
const lasRow = (srNo, sanctionNo, partner, amount) => ({
  CompanyCode: "9990", SrNo: srNo, TransactionNo: "", ProductType: "23E", BusinessPartner: partner, SanctionNo: sanctionNo,
  StartDate: "2026-02-01", EndDate: "2026-12-31", DrawdownAmount: amount, Currency: "INR", InterestCategory: "1", InterestRate: 9,
  InterestCalculationMethod: "3", InterestFrequency: "01", MonthEnd: "02", Status: "01", PrincipleRepaymentType: "02", PrincipleRepaymentFreq: "",
  CreatedDate: "2026-11-01", CreatedTime: "09:00:00", "@odata.etag": "W/1",
});

const { workspaceFromSap } = await import("../server/workspace/sap-workspace.mjs");
const portal = await import("../server/integrations/portal-drawdowns.mjs");
const { portalDrawdownRefusal } = await import("../server/integrations/portal-drawdown-guard.mjs");
const { decideDrawdownRow } = await import("../server/integrations/sap/drawdown.mjs");
const { sapService } = await import("../server/integrations/sap/customer.mjs");
portal.deps.loadWorkspace = async () =>
  workspaceFromSap({ applications: APPS, drawdowns: [...sap.rows.values()].map((r) => ({ ...r })), repaymentTypeProperty: "PrincipleRepaymentType", repaymentFreqProperty: "PrincipleRepaymentFreq" });
portal.deps.findPartner = async (portalId) => ({ 84: "0700000461", 85: "0700000999" })[portalId] || null;

const { handleRequest } = await import("../server/app.mjs");
const las = createServer(handleRequest);
await new Promise((r) => las.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${las.address().port}/api/customer-portal/drawdowns`;
const headers = { "X-Portal-Key": KEY, "Content-Type": "application/json" };
const call = async (method, url, body) => {
  const r = await fetch(url, { method, headers, ...(body && { body: JSON.stringify(body) }) });
  return { status: r.status, body: await r.json() };
};
const post = (body) => call("POST", base, body);
const put = (id, body) => call("PUT", `${base}/${id}`, body);
const list = (portalId) => call("GET", `${base}?portalId=${portalId}`);
const options = (portalId) => call("GET", `${base}/options?portalId=${portalId}`);
const records = () => (existsSync(store) ? JSON.parse(readFileSync(store, "utf8")).drawdowns : {});
const maker = { username: "maker1", role: "maker" };
const checker = { username: "checker1", role: "checker" };

const REQUEST = {
  portalId: "84",
  sanctionId: "9990-00000011",
  drawdownProduct: "CREDIT_LINE_REGULAR",
  startDate: "2026-03-01",
  endDate: "2026-12-31",
  amount: 200000,
  interestCategory: "1",
  rate: 9.5,
  frequency: "01",
  interestCalc: "3",
  monthEnd: "02",
  repaymentType: "02",
};

const reset = () => {
  [direct, jobRelay, tabRelay].forEach((r) => (r.seen.length = 0));
  sap.writes.length = 0;
};
const begin = () => {
  rmSync(store, { force: true });
  sap.rows.clear();
  sap.next = 1;
  sap.rows.set(rowKey("9990", "00000900"), lasRow("00000900", "100451", "0700000461", 100000));
  sap.rows.set(rowKey("9990", "00000901"), lasRow("00000901", "100460", "0700000999", 50000));
  reset();
};

test.after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  las.close();
  for (const r of [direct, jobRelay, tabRelay, sap]) r.server.close();
  rmSync(dir, { recursive: true, force: true });
});

test("options: the customer's sanctions with drawn and available amounts, LAS's choices, defaults and fields", async () => {
  serverMode();
  begin();
  const { status, body } = await options("84");
  assert.equal(status, 200);
  assert.deepEqual(body.sanctions.map((x) => x.id), ["9990-00000011", "9990-00000012"], "only their approved sanctions");
  const lineSanction = body.sanctions[0];
  assert.deepEqual(
    { ...lineSanction },
    {
      id: "9990-00000011", sanctionNo: "100451", productType: { key: "CREDIT_LINE_REGULAR", label: "Credit Line – Regular" }, currency: "INR",
      sanctionedAmount: 1000000, drawnAmount: 100000, availableAmount: 900000, startDate: "2026-01-01", endDate: "2027-12-31", drawable: true, blockReason: "",
    },
  );
  assert.deepEqual(body.choices.frequencies, [{ key: "01", label: "Monthly" }]);
  assert.ok(!body.choices.repaymentTypes.some((o) => o.key === "04"), "no User Defined");
  assert.deepEqual(body.defaults, { interestCategory: "1", frequency: "01", interestCalc: "3", monthEnd: "02", repaymentType: "", repaymentFreq: "" });
  assert.deepEqual(body.fields.map((f) => f.key), ["drawdownProduct", "startDate", "endDate", "amount", "interestCategory", "rate", "frequency", "interestCalc", "monthEnd", "repaymentType", "repaymentFreq"]);
});

test("POST runs LAS's own drawdown checks: each refusal is LAS's message, a 400, and nothing reaches SAP", async () => {
  serverMode();
  begin();
  const refused = async (extra, pattern) => {
    const r = await post({ ...REQUEST, ...extra });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.match(r.body.error, pattern);
  };
  await refused({ sanctionId: "9990-00000013" }, /^Only an approved sanction can be drawn\.$/);
  await refused({ amount: 950000 }, /^Amount exceeds available drawing power, including pending requests\.$/);
  await refused({ startDate: "2025-12-01" }, /^The drawdown cannot start before its sanction/);
  await refused({ endDate: "2028-06-30" }, /^The drawdown cannot end after its sanction/);
  await refused({ repaymentType: "03" }, /^A Credit Line – Regular drawdown takes Bullet repayment only\.$/);
  // The line already has a Regular drawdown: another product is refused by LAS's product rules.
  await refused({ drawdownProduct: "TERM_LOAN" }, /^A Term Loan permits one drawdown, and this sanction already has one\.$/);
  await refused({ drawdownProduct: "CREDIT_LINE_TRANCHE" }, /^This sanction's drawdowns are Credit Line – Regular: a further drawdown must be Credit Line – Regular too\.$/);
  await refused({ frequency: "02" }, /Monthly/);
  await refused({ sanctionId: "9990-00000021" }, /^Select one of your approved sanctions\.$/);
  assert.equal(sap.writes.length, 0);
  const none = await post({ ...REQUEST, portalId: "99" });
  assert.equal(none.status, 422);
});

test("relay mode: POST makes exactly one Status 01 LasDrawdown row through the job relay; the maker sees it as a portal request", async () => {
  relayMode();
  begin();
  const r = await post(REQUEST);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const posts = sap.writes.filter((w) => w.method === "POST");
  assert.equal(posts.length, 1);
  assert.equal(posts[0].path, "/lasDrawdown/LasDrawdown");
  assert.deepEqual(
    { ...posts[0].body },
    {
      CompanyCode: "9990", ProductType: "23E", BusinessPartner: "0700000461", SanctionNo: "100451", StartDate: "2026-03-01", EndDate: "2026-12-31",
      DrawdownAmount: 200000, Currency: "INR", InterestCategory: "1", InterestRate: 9.5, InterestCalculationMethod: "3", InterestFrequency: "01",
      MonthEnd: "02", PrincipleRepaymentType: "02", PrincipleRepaymentFreq: "", Status: "01",
    },
  );
  assert.ok(jobRelay.seen.length >= 1 && jobRelay.seen.every((s) => s.authorization === TECH_USER), "through the job relay as the technical user");
  assert.equal(direct.seen.length + tabRelay.seen.length, 0);
  const d = r.body.drawdown;
  assert.deepEqual(
    { id: d.id, status: d.status, statusText: d.statusText, stage: d.stage, round: d.round, source: d.source, transactionNo: d.transactionNo, amount: d.amount, sanctionNo: d.sanctionNo },
    { id: "9990-00000001", status: "01", statusText: "Pending", stage: "maker", round: 1, source: "portal", transactionNo: "", amount: 200000, sanctionNo: "100451" },
  );
  assert.equal(d.terms.repaymentType, "02");
  // The maker's list: the workflow record, by the workspace's id (GET /api/portal/drawdown-origins).
  const origin = (await portal.portalDrawdownOrigins())["9990/00000001"];
  assert.deepEqual([origin.stage, origin.portalId, origin.round], ["maker", "84", 1]);
  // One open portal request per sanction.
  const again = await post(REQUEST);
  assert.equal(again.status, 409);
  assert.equal(sap.writes.filter((w) => w.method === "POST").length, 1);
});

test("the full workflow: checker held at maker, forward → approve; return needs a remark; resubmit PATCHes the same row; reject", async () => {
  serverMode();
  begin();
  const first = (await post(REQUEST)).body.drawdown;
  // The checker cannot decide it while it is with the maker; a drawdown raised in LAS is never held.
  assert.match(await portalDrawdownRefusal("requestDecide", { id: "9990/00000001", decision: "Approve" }), /still with the maker/);
  assert.equal(await portalDrawdownRefusal("requestDecide", { id: "9990/00000900", decision: "Approve" }), "");
  const fwd = await portal.makerPortalDrawdownAction(maker, { id: first.id, action: "forward" });
  assert.match(fwd.message, /forwarded to the checker/);
  assert.equal(await portalDrawdownRefusal("requestDecide", { id: "9990/00000001", decision: "Approve" }), "");
  // The checker's Approve as before: its LasDrawdown row gets Status 02 and the TRM deal (decideDrawdownRow).
  const s = await portal.deps.loadWorkspace();
  await decideDrawdownRow(s, checker, { id: "9990/00000001", decision: "Approve" }, sapService("lasDrawdown"), "0000777001");
  let mine = (await list("84")).body.drawdowns;
  const approved = mine.find((x) => x.id === first.id);
  assert.deepEqual([approved.status, approved.statusText, approved.stage, approved.transactionNo, approved.documentId], ["02", "Approved", "approved", "0000777001", "9990-00000001"]);

  // A second request on the line: returned to the customer.
  reset();
  const second = (await post({ ...REQUEST, amount: 150000 })).body.drawdown;
  assert.equal(second.id, "9990-00000002");
  await assert.rejects(portal.makerPortalDrawdownAction(maker, { id: second.id, action: "return", remark: "  " }), /a request is returned only with a remark/);
  await assert.rejects(portal.makerPortalDrawdownAction(checker, { id: second.id, action: "forward" }), /Only a maker/);
  await portal.makerPortalDrawdownAction(maker, { id: second.id, action: "return", remark: "Please use the start date of your agreement." });
  assert.deepEqual([sap.rows.get("9990/00000002").Status, sap.rows.get("9990/00000002").Remark], ["04", "Please use the start date of your agreement."]);
  mine = (await list("84")).body.drawdowns;
  const returned = mine.find((x) => x.id === second.id);
  assert.deepEqual([returned.status, returned.statusText, returned.stage, returned.returnRemark], ["04", "Returned for Correction", "returned", "Please use the start date of your agreement."]);
  assert.match(await portalDrawdownRefusal("requestDecide", { id: "9990/00000002", decision: "Approve" }), /returned to the customer/);
  // The returned 150,000 is not counted against what the customer may still request: 1,000,000 - 100,000 (LAS) - 200,000 (approved).
  const line = (await options("84")).body.sanctions.find((x) => x.id === "9990-00000011");
  assert.deepEqual([line.drawnAmount, line.availableAmount, line.drawable], [450000, 700000, false]);
  assert.match(await portalDrawdownRefusal("drawdownResubmit", { id: "9990/00000002" }), /the customer corrects and resubmits it/);
  // Another customer cannot touch it; a request not returned cannot be resubmitted.
  assert.equal((await put(second.id, { ...REQUEST, portalId: "85" })).status, 409);
  assert.equal((await put(first.id, REQUEST)).status, 409);

  // A correction is still LAS's rules: refused like a new request, nothing sent to SAP.
  reset();
  const wrong = await put(second.id, { ...REQUEST, repaymentType: "03" });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.error, /takes Bullet repayment only/);
  assert.equal(sap.writes.length, 0);
  // The customer's correction: the same row PATCHed (no second POST), Status 01, remark cleared, round 2, back with the maker.
  reset();
  const fixed = await put(second.id, { ...REQUEST, amount: 120000, startDate: "2026-04-01" });
  assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
  assert.equal(sap.writes.filter((w) => w.method === "POST").length, 0, "no second POST");
  const patch = sap.writes.filter((w) => w.method === "PATCH");
  assert.equal(patch.length, 1);
  assert.equal(patch[0].path, "/lasDrawdown/LasDrawdown(CompanyCode='9990',SrNo='00000002')");
  assert.deepEqual([patch[0].body.Status, patch[0].body.Remark, patch[0].body.DrawdownAmount, patch[0].body.StartDate], ["01", "", 120000, "2026-04-01"]);
  assert.deepEqual([fixed.body.drawdown.id, fixed.body.drawdown.round, fixed.body.drawdown.stage, fixed.body.drawdown.status], [second.id, 2, "maker", "01"]);
  assert.equal(records()[second.id].round, 2);
  assert.deepEqual(records()[second.id].history.map((h) => h.action), ["submit", "return", "resubmit"]);
  // The maker rejects it: Status 03, the reason for the customer.
  await assert.rejects(portal.makerPortalDrawdownAction(maker, { id: second.id, action: "reject", remark: "" }), /rejection reason/);
  await portal.makerPortalDrawdownAction(maker, { id: second.id, action: "reject", remark: "Collateral under review." });
  mine = (await list("84")).body.drawdowns;
  const rejected = mine.find((x) => x.id === second.id);
  assert.deepEqual([rejected.status, rejected.statusText, rejected.stage, rejected.decisionRemark], ["03", "Rejected", "rejected", "Collateral under review."]);
  // Every drawdown on their sanctions, LAS-raised ones too, newest first; never another customer's.
  assert.deepEqual(mine.map((x) => [x.id, x.source]), [["9990-00000002", "portal"], ["9990-00000001", "portal"], ["9990-00000900", "las"]]);
  const las = mine.find((x) => x.source === "las");
  assert.deepEqual([las.status, las.stage, las.round, las.returnRemark, las.decisionRemark], ["01", "checker", 1, "", ""]);
  const theirs = (await list("85")).body.drawdowns;
  assert.deepEqual(theirs.map((x) => x.id), ["9990-00000901"]);
});

test("relay mode: the customer's resubmit PATCHes through the job relay; the portal scope refuses any other write", async () => {
  begin();
  serverMode();
  const d = (await post(REQUEST)).body.drawdown;
  await portal.makerPortalDrawdownAction(maker, { id: d.id, action: "return", remark: "Fix the amount." });
  relayMode();
  reset();
  const fixed = await put(d.id, { ...REQUEST, amount: 100000 });
  assert.equal(fixed.status, 200, JSON.stringify(fixed.body));
  assert.ok(jobRelay.seen.some((x) => x.method === "PATCH") && jobRelay.seen.every((x) => x.authorization === TECH_USER));
  assert.equal(direct.seen.length + tabRelay.seen.length, 0);
  const client = await import("../server/integrations/sap/client.mjs");
  await assert.rejects(
    client.runPortalLoanWrite(() => client.sapRequest(sapService("lasDrawdown"), "DELETE", "LasDrawdown(CompanyCode='9990',SrNo='00000001')")),
    /may write only/,
  );
  serverMode();
});

test("the routes: portal key required; the maker's action and the origins need a session", async () => {
  serverMode();
  const noKey = await fetch(`${base}?portalId=84`);
  assert.equal(noKey.status, 401);
  const origins = await fetch(`http://127.0.0.1:${las.address().port}/api/portal/drawdown-origins`);
  assert.equal(origins.status, 401);
  const src = readFileSync("server/controllers/command.controller.mjs", "utf8");
  assert.match(src, /portalDrawdownRefusal\(b\.action, payload\)/, "runCommand asks the guard");
  assert.match(readFileSync("vite.config.mjs", "utf8"), /portal-drawdown-guard\.mjs": "src\/local-api\/browser\/portal-drawdown-guard\.js"/);
});
