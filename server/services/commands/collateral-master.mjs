/*
 * Collateral master maintenance: security classes created, changed and deleted directly in
 * SAP (ZFS_SD_TRMSECCLASS). There is no maker-checker step. prepareCommand makes the SAP
 * call before the transaction opens, after running these same handlers on a throwaway
 * copy, so nothing LAS would refuse ever reaches SAP.
 *
 * These handlers keep LAS's copy of the ISIN and the LTV %, in collateralMaster, keyed by
 * SAP's own entity set and SecurityClass. SAP holds both too on InvestmentCertificate and
 * Bond (Isin, Ltv), but Stock has no property for either, and this copy is what the
 * uniqueness check reads (see server/integrations/sap/security-class.mjs).
 */
import { check, date, number, text, today } from "../validation.mjs";
import { audit } from "../ledger.mjs";

const decimals = (n) => (String(n).split(".")[1] || "").length;

/*
 * The ISIN rule, checked one part at a time so the message names the part:
 *   characters 1–2   country code, letters (IN for India)
 *   characters 3–11  issuer and security, letters or digits (for India, character 3
 *                    is the issuer type, E for a company: INE002A01018)
 *   character 12     check digit, a number
 * A wrong structure is refused. Whether the check digit matches the ISIN standard's
 * calculation is only a caution (isinCheckDigitWarning), never a refusal.
 * Returns the reason an ISIN is refused, or "" when it is accepted.
 * The form (src/utils/isin.js) applies the same rule.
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

/*
 * The seven business fields, normalised. `limits` are the SAP property constraints for
 * the product type's entity set (its $metadata): the longest long name and the largest
 * nominal value SAP can store. A value beyond them is refused, never truncated.
 */
export function collateralMasterInput(b, limits) {
  check(typeof b.productType === "string" && b.productType.trim(), "Select a product type.");
  const nominalValue = Number(b.nominalValue);
  check(
    b.nominalValue !== "" && b.nominalValue != null && Number.isFinite(nominalValue) && nominalValue > 0,
    "Nominal value must be more than zero.",
  );
  check(
    nominalValue < 10 ** limits.nominalDigits && decimals(nominalValue) <= limits.nominalScale,
    `Nominal value must be below ${(10 ** limits.nominalDigits).toLocaleString("en-IN")} with at most ${limits.nominalScale} decimals, the most SAP stores for this product type.`,
  );
  const longName = text(b.longName, "Long name");
  check(
    longName.length <= limits.longName,
    `Long name can be at most ${limits.longName} characters in SAP (${longName.length} entered).`,
  );
  const issuer = text(b.issuer, "Issuer");
  const ltvPercent = number(b.ltvPercent, 0, 100);
  const isin = text(b.isin, "ISIN").toUpperCase();
  const problem = isinProblem(isin);
  check(!problem, problem);
  return {
    productType: b.productType.trim(),
    nominalValue,
    longName,
    issuer,
    issueStart: date(b.issueStart),
    isin,
    ltvPercent,
  };
}

/* The one rule the securities master already applies to an ISIN: it is unique. */
function uniqueIsin(s, isin, id) {
  const other = s.collateralMaster.find((x) => x.isin === isin && x.id !== id);
  check(!other, `ISIN ${isin} is already recorded on security class ${other?.securityClass}.`);
}

/* pre.record is what SAP answered: { entitySet, securityClass, ... }; pre.limits the
   entity set's property constraints. Both come from prepareCommand, never the client. */
function recordOf(pre) {
  check(pre?.record?.securityClass && pre.record.entitySet, "SAP did not confirm the security class. Try again.");
  return pre.record;
}
const keyOf = (r) => `${r.entitySet}/${r.securityClass}`;

export const collateralMasterCommands = {
  collateralMasterCreate(s, u, b, { pre } = {}) {
    const v = collateralMasterInput(b, pre.limits),
      r = recordOf(pre);
    s.collateralMaster ??= [];
    const id = keyOf(r);
    uniqueIsin(s, v.isin, id);
    s.collateralMaster = s.collateralMaster.filter((x) => x.id !== id);
    s.collateralMaster.unshift({
      id,
      entitySet: r.entitySet,
      securityClass: r.securityClass,
      productType: v.productType,
      isin: v.isin,
      ltvPercent: v.ltvPercent,
      createdBy: u.username,
      createdAt: today(),
      updatedBy: u.username,
      updatedAt: today(),
    });
    audit(s, u, "SAP_SECURITY_CLASS_CREATED", id, `Security class ${r.securityClass} (${r.entitySet}, ${v.productType}) · ISIN ${v.isin}`);
    return id;
  },
  /* A class created in SAP by other means has no LAS row yet; editing it adds one. */
  collateralMasterUpdate(s, u, b, { pre } = {}) {
    const v = collateralMasterInput(b, pre.limits),
      r = recordOf(pre);
    s.collateralMaster ??= [];
    const id = keyOf(r);
    uniqueIsin(s, v.isin, id);
    const row = s.collateralMaster.find((x) => x.id === id);
    const values = { isin: v.isin, ltvPercent: v.ltvPercent, updatedBy: u.username, updatedAt: today() };
    if (row) Object.assign(row, values);
    else
      s.collateralMaster.unshift({
        id,
        entitySet: r.entitySet,
        securityClass: r.securityClass,
        productType: v.productType,
        ...values,
        createdBy: u.username,
        createdAt: today(),
      });
    audit(s, u, "SAP_SECURITY_CLASS_UPDATED", id, `Security class ${r.securityClass} · ISIN ${v.isin} · LTV ${v.ltvPercent}%`);
    return id;
  },
  collateralMasterDelete(s, u, b, { pre } = {}) {
    const r = recordOf(pre),
      id = keyOf(r);
    s.collateralMaster = (s.collateralMaster || []).filter((x) => x.id !== id);
    audit(s, u, "SAP_SECURITY_CLASS_DELETED", id, `Security class ${r.securityClass} (${r.entitySet}) deleted in SAP`);
    return id;
  },
};
