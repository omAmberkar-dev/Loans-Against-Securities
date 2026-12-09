/*
 * FSDB (FS DataBridge) market prices, the per-unit collateral value of a sanction's lines
 * (human, 2026-11-03). Called from this server only: the key never reaches the browser.
 *
 *   config   the MARKET/FSDB row of SAP's URL master for the url, read at start and on "Reload
 *            addresses" in Settings; config/market-data-services.json FSDB supplies { url, codeEnv,
 *            timeoutMs, todayCacheSeconds, pastCacheSeconds, lookbackDays } and its url only when the
 *            URL master is off (MARKET_DATA_SERVICES_CONFIG names another file). The key is the
 *            environment variable codeEnv names (.env FSDB_RATES_CODE). Unset, every
 *            valuation is refused as not set up (503), never fatal. The key goes into the
 *            request URL only: never into an answer, a message or the log
 *   request  GET <url>?symbol=all&interval=intraday&from=D&to=D&code=<key>: every security
 *            FSDB tracks, with its 5-minute ticks of IST day D in time order. For a day before
 *            today interval=daily instead (human, 2026-11-19: a past date is always valued at
 *            its end-of-day close): rates [{ date, open, high, low, close, volume }], whose close
 *            is the price, stamped 15:30 IST (checked 17-11-2026: close 814.95, last tick 814.00)
 *   answer   { timezone: "Asia/Kolkata", data: [{ symbol, isin, name, type, exchange, count,
 *            rates: [{ time (UTC ISO), timeIst, price, prevClose, change, changePct }] }] }.
 *            A weekend or holiday answers every security with no ticks (checked 01-11-2026)
 *
 *   date     today in IST, or `asOf` (an IST day, "2026-11-03"): a sanction's start date, the
 *            Limit Monitoring Report's date (human, 2026-11-14). A day after today is today: no
 *            price is made up for the future. A day without a valid tick of the security
 *            (before the open, a weekend, a holiday) walks back one day at a time, up to
 *            lookbackDays (7) days before that day; the latest valid tick of the first day that
 *            has one is the price (today's live tick, an earlier day's close), and that day its
 *            valuationDate
 *   match    by ISIN, trimmed and upper-cased on both sides. Not in today's answer: FSDB
 *            does not track it
 *   valid    a tick with a finite price above zero and a readable time. Never 0, never made up
 *   cache    one symbol=all answer per IST day, in server memory: today's for
 *            todayCacheSeconds (60), an earlier, final day's for pastCacheSeconds (1800). A
 *            call in flight is shared; a failure is not kept. `refresh` fetches today's again
 *            once it is older than 10 s
 *   errors   DomainError: 503 not set up; 504 FSDB did not answer within timeoutMs; 502
 *            unreachable, a non-2xx answer or one of the wrong shape; 404 "Valuation
 *            unavailable for <ISIN>": not tracked, or no valid price in the window
 *
 * fsdbRate(isin) and fsdbRates(isins) are the lookups; fsdbRateOf(lines) gives the
 * rateOf(line) services/tpi-collateral.mjs takes (not wired there yet).
 */
import { readFileSync } from "node:fs";
import { DomainError } from "../services/errors.mjs";
import { urlConfigOn, urlOf } from "./url-config.mjs";

const configFile = () =>
  process.env.MARKET_DATA_SERVICES_CONFIG || new URL("../../config/market-data-services.json", import.meta.url);
const text = (v) => String(v ?? "").trim();
export const isinKey = (v) => text(v).toUpperCase();
const IST_MS = 5.5 * 3600 * 1000;
const DAY_MS = 86400000;
/* An IST day, "2026-11-03", of an instant; and n days before a day. */
export const istDay = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 10);
const daysBefore = (day, n) => new Date(Date.parse(day + "T00:00:00Z") - n * DAY_MS).toISOString().slice(0, 10);
/* "03-11-2026", as the screens show dates. */
const shown = (day) => day.split("-").reverse().join("-");
const REFRESH_MIN_MS = 10000;
const CACHE_DAYS = 20;
const IST_DAY = /^\d{4}-\d{2}-\d{2}$/;
/* The day prices are of: `asOf` when it is a valid day not after today, else today. */
export const priceDay = (asOf, today) => (IST_DAY.test(text(asOf)) && !Number.isNaN(Date.parse(text(asOf) + "T00:00:00Z")) && text(asOf) < today ? text(asOf) : today);

/* The FSDB entry of the file as it is now, with its key: a DomainError (503) while either
   is missing. */
export function fsdbConfig() {
  let file;
  try {
    file = JSON.parse(readFileSync(configFile(), "utf8"));
  } catch (e) {
    throw new DomainError(`FSDB market prices are not set up: config/market-data-services.json could not be read (${e.message}).`, 503);
  }
  const c = file?.FSDB || {};
  // The address: its row MARKET / FSDB in SAP's URL master once the server reads addresses from SAP (SAP only,
  // integrations/url-config.mjs); the file keeps the key's name and the timings. Off (tests, scripts): the file's url.
  const url = urlConfigOn() ? urlOf("MARKET", "FSDB") : text(c.url);
  if (!/^https?:\/\//.test(url)) throw new DomainError("FSDB market prices are not set up: config/market-data-services.json has no FSDB url.", 503);
  const codeEnv = text(c.codeEnv) || "FSDB_RATES_CODE";
  const code = text(process.env[codeEnv]);
  if (!code)
    throw new DomainError(`FSDB market prices are not set up: environment variable ${codeEnv} is empty. Put the FSDB rates key in .env and restart the LAS server.`, 503);
  const n = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
  return {
    url,
    code,
    timeoutMs: n(c.timeoutMs, 15000) || 15000,
    todayTtlMs: n(c.todayCacheSeconds, 60) * 1000,
    pastTtlMs: n(c.pastCacheSeconds, 1800) * 1000,
    lookbackDays: Math.min(31, Math.floor(n(c.lookbackDays, 7))),
  };
}

/* Anything FSDB says, with the key taken out should it ever be echoed. */
const scrub = (s, code) => (code ? String(s).split(code).join("***") : String(s)).slice(0, 300);

/* NSE's close, 15:30 IST: the time a day's end-of-day close is stamped with. */
const CLOSE_IST = "15:30:00";
const CLOSE_UTC = "10:00:00Z";
/* A daily (end-of-day) rate, { date, open, high, low, close, volume } → the tick shape latestTick
   reads: the close as the price, at the market's close on its date. */
const closeTick = (r) => {
  const date = text(r?.date).slice(0, 10);
  return IST_DAY.test(date) ? { price: r.close, time: `${date}T${CLOSE_UTC}`, timeIst: `${date} ${CLOSE_IST}` } : null;
};

/* One IST day's answer, checked: [{ isin, symbol, name, exchange, rates }]. interval "intraday"
   gives the day's ticks; "daily" its end-of-day close, as one tick at 15:30 IST. */
export async function fetchFsdbDay(day, { cfg = fsdbConfig(), fetch = globalThis.fetch, interval = "intraday" } = {}) {
  const q = new URLSearchParams({ symbol: "all", interval, from: day, to: day, code: cfg.code });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), cfg.timeoutMs);
  let status, body;
  try {
    let r;
    try {
      r = await fetch(`${cfg.url}?${q}`, { headers: { Accept: "application/json" }, signal: ctl.signal });
    } catch (e) {
      if (ctl.signal.aborted) throw timedOut(cfg);
      const why = text(e?.cause?.code || e?.code);
      throw new DomainError(`FSDB could not be reached${why ? ` (${why})` : ""}, so the market price could not be read. Try again shortly.`, 502);
    }
    status = r.status;
    try {
      body = await r.json();
    } catch {
      if (ctl.signal.aborted) throw timedOut(cfg);
      body = undefined;
    }
  } finally {
    clearTimeout(timer);
  }
  if (status < 200 || status >= 300) {
    const reason = typeof body?.error === "string" ? `: ${scrub(body.error, cfg.code)}` : ".";
    throw new DomainError(`FSDB refused the market price request (HTTP ${status})${reason}`, 502);
  }
  if (body === undefined) throw new DomainError("FSDB answered with something other than JSON, so the market price could not be read.", 502);
  const bad = (why) => new DomainError(`FSDB answered in an unexpected shape (${why}), so the market price could not be read.`, 502);
  if (!body || typeof body !== "object" || !Array.isArray(body.data)) throw bad("no data list");
  return body.data.map((s, i) => {
    if (!s || typeof s !== "object" || !isinKey(s.isin)) throw bad(`entry ${i + 1} has no ISIN`);
    if (s.rates != null && !Array.isArray(s.rates)) throw bad(`the rates of ${isinKey(s.isin)} are not a list`);
    const rates = interval === "daily" ? (s.rates || []).map(closeTick).filter(Boolean) : s.rates || [];
    return { isin: isinKey(s.isin), symbol: text(s.symbol), name: text(s.name), exchange: text(s.exchange), rates };
  });
}
const timedOut = (cfg) =>
  new DomainError(`FSDB did not answer within ${Math.round(cfg.timeoutMs / 1000)} s, so the market price could not be read. Try again shortly.`, 504);

/* The answers kept: IST day → { at, interval, promise }. Today is read intraday (the live price); an
   earlier day daily, its end-of-day close (human, 2026-11-19). A day kept intraday that has since
   become past is read again, daily. */
const cache = new Map();
export const clearFsdbCache = () => cache.clear();

function cachedDay(day, today, { cfg, fetch, now, refresh }) {
  const interval = day < today ? "daily" : "intraday";
  const hit = cache.get(day);
  const age = hit && hit.interval === interval ? now() - hit.at : Infinity;
  const ttl = day === today ? cfg.todayTtlMs : cfg.pastTtlMs;
  if (age < (refresh && day === today ? Math.min(ttl, REFRESH_MIN_MS) : ttl)) return hit.promise;
  const entry = { at: now(), interval, promise: fetchFsdbDay(day, { cfg, fetch, interval }) };
  cache.set(day, entry);
  entry.promise.catch(() => cache.get(day) === entry && cache.delete(day));
  /* Earlier days go once they expire, except the one just read (an asOf day can be long ago), and
     at most CACHE_DAYS are kept: each is every security's ticks of a day. */
  for (const [k, v] of cache) if (k !== day && k < daysBefore(today, cfg.lookbackDays) && now() - v.at >= cfg.pastTtlMs) cache.delete(k);
  while (cache.size > CACHE_DAYS) cache.delete(cache.keys().next().value);
  return entry.promise;
}

/* The latest valid tick: { price (to the paisa), time, timeIst }, or null. */
export function latestTick(rates) {
  let best = null;
  for (const t of rates || []) {
    const raw = t?.price;
    const price = typeof raw === "number" || (typeof raw === "string" && raw.trim()) ? Number(raw) : NaN;
    const at = Date.parse(t?.time);
    if (!Number.isFinite(price) || !(price > 0) || !Number.isFinite(at)) continue;
    if (!best || at >= best.at) best = { at, price, time: text(t.time), timeIst: text(t.timeIst) || istStamp(at) };
  }
  return best && { price: Math.round(best.price * 100) / 100, time: best.time, timeIst: best.timeIst };
}
const istStamp = (ms) => new Date(ms + IST_MS).toISOString().slice(0, 19).replace("T", " ");

/*
 * The FSDB price of each ISIN: { rates: [{ isin, symbol, name, price, time, timeIst,
 * valuationDate, source: "FSDB" }], unavailable: [{ isin, error }] }, in the order asked.
 * A failure to read FSDB throws (502/503/504) for all. `deps` are for the tests.
 */
export async function fsdbRates(isins, { refresh = false, asOf = "", fetch = globalThis.fetch, now = Date.now } = {}) {
  const asked = [...new Set((isins || []).map(isinKey).filter(Boolean))];
  if (!asked.length) throw new DomainError("Name the security by its ISIN.", 400);
  const cfg = fsdbConfig();
  const realToday = istDay(now());
  // Walked back from the day asked for; the cache's ages are still the real day's.
  const today = priceDay(asOf, realToday);
  const found = new Map(),
    missing = new Map();
  let open = [...asked];
  for (let back = 0; back <= cfg.lookbackDays && open.length; back++) {
    const day = daysBefore(today, back);
    const data = await cachedDay(day, realToday, { cfg, fetch, now, refresh });
    const byIsin = new Map(data.map((s) => [s.isin, s]));
    open = open.filter((isin) => {
      const s = byIsin.get(isin);
      if (!s) {
        if (back === 0) missing.set(isin, `Valuation unavailable for ${isin}: FSDB does not track this ISIN.`);
        return back !== 0;
      }
      const tick = latestTick(s.rates);
      if (!tick) return true;
      found.set(isin, { isin, symbol: s.symbol, name: s.name, ...tick, valuationDate: day, source: "FSDB" });
      return false;
    });
  }
  const from = shown(daysBefore(today, cfg.lookbackDays));
  for (const isin of open)
    if (!missing.has(isin)) missing.set(isin, `Valuation unavailable for ${isin}: FSDB has no valid price from ${from} to ${shown(today)}.`);
  return {
    rates: asked.filter((i) => found.has(i)).map((i) => found.get(i)),
    unavailable: asked.filter((i) => missing.has(i)).map((isin) => ({ isin, error: missing.get(isin) })),
  };
}

/*
 * The exchange ticker of each ISIN (human, 2026-11-11: the Security pick list shows
 * "Zomato (NSE: ETERNAL)", not the ISIN or the security class): { tickers: [{ isin, symbol,
 * exchange }] } for those today's FSDB answer lists with a symbol. Today's answer lists every
 * tracked security even on a holiday (no ticks), so no walking back. Read from the same
 * cached symbol=all answer as the prices; nothing is made up for an ISIN FSDB does not track.
 */
export async function fsdbTickers(isins, { fetch = globalThis.fetch, now = Date.now } = {}) {
  const asked = [...new Set((isins || []).map(isinKey).filter(Boolean))];
  if (!asked.length) throw new DomainError("Name the securities by their ISINs.", 400);
  const cfg = fsdbConfig();
  const today = istDay(now());
  const byIsin = new Map((await cachedDay(today, today, { cfg, fetch, now, refresh: false })).map((s) => [s.isin, s]));
  return {
    tickers: asked
      .map((isin) => byIsin.get(isin))
      .filter((s) => s?.symbol)
      .map((s) => ({ isin: s.isin, symbol: s.symbol, exchange: s.exchange || "" })),
  };
}

/* One ISIN's price, or a DomainError: 404 when FSDB has none. */
export async function fsdbRate(isin, options) {
  const { rates, unavailable } = await fsdbRates([isin], options);
  if (rates.length) return rates[0];
  throw new DomainError(unavailable[0]?.error || `Valuation unavailable for ${isinKey(isin)}.`, 404);
}

/* The rateOf(line) of services/tpi-collateral.mjs: each line's FSDB price by its ISIN (the
   collateral master's), null when FSDB has none. One read answers every line. */
export async function fsdbRateOf(lines, options) {
  const isins = (lines || []).map((l) => isinKey(l?.isin)).filter(Boolean);
  const { rates } = isins.length ? await fsdbRates(isins, options) : { rates: [] };
  const price = new Map(rates.map((r) => [r.isin, r.price]));
  return (line) => price.get(isinKey(line?.isin)) ?? null;
}
