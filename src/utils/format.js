/*
 * Display formatting: Indian-grouped rupees and numbers, and DD-MM-YYYY dates.
 * Dates are stored and compared as ISO; only what the operator reads is reformatted.
 */
/* A figure that is zero, or none at all (human, 2026-11-03: "wherever the value is 0 just
   keep it blank"): money and num read blank for it, never "₹0" or "0.00". Only what is read
   is blank; the value itself (a total, an export, what is sent) stays as it is. */
export const isZero = (v) =>
  v === null || v === undefined || v === "" || !Number.isFinite(Number(String(v).replaceAll(",", ""))) || Number(String(v).replaceAll(",", "")) === 0;
/* An amount as read: Indian grouping, paise only when present, and no "₹" or "INR" beside it
   (human, 2026-11-04: "any amount in the application, don't show the rupee sign or the INR beside
   the amount, just show the value"); a label may still name the currency. */
export const money = (n) =>
  isZero(n)
    ? ""
    : new Intl.NumberFormat("en-IN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(n);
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
  isZero(n)
    ? ""
    : new Intl.NumberFormat("en-IN", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(n);
/* A count or a KPI figure as read (human, 2026-11-11: "don't show 0, keep blank in the entire
   application"): blank for 0, "0.00", "0.00 Cr" or "0 L"; anything else as given. Unlike isZero,
   text that is not a number ("1.20 Cr", "—") is kept. */
export const figure = (v) =>
  v === 0 || /^[₹\s]*0(?:\.0+)?\s*(?:Cr|L)?$/.test(typeof v === "string" ? v.trim() : "") ? "" : v;
/* A count as read: Indian grouping, blank for 0. */
export const countText = (n) => (Number(n) ? Number(n).toLocaleString("en-IN") : "");
/* A percentage as read: "8.5%", blank for none or 0. */
export const pctText = (v) => (isZero(v) ? "" : `${v}%`);
export const compact = (n) =>
  n >= 1e7
    ? `${(n / 1e7).toFixed(2)} Cr`
    : n >= 1e5
      ? `${(n / 1e5).toFixed(2)} L`
      : money(n);
export const day = () => new Date().toISOString().slice(0, 10);
/* Today on the user's clock: the UTC date (day) is still yesterday before 05:30 in India. A new
   sanction or drawdown starts on it, and its fees default to it (human, 2026-11-05). */
export const localDay = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
/*
 * The default tenure's end date (human, 2026-11-18: "from the start date to the 36th month end
 * date"): the last day of the month in which the 36th month from `start` ends, i.e. start + 36
 * months − 1 day, carried to its month end. 18-11-2026 → 30-11-2029; 01-12-2026 → 30-11-2029.
 * A sanction's end date when none is entered, and a new drawdown's default (capped at `cap`, the
 * sanction's end, when that is sooner). "" without a valid start.
 */
export const TENURE_MONTHS = 36;
export function tenureEndDate(start, { months = TENURE_MONTHS, cap = "" } = {}) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(start ?? ""));
  if (!m) return "";
  const last = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 + months, Number(m[3]) - 1));
  const end = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  const c = String(cap ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(c) && c < end ? c : end;
}
/*
 * Dates are DISPLAYED as DD-MM-YYYY (human, 2026-11-03: one format across the application)
 * and stored, sent and compared as ISO YYYY-MM-DD.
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
/* A JavaScript Date (now, a browser stamp) as the viewer's local DD-MM-YYYY, with the clock
   when `time` is set: for values that are instants, not ISO text. */
export const localDate = (d, time = false) => {
  if (!(d instanceof Date) || Number.isNaN(d.getTime())) return "—";
  const two = (n) => String(n).padStart(2, "0");
  const day = `${two(d.getDate())}-${two(d.getMonth() + 1)}-${d.getFullYear()}`;
  return time ? `${day} ${two(d.getHours())}:${two(d.getMinutes())}` : day;
};
/* Any displayed value: an ISO date ("2026-10-29") or an ISO timestamp as DD-MM-YYYY (with its
   time), everything else as it is. The shared table and detail views pass every cell
   through it, so SAP's dates read the same wherever they are shown. A date-only value is
   reformatted as text, never through Date, so it cannot shift a day with the time zone. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/,
  ISO_STAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/;
export const dateText = (v) =>
  typeof v !== "string" ? v : ISO_DATE.test(v.trim()) ? date(v.trim()) : ISO_STAMP.test(v) ? dateTime(v.replace(" ", "T")) : v;

/*
 * Title Case for a heading (human, 2026-11-17: "all headers in all boxes must follow Title Case"): each word
 * starts with a capital, except the short joining words (a, an, and, as, at, but, by, for, in, nor, of, on,
 * or, per, the, to, via, vs) that are not the first or last word. A word that already has a capital after
 * its first letter, or a digit (SAP, TPI, LTV, 20A, iPhone), is left as written. Hyphenated words
 * are cased part by part. Anything but text is returned as it is.
 */
const SMALL_WORDS = new Set(["a", "an", "and", "as", "at", "but", "by", "for", "in", "nor", "of", "on", "or", "per", "the", "to", "via", "vs"]);
export function titleCase(value) {
  if (typeof value !== "string") return value;
  const parts = value.split(/(\s+)/);
  const words = parts.map((p, i) => (/\S/.test(p) ? i : -1)).filter((i) => i >= 0);
  const first = words[0],
    last = words[words.length - 1];
  const raise = (w) => w.replace(/^([^A-Za-z]*)([a-z])/, (m, lead, c) => lead + c.toUpperCase());
  return parts
    .map((p, i) => {
      if (!/\S/.test(p) || /[A-Z]/.test(p.slice(1)) || /\d/.test(p)) return p;
      return p
        .split("-")
        .map((piece, k, all) => {
          const bare = piece.replace(/[^A-Za-z]/g, "").toLowerCase();
          const edge = (i === first && k === 0) || (i === last && k === all.length - 1);
          return !edge && SMALL_WORDS.has(bare) ? piece : raise(piece);
        })
        .join("-");
    })
    .join("");
}
