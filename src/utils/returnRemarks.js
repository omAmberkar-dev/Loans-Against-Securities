/*
 * Mark-and-return, carried in the remarks (2026-11-26): a reviewer who returns a record flags the fields that need correcting,
 * each with a short remark, and the flags travel as part of the pushback's remarks text, the way a pushback is always sent.
 * Nothing else stores them yet (the SAP tables for it are only planned), so the text is the record: it is compact, one line,
 * and read back by `flaggedLabels` to tell the maker which fields were asked for.
 *
 *   composeRemarks("Check the dates.", [{ label: "Start Date", remark: "before the sanction" }, { label: "Rate" }])
 *     -> "Check the dates. [Correct: Start Date (before the sanction); Rate]"
 */
const OPEN = "[Correct: ";

/* flags: [{ label, remark? }] in the order flagged. */
export function composeRemarks(overall, flags = []) {
  const text = String(overall || "").trim();
  if (!flags.length) return text;
  // The reader slices on "[", "]" and "(" ")", so none of them may appear inside a label or a remark.
  const clean = (v) => String(v || "").replace(/[[\]()]/g, " ").replace(/\s+/g, " ").trim();
  const part = flags.map((f) => (clean(f.remark) ? `${clean(f.label)} (${clean(f.remark)})` : clean(f.label))).join("; ");
  return `${text}${text ? " " : ""}${OPEN}${part}]`;
}

/* The labels flagged in a remarks text made by composeRemarks, [] for plain remarks. */
export function flaggedLabels(remarks) {
  const s = String(remarks || "");
  const at = s.lastIndexOf(OPEN);
  if (at < 0 || !s.endsWith("]")) return [];
  return s
    .slice(at + OPEN.length, -1)
    .split(/;\s+/)
    .map((p) => p.replace(/\s*\(.*\)$/, "").trim())
    .filter(Boolean);
}
