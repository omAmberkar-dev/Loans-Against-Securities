/*
 * GET /api/collateral-monitoring/live: Limit Monitoring's valuation now (human, 2026-11-04): read
 * only, no email, nothing stored; kept 60 s (fresh=1 reads again).
 *
 * Split by who may call what (human, 2026-11-13: "SAP call first via FE, then the other 2 calls via
 * BE"): a SAP route, run by the frontend (routes/sap-routes.mjs). The loan book is read from SAP here,
 * in the browser through the relay (collateral-book.mjs); TPI's pledging and FSDB's prices are the
 * backend's (collateral-valuation.mjs → POST /api/collateral-monitoring/live-value). SAP unreadable: 502.
 */
import { sendJson } from "../http/response.mjs";
import { readBook } from "../integrations/collateral-book.mjs";
import { valueBook } from "../integrations/collateral-valuation.mjs";
import { DomainError, localStamp, permissions } from "../services/index.mjs";

const LIVE_MS = 60 * 1000;
let live = null; // { at, value }: the last answer, for LIVE_MS
let reading = null; // a read under way, shared by the readers arriving meanwhile

async function valuation() {
  const date = localStamp().date;
  let book;
  try {
    book = await readBook({ date });
  } catch (e) {
    if (e instanceof DomainError) throw e;
    throw new DomainError(`SAP could not be reached for the collateral valuation: ${e.message}`, 502);
  }
  return valueBook(book, { date });
}

export async function getLiveValuation({ res, url, user }, { now = Date.now } = {}) {
  if (!permissions.collateralMonitorView.includes(user?.role)) throw new DomainError(`You are signed in as ${user?.role}, which cannot see collateral valuations.`, 403);
  const fresh = url?.searchParams?.get("fresh") === "1";
  if (!fresh && live && now() - live.at < LIVE_MS) return sendJson(res, 200, live.value);
  reading ??= valuation()
    .then((value) => ((live = { at: now(), value }), value))
    .finally(() => (reading = null));
  return sendJson(res, 200, await reading);
}
