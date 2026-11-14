import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { clearFsdbCache, fsdbRate, fsdbRateOf, fsdbRates, fsdbTickers, istDay } from "../server/integrations/fsdb-rates.mjs";
import { getFsdbRate, getFsdbRates } from "../server/controllers/fsdb.controller.mjs";

/*
 * FSDB market prices, a sanction's per-unit collateral value (human, 2026-11-03): the latest
 * valid tick by ISIN, the walk back over days without one, the 404 / 502 / 504 errors, the
 * per-day cache and the key kept out of every answer. FSDB is a stubbed fetch: nothing live
 * is called.
 */
const KEY = "TEST-fsdb-key-0123456789==";
const dir = mkdtempSync(join(tmpdir(), "las-fsdb-"));
const config = (fsdb) => {
  const file = join(dir, `market-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, JSON.stringify({ FSDB: { url: "https://fsdb.test/api/rates", codeEnv: "FSDB_TEST_CODE", ...fsdb } }));
  process.env.MARKET_DATA_SERVICES_CONFIG = file;
};
process.env.FSDB_TEST_CODE = KEY;
config({ timeoutMs: 2000 });

// Tuesday 03-11-2026, 12:05 IST, as an instant.
const NOON = Date.parse("2026-11-03T06:35:00Z");
const tick = (timeIst, price) => {
  const [d, t] = timeIst.split(" ");
  return { time: new Date(Date.parse(`${d}T${t}+05:30`)).toISOString().replace(".000", ""), timeIst, price, prevClose: 700, change: 0, changePct: 0 };
};
const sec = (symbol, isin, rates) => ({ symbol, isin, name: `${symbol} LTD`, type: "EQUITY", exchange: "NSE", count: rates.length, rates });
/* FSDB's answer per day: day → data list (default: every security, no ticks). */
function stub(days, { status = 200, body } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const u = new URL(url);
    calls.push({ url: u, init });
    const day = u.searchParams.get("from");
    const data = body !== undefined ? body : { interval: "intraday", from: day, to: day, timezone: "Asia/Kolkata", data: days[day] ?? TRACKED.map((s) => sec(s[0], s[1], [])) };
    return { status, ok: status < 300, json: async () => (typeof data === "function" ? data() : data) };
  };
  return { fetch, calls };
}
const TRACKED = [
  ["HDFCBANK", "INE040A01034"],
  ["RELIANCE", "INE002A01018"],
  ["ICICIBANK", "INE090A01021"],
  ["SBIN", "INE062A01020"],
  ["BHARTIARTL", "INE397D01024"],
];
const today = (rates = {}) => ({
  "2026-11-03": TRACKED.map(([s, i]) => sec(s, i, rates[s] ?? [tick("2026-11-03 09:15:00", 100), tick("2026-11-03 12:00:00", 101.25)])),
});
const rejects = (p, status, re) =>
  assert.rejects(p, (e) => {
    assert.equal(e.status, status, e.message);
    if (re) assert.match(e.message, re);
    assert.ok(!e.message.includes(KEY), "the key is never in a message");
    return true;
  });

test("the IST day of an instant", () => {
  assert.equal(istDay(Date.parse("2026-11-02T18:29:00Z")), "2026-11-02");
  assert.equal(istDay(Date.parse("2026-11-02T18:31:00Z")), "2026-11-03");
});

test("a tracked security: the latest valid tick of today, matched by ISIN trimmed and in any case", async () => {
  clearFsdbCache();
  const days = today({
    HDFCBANK: [
      tick("2026-11-03 09:15:00", 712.85),
      tick("2026-11-03 11:55:00", 720.5),
      // Later ticks without a usable price are passed over.
      tick("2026-11-03 12:00:00", 0),
      tick("2026-11-03 12:05:00", null),
      { time: "not a time", timeIst: "", price: 999 },
    ],
  });
  const { fetch, calls } = stub(days);
  const r = await fsdbRate("  ine040a01034 ", { fetch, now: () => NOON });
  assert.deepEqual(r, {
    isin: "INE040A01034",
    symbol: "HDFCBANK",
    name: "HDFCBANK LTD",
    price: 720.5,
    time: "2026-11-03T06:25:00Z",
    timeIst: "2026-11-03 11:55:00",
    valuationDate: "2026-11-03",
    source: "FSDB",
  });
  // One symbol=all request for today's IST day, the key only in the request.
  assert.equal(calls.length, 1);
  const q = calls[0].url.searchParams;
  assert.deepEqual([q.get("symbol"), q.get("interval"), q.get("from"), q.get("to"), q.get("code")], ["all", "intraday", "2026-11-03", "2026-11-03", KEY]);
  assert.ok(calls[0].init.signal, "the request can be timed out");
  assert.ok(!JSON.stringify(r).includes(KEY));
});

test("several securities come from one request, in the order asked; one FSDB lacks is listed apart", async () => {
  clearFsdbCache();
  const { fetch, calls } = stub(today({ SBIN: [tick("2026-11-03 12:00:00", 994.7)] }));
  const r = await fsdbRates(["INE062A01020", "INE002A01018", "INE999Z01011", "ine062a01020"], { fetch, now: () => NOON });
  assert.equal(calls.length, 1);
  assert.deepEqual(r.rates.map((x) => [x.symbol, x.price]), [["SBIN", 994.7], ["RELIANCE", 101.25]]);
  assert.deepEqual(r.unavailable, [{ isin: "INE999Z01011", error: "Valuation unavailable for INE999Z01011: FSDB does not track this ISIN." }]);
  // The rateOf(line) services/tpi-collateral.mjs takes: each line's price by its ISIN.
  const rateOf = await fsdbRateOf([{ isin: "INE062A01020" }, { isin: "INE999Z01011" }, { isin: "" }], { fetch, now: () => NOON });
  assert.equal(rateOf({ isin: " ine062a01020" }), 994.7);
  assert.equal(rateOf({ isin: "INE999Z01011" }), null);
  assert.equal(calls.length, 1, "the cached answer");
});

test("an ISIN FSDB does not track is a 404, valuation unavailable", async () => {
  clearFsdbCache();
  const { fetch, calls } = stub(today());
  await rejects(fsdbRate("INE000A00000", { fetch, now: () => NOON }), 404, /^Valuation unavailable for INE000A00000: FSDB does not track this ISIN\.$/);
  assert.equal(calls.length, 1, "no walk back for a security FSDB does not track");
  await rejects(fsdbRate("  ", { fetch, now: () => NOON }), 400, /ISIN/);
});

test("no ticks today (before the open, the weekend): the last trading day's latest tick", async () => {
  clearFsdbCache();
  // Monday 02-11-2026 08:30 IST: nothing yet today, nothing on Sunday or Saturday.
  const monday = Date.parse("2026-11-02T03:00:00Z");
  const { fetch, calls } = stub({
    "2026-10-30": TRACKED.map(([s, i]) => sec(s, i, [tick("2026-10-30 15:25:00", 690), tick("2026-10-30 15:29:00", 692.8)])),
  });
  const r = await fsdbRate("INE040A01034", { fetch, now: () => monday });
  assert.equal(r.price, 692.8);
  assert.equal(r.valuationDate, "2026-10-30");
  assert.equal(r.timeIst, "2026-10-30 15:29:00");
  assert.deepEqual(calls.map((c) => c.url.searchParams.get("from")), ["2026-11-02", "2026-11-01", "2026-10-31", "2026-10-30"]);
});

test("no valid price in the window (missing, zero, negative or not a number): 404, never 0", async () => {
  clearFsdbCache();
  const bad = [tick("2026-11-03 09:15:00", 0), tick("2026-11-03 09:20:00", -5), tick("2026-11-03 09:25:00", "abc"), tick("2026-11-03 09:30:00", undefined), tick("2026-11-03 09:35:00", true)];
  const { fetch, calls } = stub(today({ RELIANCE: bad }));
  await rejects(fsdbRate("INE002A01018", { fetch, now: () => NOON }), 404, /^Valuation unavailable for INE002A01018: FSDB has no valid price from 27-10-2026 to 03-11-2026\.$/);
  // Today and seven days before it, then it stops.
  assert.equal(calls.length, 8);
  assert.equal(calls.at(-1).url.searchParams.get("from"), "2026-10-27");
});

test("FSDB not answering in time is a 504; unreachable, refusing or the wrong shape a 502", async () => {
  clearFsdbCache();
  config({ timeoutMs: 40 });
  try {
    const hang = (url, { signal }) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    await rejects(fsdbRate("INE040A01034", { fetch: hang, now: () => NOON }), 504, /did not answer within/);
    // A body that never finishes arriving is the same timeout.
    const slowBody = async (url, { signal }) => ({ status: 200, json: () => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))) });
    await rejects(fsdbRate("INE040A01034", { fetch: slowBody, now: () => NOON }), 504);
  } finally {
    config({ timeoutMs: 2000 });
  }
  const down = async () => {
    throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
  };
  await rejects(fsdbRate("INE040A01034", { fetch: down, now: () => NOON }), 502, /could not be reached \(ENOTFOUND\)/);
  // FSDB's own reason, with the key taken out should it echo it.
  await rejects(fsdbRate("INE040A01034", { ...stub({}, { status: 401, body: { error: `Bad code ${KEY}` } }), now: () => NOON }), 502, /HTTP 401\): Bad code \*\*\*$/);
  const notJson = { fetch: async () => ({ status: 200, json: async () => JSON.parse("<html>") }) };
  await rejects(fsdbRate("INE040A01034", { ...notJson, now: () => NOON }), 502, /other than JSON/);
  for (const body of [{ rates: [] }, { data: "none" }, null, { data: [{ symbol: "X" }] }, { data: [{ isin: "INE040A01034", rates: {} }] }])
    await rejects(fsdbRate("INE040A01034", { ...stub({}, { body }), now: () => NOON }), 502, /unexpected shape/);
});

test("not set up: no key in the environment is a 503, and FSDB is not called", async () => {
  clearFsdbCache();
  const { fetch, calls } = stub(today());
  delete process.env.FSDB_TEST_CODE;
  try {
    await rejects(fsdbRate("INE040A01034", { fetch, now: () => NOON }), 503, /FSDB_TEST_CODE is empty/);
  } finally {
    process.env.FSDB_TEST_CODE = KEY;
  }
  assert.equal(calls.length, 0);
});

test("one request per IST day while it is fresh: today's for a minute, a refresh after 10 s, a failure not kept", async () => {
  clearFsdbCache();
  let at = NOON;
  const now = () => at;
  const { fetch, calls } = stub(today());
  // Two at once share the request.
  await Promise.all([fsdbRate("INE040A01034", { fetch, now }), fsdbRate("INE090A01021", { fetch, now })]);
  await fsdbRates(["INE397D01024", "INE062A01020"], { fetch, now });
  assert.equal(calls.length, 1, "a second call does not fetch");
  at += 5000;
  await fsdbRate("INE040A01034", { fetch, now, refresh: true });
  assert.equal(calls.length, 1, "a refresh within 10 s is answered from the cache");
  at += 6000;
  await fsdbRate("INE040A01034", { fetch, now, refresh: true });
  assert.equal(calls.length, 2, "a refresh after 10 s fetches again");
  at += 61000;
  await fsdbRate("INE040A01034", { fetch, now });
  assert.equal(calls.length, 3, "after a minute today's is fetched again");
  // An earlier, final day is kept for half an hour.
  clearFsdbCache();
  const monday = Date.parse("2026-11-02T03:00:00Z");
  at = monday;
  const past = stub({ "2026-10-30": TRACKED.map(([s, i]) => sec(s, i, [tick("2026-10-30 15:29:00", 692.8)])) });
  await fsdbRate("INE040A01034", { fetch: past.fetch, now });
  assert.equal(past.calls.length, 4);
  at += 120000;
  await fsdbRate("INE040A01034", { fetch: past.fetch, now });
  // Today's (2 min old) again; the weekend and Friday from the cache.
  assert.deepEqual(past.calls.slice(4).map((c) => c.url.searchParams.get("from")), ["2026-11-02"]);
  // A failed request is not kept: the next call asks again.
  clearFsdbCache();
  let fail = true;
  const flaky = async (url, init) => {
    if (fail) throw new TypeError("fetch failed");
    return stub(today()).fetch(url, init);
  };
  await rejects(fsdbRate("INE040A01034", { fetch: flaky, now }), 502);
  fail = false;
  at = NOON;
  assert.equal((await fsdbRate("INE040A01034", { fetch: flaky, now })).price, 101.25);
});

/* The routes, as the server answers them: the price, or the error with its status; never the key. */
async function call(handler, query, fetchStub) {
  const real = globalThis.fetch;
  globalThis.fetch = fetchStub;
  const res = {
    writeHead(status) {
      this.status = status;
    },
    end(body) {
      this.body = body;
    },
  };
  try {
    await handler({ res, url: new URL(`http://127.0.0.1/api/fsdb/x?${query}`) });
    return { status: res.status, text: res.body, json: JSON.parse(res.body) };
  } catch (e) {
    return { status: e.status, text: JSON.stringify({ error: e.message }), json: { error: e.message } };
  } finally {
    globalThis.fetch = real;
  }
}

test("GET /api/fsdb/rate and /api/fsdb/rates: signed-in reads whose answers never carry the key", async () => {
  // Registered as signed-in GET routes (read from the table, which other work may be changing).
  const table = readFileSync(new URL("../server/routes/index.mjs", import.meta.url), "utf8");
  for (const [path, name] of [["/api/fsdb/rate", "getFsdbRate"], ["/api/fsdb/rates", "getFsdbRates"]])
    assert.ok(table.includes(`{ method: "GET", path: "${path}", handler: ${name} },`), path);
  assert.equal(getFsdbRate.name, "getFsdbRate");
  clearFsdbCache();
  // The stub's answer itself names the key (as an echo might): it must not come through.
  const { fetch } = stub({ "2026-11-03": [sec("HDFCBANK", "INE040A01034", [tick("2026-11-03 12:00:00", 721.55)])] });
  const realNow = Date.now;
  Date.now = () => NOON;
  try {
    const one = await call(getFsdbRate, "isin=INE040A01034", fetch);
    assert.equal(one.status, 200);
    assert.deepEqual(Object.keys(one.json).sort(), ["isin", "name", "price", "source", "symbol", "time", "timeIst", "valuationDate"]);
    assert.equal(one.json.price, 721.55);
    const many = await call(getFsdbRates, "isin=INE040A01034,INE002A01018&isin=INE040A01034", fetch);
    assert.equal(many.status, 200);
    assert.deepEqual(many.json.rates.map((r) => r.isin), ["INE040A01034"]);
    assert.deepEqual(many.json.unavailable.map((r) => r.isin), ["INE002A01018"]);
    const missing = await call(getFsdbRate, "isin=INE002A01018", fetch);
    assert.equal(missing.status, 404);
    assert.match(missing.json.error, /^Valuation unavailable for INE002A01018/);
    assert.equal((await call(getFsdbRate, "", fetch)).status, 400);
    assert.equal((await call(getFsdbRate, "isin=A,B", fetch)).status, 400);
    clearFsdbCache();
    const refused = await call(getFsdbRate, "isin=INE040A01034", stub({}, { status: 403, body: { error: `code ${KEY} refused` } }).fetch);
    assert.equal(refused.status, 502);
    for (const r of [one, many, missing, refused]) assert.ok(!r.text.includes(KEY), "the key is never in an answer");
  } finally {
    Date.now = realNow;
  }
});

test("tickers (human, 2026-11-11): each ISIN's exchange and symbol from today's answer, none made up", async () => {
  clearFsdbCache();
  // A holiday: no ticks, yet every tracked security is listed with its symbol.
  const { fetch, calls } = stub({});
  const r = await fsdbTickers([" ine040a01034", "INE999Z01011", "INE040A01034"], { fetch, now: () => NOON });
  assert.deepEqual(r, { tickers: [{ isin: "INE040A01034", symbol: "HDFCBANK", exchange: "NSE" }] });
  assert.equal(calls.length, 1, "one symbol=all read, no walking back");
  await assert.rejects(fsdbTickers([], { fetch, now: () => NOON }), (e) => e.status === 400);
});

test("prices as of a day (a sanction's start date): read from that day, walking back from it; a day after today is today", async () => {
  clearFsdbCache();
  // Saturday 31-10-2026 has no ticks: the price is Friday 30-10's.
  const { fetch, calls } = stub({
    "2026-10-30": TRACKED.map(([s, i]) => sec(s, i, [tick("2026-10-30 15:25:00", 650.4)])),
  });
  const r = await fsdbRate("INE040A01034", { asOf: "2026-10-31", fetch, now: () => NOON });
  assert.equal(r.price, 650.4);
  assert.equal(r.valuationDate, "2026-10-30");
  assert.deepEqual(calls.map((c) => c.url.searchParams.get("from")), ["2026-10-31", "2026-10-30"], "from the day asked, back");
  // A day after today, or not a day at all, is today.
  for (const asOf of ["2026-12-25", "31-10-2026", "2026-02-30x"]) {
    clearFsdbCache();
    const s = stub(today());
    assert.equal((await fsdbRate("INE040A01034", { asOf, fetch: s.fetch, now: () => NOON })).valuationDate, "2026-11-03", asOf);
  }
});

test("GET /api/fsdb/rates?date= prices as of that day", async () => {
  clearFsdbCache();
  const { fetch } = stub({ "2026-10-30": TRACKED.map(([s, i]) => sec(s, i, [tick("2026-10-30 15:25:00", 650.4)])) });
  const saved = globalThis.fetch;
  globalThis.fetch = fetch;
  try {
    let body;
    await getFsdbRates({ url: new URL("http://x/api/fsdb/rates?isin=INE040A01034&date=2026-10-30"), res: { writeHead() {}, end: (b) => (body = JSON.parse(b)) } });
    assert.equal(body.rates[0].valuationDate, "2026-10-30");
    assert.equal(body.rates[0].price, 650.4);
  } finally {
    globalThis.fetch = saved;
  }
});
