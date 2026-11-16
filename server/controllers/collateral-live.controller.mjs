/*
 * GET /api/collateral-monitoring/live: Limit Monitoring's valuation now (human, 2026-11-04): read
 * only, no email, nothing stored; kept 60 s (fresh=1 reads again).
 *
 * Split by who may call what (human, 2026-11-13: "SAP call first via FE, then the other 2 calls via
 * BE"): a SAP route, run by the frontend (routes/sap-routes.mjs). The loan book is read from SAP here,
 * in the browser through the relay (collateral-book.mjs); TPI's pledging and FSDB's prices are the
 * backend's (collateral-valuation.mjs → POST /api/collateral-monitoring/live-value). SAP unreadable: 502.
 * date=YYYY-MM-DD (human, 2026-11-14): the report as of that day, not after today (collateral-monitor.mjs
 * liveValuation); each day's answer is kept apart.
 */
import { sendJson } from "../http/response.mjs";
import { readBook, withDrawdowns } from "../integrations/collateral-book.mjs";
import { valueBook } from "../integrations/collateral-valuation.mjs";
import { DomainError, localStamp, permissions } from "../services/index.mjs";

const LIVE_MS = 60 * 1000;
const live = new Map(); // day → { at, value }: the last answer, for LIVE_MS
const reading = new Map(); // day → a read under way, shared by the readers arriving meanwhile

async function valuation(date) {
  let book;
  try {
    book = await readBook({ date });
  } catch (e) {
    if (e instanceof DomainError) throw e;
    throw new DomainError(`SAP could not be reached for the collateral valuation: ${e.message}`, 502);
  }
  // Only the sanctions with a drawdown go to the backend to be valued (collateral-book.mjs withDrawdowns).
  return valueBook({ ...book, loans: withDrawdowns(book.loans) }, { date });
}

export async function getLiveValuation({ res, url, user }, { now = Date.now } = {}) {
  if (!permissions.collateralMonitorView.includes(user?.role)) throw new DomainError(`You are signed in as ${user?.role}, which cannot see collateral valuations.`, 403);
  const fresh = url?.searchParams?.get("fresh") === "1";
  const today = localStamp().date;
  const asked = String(url?.searchParams?.get("date") || "");
  if (asked && !/^\d{4}-\d{2}-\d{2}$/.test(asked)) throw new DomainError("Give the date as YYYY-MM-DD.", 400);
  const date = asked && asked < today ? asked : today;
  const hit = live.get(date);
  if (!fresh && hit && now() - hit.at < LIVE_MS) return sendJson(res, 200, hit.value);
  if (!reading.has(date))
    reading.set(
      date,
      valuation(date)
        .then((value) => (live.set(date, { at: now(), value }), value))
        .finally(() => reading.delete(date)),
    );
  return sendJson(res, 200, await reading.get(date));
}
