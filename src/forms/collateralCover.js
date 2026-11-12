/*
 * The quantity of a shortfall's collateral line, from its security's LTV and live price
 * (CollateralLines.jsx; Limit Monitoring's Add / Pledge Extra Collateral). Plain JavaScript, no
 * JSX, so tests/collateral-cover.test.mjs can load it.
 */
import { lineValue, maxLoanAmount } from "../utils/amount.js";

/*
 * A shortfall's line (Limit Monitoring's Add / Pledge Extra Collateral; human, 2026-11-12:
 * "Required Quantity = Ceiling(Required Collateral Value / Live Price Per Unit)", with the LTV):
 * the line's `shortfall` (₹) is the max loan the added collateral must bring. Since a line's max
 * loan is quantity × price × LTV ÷ 100, the collateral value it needs is
 *
 *   required value = shortfall ÷ (LTV ÷ 100)        (the security's collateral-master LTV)
 *   quantity       = ceil(required value ÷ live price per unit)
 *
 * in whole shares for Equity and to 3 decimals for a fund's units (23B), raised one step more
 * should the line's max loan, as the form rounds it, still fall short. Nothing ("") without a
 * shortfall, a price above 0 or an LTV above 0. Until 2026-11-12 the required value was 2 × the
 * shortfall, right only for a 50% LTV.
 */
const round6 = (n) => Math.round(n * 1e6) / 1e6;
export function coverValue(shortfall, ltvPercent) {
  const s = Number(shortfall),
    ltv = Number(ltvPercent);
  return s > 0 && ltv > 0 ? Math.ceil(round6((s * 100) / ltv) * 100) / 100 : null;
}
export function coverQuantity(shortfall, price, ltvPercent, productType) {
  const s = Number(shortfall),
    p = Number(price),
    ltv = Number(ltvPercent);
  if (!(s > 0) || !(p > 0) || !(ltv > 0)) return "";
  const step = productType === "23B" ? 1000 : 1;
  let q = Math.ceil(round6(((s * 100) / ltv / p) * step)) / step;
  // Never under the shortfall once the form rounds the line's figures to the paisa.
  while (maxLoanAmount(lineValue(q, p), ltv) < s) q = (Math.round(q * step) + 1) / step;
  return String(q);
}

/* Today in IST, "2026-11-12": FSDB's prices are dated by the IST trading day. */
const istToday = (now = Date.now()) => new Date(now + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
/*
 * Whether a live price is outdated (human, 2026-11-12: "if live market prices are unavailable
 * or outdated, display a clear warning and do not silently use an incorrect price"): FSDB
 * answers the latest tick of the most recent day that has one, up to 7 days back
 * (integrations/fsdb-rates.mjs valuationDate). That is the latest trading day's price unless a
 * whole weekday passed after it with no price; then it is outdated. An undated price is
 * outdated too. No exchange holiday list is kept, so the day after a weekday holiday reads
 * outdated: the warning says so and the maker can refresh or type the quantity.
 */
export function priceOutdated(rate, today = istToday()) {
  const day = String(rate?.valuationDate || rate?.timeIst || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return true;
  for (let d = new Date(day + "T12:00:00Z"); ; ) {
    d.setUTCDate(d.getUTCDate() + 1);
    const iso = d.toISOString().slice(0, 10);
    if (iso >= today) return false;
    if (![0, 6].includes(d.getUTCDay())) return true;
  }
}

/*
 * What a shortfall line's quantity should be, from its security's LTV and live price: a
 * { quantity, autoQuantity } patch, or null to leave the line alone. A quantity the maker typed
 * (not the one last worked out) is theirs and is never replaced. A price still being refreshed
 * keeps the quantity; another security, no LTV, no price or an outdated one empties it.
 */
export function coverPatch(l, ltvPercent, today) {
  if (!(l?.shortfall > 0)) return null;
  if (l.quantity !== "" && l.quantity !== l.autoQuantity) return null;
  const rate = l.rate?.for === l.securityId ? l.rate : null;
  if (rate?.status === "loading") return null;
  const quantity =
    rate?.status === "ok" && !priceOutdated(rate, today) ? coverQuantity(l.shortfall, rate.price, ltvPercent, l.productType) : "";
  return quantity === l.quantity && quantity === (l.autoQuantity ?? "") ? null : { quantity, autoQuantity: quantity };
}
