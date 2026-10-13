/*
 * Display formatting: Indian-grouped rupees and numbers, and DD-MM-YYYY dates.
 * Dates are stored and compared as ISO; only what the operator reads is reformatted.
 */
export const money = (n) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(n || 0);
/*
 * Table amounts, without the currency symbol.
 *
 * Every figure in this application is INR, so repeating the symbol down a column adds
 * a glyph per row and buys nothing; the column header carries the unit instead. Same
 * grouping and two decimals as `money`, so a column set in tabular numerals still
 * aligns on the decimal point. `money` stays for single prominent figures — stat
 * tiles, dialog detail rows, downloadable documents — where the symbol is the label.
 */
export const num = (n) =>
  new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n || 0);
export const compact = (n) =>
  n >= 1e7
    ? `₹${(n / 1e7).toFixed(2)} Cr`
    : n >= 1e5
      ? `₹${(n / 1e5).toFixed(2)} L`
      : money(n);
export const day = () => new Date().toISOString().slice(0, 10);
/*
 * Dates are DISPLAYED as DD-MM-YYYY and stored, sent and compared as ISO YYYY-MM-DD.
 * That split is deliberate, not an oversight: the server's services compare dates as plain
 * strings — `c.expiry >= today()`, the accrual cursor, the margin cure deadline — which
 * only orders correctly while the stored value is ISO. Formatting on the way out is the
 * only safe place to do this.
 *
 * Accepts a bare date or a full ISO timestamp (the audit trail stores the latter), and
 * hands back anything it does not recognise untouched rather than inventing a date.
 */
export const date = (v) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(typeof v === "string" ? v : "");
  return m ? `${m[3]}-${m[2]}-${m[1]}` : v || "—";
};
/* The same value with the clock kept, for the audit trail. The server records the
   instant in UTC ("…Z"); it is shown on the viewer's clock, not 5½ hours behind. */
export const dateTime = (v) => {
  if (typeof v !== "string") return "—";
  const [d, rest] = v.split("T");
  if (!rest) return date(d);
  const at = new Date(v);
  if (Number.isNaN(at.getTime())) return `${date(d)} ${rest.slice(0, 5)}`;
  const two = (n) => String(n).padStart(2, "0");
  return `${two(at.getDate())}-${two(at.getMonth() + 1)}-${at.getFullYear()} ${two(at.getHours())}:${two(at.getMinutes())}`;
};
