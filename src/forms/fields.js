/*
 * Shorthand for one field of a form definition: name, label and any options.
 */
export const nf = (name, label, extra = {}) => ({ name, label, ...extra });

/*
 * The remarks a decision-maker gives with every rejection or return (human, 2026-10-13):
 * a multi-line box, required, saved on the record and shown there to the maker. The
 * server refuses an empty one too. `when` (optional) limits the requirement to one choice
 * of a decision field, e.g. remarks needed only to Reject. Approving and requesting never
 * need one (human, 2026-10-26); blank or only spaces counts as none.
 */
const REMARK_NEEDED = "A remark is required to reject or reverse: say why, so the maker can see it on the record.";
export const remarks = (name, label, { when, ...extra } = {}) =>
  nf(name, label, {
    type: "textarea",
    placeholder: "Why? The maker sees these remarks on the record.",
    ...(when ? { required: false } : {}),
    requiredMessage: REMARK_NEEDED,
    check: (v) => ((!when || when(v)) && !String(v[name] ?? "").trim() ? REMARK_NEEDED : ""),
    ...extra,
  });
