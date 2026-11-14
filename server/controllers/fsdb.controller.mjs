/*
 * FSDB market prices for the Sanction Maker form's collateral lines (human, 2026-11-03):
 *
 *   GET /api/fsdb/rate?isin=INE040A01034            one security: { isin, symbol, name, price,
 *                                                     time, timeIst, valuationDate, source }
 *   GET /api/fsdb/rates?isin=A&isin=B (or isin=A,B)  several: { rates: [...], unavailable:
 *                                                     [{ isin, error }] }
 *   GET /api/fsdb/tickers?isin=A,B                    exchange tickers: { tickers: [{ isin,
 *                                                     symbol, exchange }] } (the Security pick list)
 *
 * date=YYYY-MM-DD prices them as of that day (human, 2026-11-14: a sanction's collateral at its start
 * date), not today. refresh=1 reads today's prices again when the server's copy is older than 10 s (Refresh
 * rates). Read only; the price, the date fallback, the cache and the errors are
 * integrations/fsdb-rates.mjs's. The FSDB key is never in an answer.
 */
import { sendJson } from "../http/response.mjs";
import { fsdbRate, fsdbRates, fsdbTickers } from "../integrations/fsdb-rates.mjs";
import { DomainError } from "../services/index.mjs";

const MAX_ISINS = 50;
const isinsOf = (q) =>
  q
    .getAll("isin")
    .flatMap((v) => v.split(","))
    .map((v) => v.trim())
    .filter(Boolean);
/* date=YYYY-MM-DD: the prices of that day (a sanction's start date), walking back from it as from
   today; a day after today is today. */
const optionsOf = (q) => ({ refresh: q.get("refresh") === "1", asOf: q.get("date") || "" });

/* GET /api/fsdb/rate — 404 when FSDB has no price for it. */
export async function getFsdbRate({ res, url }) {
  const [isin, ...more] = isinsOf(url.searchParams);
  if (!isin || more.length) throw new DomainError("Name one security by its ISIN (isin=...).", 400);
  return sendJson(res, 200, await fsdbRate(isin, optionsOf(url.searchParams)));
}

/* GET /api/fsdb/rates — those FSDB has no price for are listed under unavailable. */
export async function getFsdbRates({ res, url }) {
  const isins = isinsOf(url.searchParams);
  if (!isins.length) throw new DomainError("Name the securities by their ISINs (isin=...).", 400);
  if (isins.length > MAX_ISINS) throw new DomainError(`Ask for at most ${MAX_ISINS} ISINs at a time.`, 400);
  return sendJson(res, 200, await fsdbRates(isins, optionsOf(url.searchParams)));
}

/* GET /api/fsdb/tickers — the collateral master's ISINs, a page at a time; those FSDB does not
   track are left out (the pick list then shows the security's name alone). */
const MAX_TICKER_ISINS = 100;
export async function getFsdbTickers({ res, url }) {
  const isins = isinsOf(url.searchParams);
  if (!isins.length) throw new DomainError("Name the securities by their ISINs (isin=...).", 400);
  if (isins.length > MAX_TICKER_ISINS) throw new DomainError(`Ask for at most ${MAX_TICKER_ISINS} ISINs at a time.`, 400);
  return sendJson(res, 200, await fsdbTickers(isins));
}
