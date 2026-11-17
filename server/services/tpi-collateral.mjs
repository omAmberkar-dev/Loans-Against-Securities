/*
 * A sanction's collateral sent to TPI for verification and approval (human, 2026-11-02). The
 * body, as the user specified it (no TPI contract is in the repo: the property names and the
 * flat, unwrapped shape are UNVERIFIED against TPI):
 *
 *   { CompanyCode, SanctionNo, CustomerNo, CustomerName,
 *     Collateral: [{ LineNo, CollateralType, Security, ISIN, DematNumber, Quantity,
 *                    CollateralValue, TotalValue, LTV, MaxLoanAmount }] }
 *
 * Every value is the LAS application's as SAP holds it (sap-workspace.mjs applicationFromSap):
 *
 *   CompanyCode      the application's company code (ZFS_LAS_WEB_T001 CompanyCode)
 *   SanctionNo       its Sanction No (T001 SanctionNo), set by the checker's Approve. Never made
 *                    up: an application without one sends no SanctionNo (`sanctionNoOmitted`)
 *   CustomerNo       its customer, the SAP business partner (T001 CustomerCode), as SAP holds it
 *   CustomerName     T001 CustomerName
 *   LineNo           the line's number in ZFS_LAS_WEB_T003 (LineNum, its key with the Request Id),
 *                    TPI's key of the line too (human, 2026-11-16: "line_no which i am setting as a
 *                    primary key in the TPI and in the LAS T003 table"), so the same security
 *                    pledged again is a line of its own. "" for a line SAP has not numbered yet
 *   CollateralType   the line's product type, SAP's code (e.g. 23C), from the collateral master,
 *                    as T001 CollateralType holds it
 *   Security         the line's security class (ZFS_LAS_WEB_T003 Security)
 *   ISIN             the security's ISIN, from the collateral master (ZFS_SD_TRMSECCLASS)
 *   DematNumber      the demat account of the line (`dematOf`): the customer's Demat ID on its
 *                    request row (LasWebTP demat_id). T003 has no demat of its own, so every line
 *                    carries the customer's one
 *   Quantity         T003 Quantity
 *   CollateralValue  the market rate of one unit (`rateOf`), to the paisa
 *   TotalValue       Quantity × CollateralValue, to the paisa
 *   LTV              T003 LtvPct, in percent (60 = 60%)
 *   MaxLoanAmount    TotalValue × LTV ÷ 100, to the paisa
 *
 * Nothing else of the application (the Sanction Maker form's other fields) is sent. A field
 * missing is refused before anything is sent: a DomainError (422) naming every one.
 *
 * Pure: the integration (integrations/tpi-collateral.mjs) reads the demat and makes the call.
 */
import { DomainError } from "./errors.mjs";
import { round } from "./validation.mjs";
import { alphaIn } from "../../src/utils/sapNumber.js";

const text = (v) => String(v ?? "").trim();
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
/* A Sanction No SAP has not set: blank, or the zeros of an empty ALPHA field. */
const sanctionNoOf = (v) => (/^0*$/.test(text(v)) ? "" : text(v));

/* The header properties that must be there, and how a message names each. */
const HEADER = { CompanyCode: "company code", CustomerNo: "customer number", CustomerName: "customer name" };
/* A line's: present (text) or above zero (numbers). The demat number is not among them (human,
   2026-11-04: "the demat details are not necessary for further processing"): sent when SAP's
   customer table holds one, blank otherwise, never a refusal. */
const LINE = {
  CollateralType: "collateral type",
  Security: "security",
  ISIN: "ISIN",
  Quantity: "quantity",
  CollateralValue: "market rate",
  LTV: "LTV",
};
/* TPI requires each line's LineNo (human, 2026-11-17: refused "Collateral 1: LineNo is required"):
   SAP's line number (ZFS_LAS_WEB_T003 line_no, the service's LineNum, e.g. 10000034), which SAP
   gives a line only when it saves it. */
const NUMBERED = { LineNo: "line number (SAP has not numbered the line)" };
const missing = (v) => (typeof v === "number" ? !(v > 0) : v == null || !text(v));

/*
 * The body for application `p` (a proposal of the workspace). `dematOf(line)`: the line's demat
 * account; `rateOf(line)`: the market rate of one unit (default: the line's own collateral
 * value, T003 CollateralValue); `sanctionNo`: what SanctionNo carries instead of the
 * application's own (collateral pledging sends the SAP SrNo there: human, 2026-11-03, see
 * src/utils/pledging.js). Not checked: see tpiCollateralProblems.
 */
export function tpiCollateralBody(p, { dematOf = () => "", rateOf = (l) => l.unitValue, sanctionNo: given } = {}) {
  const sanctionNo = sanctionNoOf(given ?? p?.sanctionNo);
  return {
    CompanyCode: text(p?.companyCode),
    ...(sanctionNo && { SanctionNo: sanctionNo }),
    /* Always SAP's ten-digit business partner (0700000709), as the first pledge sent it from the
       application form: TPI compares CustomerNo as text, and a sanction read back from T001
       (CustomerCode 700000709) would otherwise be refused, 409 "SanctionNo … already exists for
       a different CompanyCode or CustomerNo" (human, 2026-11-13: added collateral refused). */
    CustomerNo: alphaIn(text(p?.partner)),
    CustomerName: text(p?.partnerDesc),
    Collateral: (p?.collateralLines || []).map((l) => {
      const quantity = num(l.quantity),
        rate = num(rateOf(l)),
        ltv = num(l.ltvPercent);
      const unit = rate == null ? null : round(rate);
      const total = quantity == null || unit == null ? null : round(quantity * unit);
      return {
        LineNo: text(l.lineNo),
        CollateralType: text(l.productType),
        Security: text(l.securityClass),
        ISIN: text(l.isin),
        DematNumber: text(dematOf(l)),
        Quantity: quantity,
        CollateralValue: unit,
        TotalValue: total,
        LTV: ltv,
        MaxLoanAmount: total == null || ltv == null ? null : round((total * ltv) / 100),
      };
    }),
  };
}

/* What the body lacks, one entry per place: "customer name", "collateral line 2 (400007): ISIN,
   demat number". Empty when it can be sent. `numbered: false` skips the line number, for the
   checks made before SAP has saved (and so numbered) the lines. */
export function tpiCollateralProblems(body, { numbered = true } = {}) {
  const out = [];
  const head = Object.entries(HEADER).filter(([k]) => missing(body?.[k])).map(([, label]) => label);
  if (head.length) out.push(head.join(", "));
  const lines = Array.isArray(body?.Collateral) ? body.Collateral : [];
  if (!lines.length) out.push("collateral lines (the application has none)");
  lines.forEach((l, i) => {
    const gaps = Object.entries(numbered ? { ...NUMBERED, ...LINE } : LINE).filter(([k]) => missing(l[k])).map(([, label]) => label);
    if (l.LTV > 100) gaps.push("LTV above 100%");
    if (gaps.length) out.push(`collateral line ${i + 1}${l.Security ? ` (${l.Security})` : ""}: ${gaps.join(", ")}`);
  });
  return out;
}

/*
 * The checked body: { body, sanctionNoOmitted }. A DomainError (422) naming everything missing
 * when it cannot be sent.
 */
export function buildTpiCollateralRequest(p, options = {}) {
  const body = tpiCollateralBody(p, options);
  const problems = tpiCollateralProblems(body, { numbered: options.numbered !== false });
  if (problems.length) {
    const e = new DomainError(`The collateral cannot be sent to TPI. Missing or zero: ${problems.join("; ")}.`, 422);
    e.missing = problems;
    throw e;
  }
  return { body, sanctionNoOmitted: !("SanctionNo" in body) };
}
