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

/* The Product Type pick list of a new application: the SAP code is the value sent. */
export const PRODUCT_TYPE_OPTIONS = PRODUCT_TYPES.map((p) => ({ value: p.loanType, label: `${p.label} (${p.loanType})` }));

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
