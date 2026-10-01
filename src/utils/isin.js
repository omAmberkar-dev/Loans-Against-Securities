/*
 * The ISIN rule, checked one part at a time so the message names the part:
 *   characters 1–2   country code, letters (IN for India)
 *   characters 3–11  issuer and security, letters or digits (for India, character 3
 *                    is the issuer type, E for a company: INE002A01018)
 *   character 12     check digit, a number
 * A wrong structure is refused. Whether the check digit matches the ISIN standard's
 * calculation is only a caution (isinCheckDigitWarning), never a refusal.
 * Returns the reason an ISIN is refused, or "" when it is accepted.
 * The server applies the same rule (commands/collateral-master.mjs).
 */
export function isinProblem(input) {
  const isin = String(input ?? "").trim().toUpperCase();
  if (isin.length !== 12)
    return `An ISIN has 12 characters (${isin.length} entered), e.g. INE002A01018.`;
  if (!/^[A-Z]{2}/.test(isin))
    return "Characters 1–2 are the country code and must be letters (IN for India).";
  if (!/^[A-Z]{2}[A-Z0-9]{9}/.test(isin))
    return "Characters 3–11 identify the issuer and security and must be letters or digits.";
  if (!/[0-9]$/.test(isin))
    return "Character 12 is the check digit and must be a number (0–9).";
  return "";
}

/* A caution, not a refusal: the check digit that the ISIN standard computes from the
   first 11 characters (Luhn), when the one entered differs. A mismatch usually means a
   typing error, but the ISIN is still accepted. "" when it matches or cannot be read. */
export function isinCheckDigitWarning(input) {
  const isin = String(input ?? "").trim().toUpperCase();
  if (isinProblem(isin)) return "";
  const expected = checkDigit(isin.slice(0, 11));
  return isin[11] === expected
    ? ""
    : `Check digit: the ISIN standard gives ${expected} for ${isin.slice(0, 11)} (${isin.slice(0, 11)}${expected}). Saved as entered; check it for a typing error.`;
}

/* The ISO 6166 check digit of an ISIN's first 11 characters: letters become 10–35
   (A–Z), and the digit is the one that makes the whole string pass the Luhn check. */
function checkDigit(first11) {
  for (let d = 0; d <= 9; d++) {
    const digits = [...(first11 + d)].map((c) => parseInt(c, 36)).join("");
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let n = Number(digits[digits.length - 1 - i]);
      if (i % 2 === 1) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
      sum += n;
    }
    if (sum % 10 === 0) return String(d);
  }
}
