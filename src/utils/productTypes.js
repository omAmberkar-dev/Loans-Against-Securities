/*
 * LAS's loan products, from config/product-types.json (human, 2026-11-12: "Product Type
 * Configuration & Loan Application Enhancement"): Term Loan, Credit Line – Regular and Credit
 * Line – Tranche Based, each a configuration of the one loan workflow, not a module of its own.
 * Shared by the screens (the application form's Product Type, the drawdown form's repayment
 * types, the lists) and the server (the application and drawdown commands, the SAP mapping), so
 * the two read the same rules.
 *
 *   Term Loan                one drawdown; Bullet or EMI; the LAN is the Sanction No.
 *   Credit Line – Regular    many drawdowns; Bullet only; one LAN, the Sanction No., for all
 *   Credit Line – Tranche    many drawdowns; Bullet only; each drawdown's TRM deal is its own
 *                            LAN, linked to the Sanction No.
 *
 * The mapping is checked when this module loads: a product without its codes, or two products
 * sharing one, stops the application rather than mapping a sanction to the wrong product.
 */
import config from "../../config/product-types.json" with { type: "json" };

const text = (v) => String(v ?? "").trim();
const DRAWDOWN_RULES = ["single", "multiple"];
const LAN_SOURCES = ["sanction", "drawdown"];
const REPAYMENT_CODES = ["01", "02", "03", "04"];

/* The configured products, checked; throws naming what is wrong. */
export function checkProducts(list) {
  const problems = [];
  if (!Array.isArray(list) || !list.length) problems.push("no products are configured");
  const seen = new Map();
  const claim = (code, key, what) => {
    const k = text(code).toUpperCase();
    if (seen.has(k)) problems.push(`${what} "${code}" is used by both ${seen.get(k)} and ${key}`);
    else seen.set(k, key);
  };
  const ids = new Set();
  for (const p of list || []) {
    const key = text(p?.key) || "(no key)";
    if (!text(p?.key)) problems.push("a product has no key");
    if (!text(p?.label)) problems.push(`${key} has no label`);
    if (!/^[A-Z0-9]{1,3}$/.test(text(p?.loanType))) problems.push(`${key}'s loanType "${p?.loanType ?? ""}" is not a 1-3 character SAP code`);
    if (!/^[A-Z0-9]{1,3}$/.test(text(p?.drawdownProductType))) problems.push(`${key}'s drawdownProductType "${p?.drawdownProductType ?? ""}" is not a 1-3 character SAP code`);
    if (!text(p?.productId)) problems.push(`${key} has no productId`);
    else if (ids.has(p.productId)) problems.push(`productId ${p.productId} is used twice`);
    else ids.add(p.productId);
    if (!DRAWDOWN_RULES.includes(p?.drawdowns)) problems.push(`${key}'s drawdowns must be one of ${DRAWDOWN_RULES.join(", ")}`);
    if (!LAN_SOURCES.includes(p?.lan)) problems.push(`${key}'s lan must be one of ${LAN_SOURCES.join(", ")}`);
    if (!Array.isArray(p?.repaymentTypes) || !p.repaymentTypes.length || p.repaymentTypes.some((c) => !REPAYMENT_CODES.includes(c)))
      problems.push(`${key}'s repaymentTypes must list codes from ${REPAYMENT_CODES.join(", ")}`);
    claim(p?.loanType, key, "loanType");
    for (const legacy of p?.legacyLoanTypes || []) claim(legacy, key, "legacy loanType");
  }
  if (problems.length) throw new Error(`config/product-types.json: ${problems.join("; ")}.`);
  return list.map((p) => Object.freeze({ ...p, legacyLoanTypes: Object.freeze([...(p.legacyLoanTypes || [])]) }));
}

export const PRODUCT_TYPES = Object.freeze(checkProducts(config.products));

/* The Product Type pick list (codes shown): kept for reading older sanctions' codes. */
export const PRODUCT_TYPE_OPTIONS = PRODUCT_TYPES.map((p) => ({ value: p.loanType, label: `${p.label} (${p.loanType})` }));

/*
 * Where the Product Type is chosen (human, 2026-11-12): on each drawdown, not on the sanction.
 * The sanction row's LoanType stays LAS. Each drawdown's TRM product type is the picked
 * product's drawdownProductType (human, 2026-11-13): Term Loan 23A, Credit Line – Regular 23E,
 * Credit Line – Tranche Based 23F; 23A for a drawdown with no pick (an older client).
 */
export const SANCTION_LOAN_TYPE = "LAS";
export const DRAWDOWN_PRODUCT_TYPE_CODE = "23A";
export const drawdownProductTypeOf = (key) => productByKey(key)?.drawdownProductType || DRAWDOWN_PRODUCT_TYPE_CODE;
/* The product a drawdown's SAP product type names (23A Term Loan, 23E Regular, 23F Tranche): how a
   drawdown read back from SAP is known, as SAP keeps no product key of LAS's. */
export const productOfDrawdownType = (code) => PRODUCT_TYPES.find((p) => p.drawdownProductType === text(code).toUpperCase()) || null;
/* The drawdown form's Product Type pick list: Term Loan, Credit Line – Regular, Credit Line –
   Tranche Based; the value is the product's key (TERM_LOAN …), never sent to SAP. */
export const DRAWDOWN_PRODUCT_OPTIONS = PRODUCT_TYPES.map((p) => ({ value: p.key, label: p.label }));
export const productByKey = (key) => PRODUCT_TYPES.find((p) => p.key === text(key)) || null;
/* The product a code names as its own (20A / 20B / 20C), never by a legacy code: null for LAS. */
export const ownProduct = (code) => PRODUCT_TYPES.find((p) => p.loanType === text(code).toUpperCase()) || null;

/* The product a sanction's SAP LoanType names (a legacy code too); null for one LAS does not know. */
export function productOfLoanType(code) {
  const c = text(code).toUpperCase();
  return PRODUCT_TYPES.find((p) => p.loanType === c || p.legacyLoanTypes.some((l) => text(l).toUpperCase() === c)) || null;
}
export const productById = (id) => PRODUCT_TYPES.find((p) => p.productId === id) || null;
/* A sanction (a LAS application, or SAP's sanction row) → its product: by its LoanType when it
   has one, else by LAS's product id, else as a legacy (blank LoanType) Term Loan. */
export function productOf(sanction) {
  const code = text(sanction?.loanType ?? sanction?.LoanType);
  return (code && productOfLoanType(code)) || productById(sanction?.productId) || productOfLoanType("");
}
/* A sanction's product as the screens name it (2026-11-23): a sanction whose loan type is LAS (or blank) is shown as
   LAS, not as the Term Loan that legacy code is read as for drawdowns; a configured product (20A, 20B, 20C) shows its own
   label. `fallback` is used only for a sanction with some other loan type that LAS does not configure. */
export function sanctionProductName(s, fallback = "") {
  const code = text(s?.loanType ?? s?.LoanType).toUpperCase();
  if (!code || code === SANCTION_LOAN_TYPE) return SANCTION_LOAN_TYPE;
  return ownProduct(code)?.label || fallback || code;
}
/* "Credit Line – Regular (20A)", or the code as it is when LAS does not know it. */
export const productTypeLabel = (code) => {
  const p = productOfLoanType(code);
  return p ? `${p.label} (${p.loanType})` : text(code);
};

/* Whether a sanction of this product may take another drawdown, with `count` already made or
   awaiting approval; "" when it may, else why not. */
export function drawdownBlock(product, count) {
  if (!product) return "";
  if (product.drawdowns === "single" && count > 0) return `A ${product.label} permits one drawdown, and this sanction already has one.`;
  return "";
}

/*
 * The Product Type a sanction's drawdowns already carry (human, 2026-11-13: "once the first
 * Drawdown is created ... all subsequent Drawdown creation requests against the same
 * Sanction/Facility must automatically inherit ... the previously selected Product Type"): that
 * of its earlier drawdowns, rejected ones aside, as LAS's requests and SAP's LasDrawdown rows hold
 * it (terms.drawdownProduct; sap-workspace.mjs reads it from SAP's 23A / 23E / 23F). null while the
 * sanction has none, so its first drawdown's is picked. `except`: the id(s) of a drawdown being
 * corrected, which does not count for itself. The server refuses a drawdown of any other product
 * (commands/loans.mjs), and the drawdown forms fill this one in and offer no other.
 */
export function sanctionDrawdownProduct(requests, proposalId, except = []) {
  if (!proposalId) return null;
  const skip = new Set([except].flat().filter(Boolean));
  const earlier = (requests || []).filter((x) => x?.type === "Drawdown" && x.proposalId === proposalId && x.status !== "Rejected" && !skip.has(x.id));
  return productByKey(earlier.find((x) => x.terms?.drawdownProduct)?.terms?.drawdownProduct);
}

/* Whether a drawdown of this product may take the Principal Repayment Type `code`. */
export const repaymentAllowed = (product, code) => !product || product.repaymentTypes.includes(text(code));

/*
 * The Loan Account Number of a drawdown (human, 2026-11-12, SAP's numbers, no LAN field of
 * LAS's own): a Term Loan's and a Regular credit line's is the Sanction No., the same for every
 * drawdown; a Tranche credit line's is the drawdown's own TRM deal number ("" until the checker's
 * approval creates the deal), each linked to the Sanction No.
 */
export function lanOf(product, sanctionNo, drawdownDeal) {
  if (product?.lan === "drawdown") return text(drawdownDeal);
  return text(sanctionNo);
}
