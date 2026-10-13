/*
 * Display rules for the Drawdown Workbench: utilisation %, status, bucket and amounts.
 */
// <== DUMMY – replace with API later: assumed window, not a confirmed business rule
export const EXPIRING_SOON_DAYS = 90;

const DAY = 86400000;
const at = (iso) => new Date(String(iso).slice(0, 10) + "T00:00:00Z").getTime();

export const utilisationPct = (limit, utilised) => (limit ? (utilised / limit) * 100 : 0);

/* ACTIVE, EXPIRING SOON (end date within EXPIRING_SOON_DAYS) or EXPIRED. */
export function statusOf(endDate, today = new Date().toISOString().slice(0, 10)) {
  const left = Math.round((at(endDate) - at(today)) / DAY);
  return left < 0 ? "EXPIRED" : left <= EXPIRING_SOON_DAYS ? "EXPIRING SOON" : "ACTIVE";
}

/* Bucket by total tenor, Start Date to End Date. */
// <== DUMMY – replace with API later: band edges are assumed
export function bucketOf(startDate, endDate) {
  const months = (at(endDate) - at(startDate)) / DAY / 30.4375;
  if (Number.isNaN(months)) return "—";
  if (months <= 3) return "01-03 MO";
  if (months <= 6) return "03-06 MO";
  if (months <= 12) return "06-12 MO";
  if (months <= 36) return "1-3 YR";
  if (months <= 60) return "3-5 YR";
  return "5+ YR";
}

/* INR in Indian grouping (1,00,00,00,000), anything else in international grouping.
   Negatives are shown as they are. */
export const fmtAmount = (n, currency = "INR") =>
  new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", {
    maximumFractionDigits: 0,
  }).format(Math.round(Number(n) || 0));

export const crore = (n) => (n / 1e7).toLocaleString("en-IN", { maximumFractionDigits: 2 });
export const pctText = (n) => n.toFixed(1) + "%";
