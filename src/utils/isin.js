/*
 * The ISIN rule (ISO 6166), checked one part at a time so the message names the part:
 *   characters 1–2   country code, letters (IN for India)
 *   characters 3–11  issuer and security, letters or digits (for India, character 3
 *                    is the issuer type, E for a company: INE002A01018)
 *   character 12     check digit, a number that must match the first 11 (Luhn)
 * Returns the reason an ISIN fails, or "" when it is valid.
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
  const expected = checkDigit(isin.slice(0, 11));
  return isin[11] === expected
    ? ""
    : `The check digit does not match: for ${isin.slice(0, 11)} it is ${expected}, so the ISIN would be ${isin.slice(0, 11)}${expected}. Check it for a typing error.`;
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
