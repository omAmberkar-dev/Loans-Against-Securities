/*
 * SAP's ALPHA conversion (human, 2026-10-29: "in any of the number always have an alpha-in
 * and alpha-out"). SAP stores a numeric key left-padded with zeros to its field length
 * ("0700000693"); its own screens show it without them ("700000693").
 *
 *   alphaOut  for display: a value of digits only, with its leading zeros removed
 *   alphaIn   for SAP: a value of digits only, padded with zeros to the field's length
 *
 * Anything that is not digits only (an amount with separators, a date, "CR1A2B3C4D") is
 * left exactly as it is, so the conversion can be applied to any displayed value.
 */
export const alphaOut = (v) => {
  if (typeof v !== "string") return v;
  const s = v.trim();
  return /^\d+$/.test(s) ? s.replace(/^0+(?=\d)/, "") : v;
};
export const alphaIn = (v, length = 10) => {
  const s = String(v ?? "").trim();
  return /^\d+$/.test(s) && s.length < length ? s.padStart(length, "0") : s;
};
