/*
 * The collateral master as the screens that use it read it: Collateral Master
 * Maintenance (its product type pick list and table) and the loan application's
 * collateral lines (collateral type, security and LTV). Both go through the same two
 * endpoints, so they always show the same SAP data: there is no second list.
 */
import { getCollateralMaster, getFsdbTickers, getProductTypes, getSanctionCollateralTypes } from "../api/endpoints.js";

/* SAP's product types (ZFS_SD_TRMMASTER) as pick-list options; the code is submitted. */
export const productTypeOptions = () =>
  getProductTypes().then((r) =>
    r.records.map((p) => ({
      value: p.code,
      label: `${p.code} – ${p.label || p.name || p.entityLabel}`,
    })),
  );
/* The product types a new security class may take (human, 2026-10-28): only 23B Mutual
   Fund and 23C Equity, and only as SAP returns them; the server refuses any other. */
export const createProductTypeOptions = () =>
  getProductTypes().then((r) =>
    r.records.filter((p) => p.creatable).map((p) => ({ value: p.code, label: `${p.code} – ${p.label}` })),
  );

/* The security classes, as the Collateral Master Maintenance table lists them. */
/* The loan application's collateral types (human, 2026-10-28): only SAP's 23C "Collateral:
   Equity" shown as Equity and 23B "Collateral: Mutual Funds" shown as Mutual Fund, as on
   Collateral Master. Only those SAP returns are offered; the SAP code is what a line saves,
   and the server refuses any other (loan-application.mjs SANCTION_COLLATERAL_CODES). */
export const SANCTION_COLLATERAL_TYPES = [
  { code: "23C", label: "Equity" },
  { code: "23B", label: "Mutual Fund" },
];
/* A collateral product type with its description, wherever it is shown (human, 2026-10-29):
   "23C – Equity", "23B – Mutual Fund"; another code as SAP's description gives it, or alone. */
export const productTypeText = (code, description = "") => {
  const c = String(code ?? "").trim();
  const d = SANCTION_COLLATERAL_TYPES.find((t) => t.code === c)?.label || String(description ?? "").trim();
  return c && d ? `${c} – ${d}` : c || d;
};
/* The sanction form's Collateral type pick list shows the description alone (human,
   2026-11-11: "Equity", "Mutual Fund", never 23C / 23B); the SAP code is still the value a
   line saves and sends. */
export const sanctionCollateralTypeOptions = () =>
  getSanctionCollateralTypes().then((r) =>
    SANCTION_COLLATERAL_TYPES.filter((t) => r.records.some((p) => p.code === t.code)).map((t) => ({
      value: t.code,
      label: t.label,
    })),
  );
/* A new collateral line starts as Equity (human, 2026-11-11): SAP's code for it, from the list
   above. A line can still be changed to any other type SAP offers. */
export const DEFAULT_COLLATERAL_TYPE = SANCTION_COLLATERAL_TYPES.find((t) => t.label === "Equity").code;

export const collateralMasterRecords = () =>
  getCollateralMaster().then((r) => r.records);

/* The securities a loan application may list: bonds with their row in the LAS
   collateral table (ZFS_LAS_WEB_T002), whose LTV SAP holds (human, 2026-10-01). */
export const lendableRecords = () =>
  collateralMasterRecords().then((records) => records.filter((r) => r.lendable));

export const securityName = (r) => r.longName || r.shortName || "";
/* "200300 – Prime Industries 8.5% NCD 2029 – INE002A01018": class, name, ISIN. */
export const securityLabel = (r) =>
  [r.securityClass, securityName(r), r.isin].filter(Boolean).join(" – ");

/* The Security pick list's text (human, 2026-11-11): the name and its exchange ticker,
   "Zomato (NSE: ETERNAL)", never the ISIN or the security class (the line still keeps and
   sends both). Without a ticker from FSDB, the name alone; without a name, the class. */
export const securityOptionLabel = (r, ticker) => {
  const name = securityName(r) || r.securityClass;
  if (!ticker?.symbol) return name;
  return `${name} (${ticker.exchange ? `${ticker.exchange}: ` : ""}${ticker.symbol})`;
};
/* FSDB's tickers of the securities' ISINs, 100 at a time: Map ISIN → { symbol, exchange }.
   FSDB unavailable: an empty map, and the list shows names alone. */
export async function securityTickers(records) {
  const isins = [...new Set(records.map((r) => String(r.isin ?? "").trim().toUpperCase()).filter(Boolean))];
  const pages = [];
  for (let i = 0; i < isins.length; i += 100) pages.push(isins.slice(i, i + 100));
  try {
    const answers = await Promise.all(pages.map((p) => getFsdbTickers(p)));
    return new Map(answers.flatMap((a) => a.tickers || []).map((t) => [t.isin, t]));
  } catch {
    return new Map();
  }
}

/* Why a security cannot be lent against: it has no LTV in the collateral master. The
   LTV is never assumed, so the line cannot be saved until one is set there. */
export const missingLtv = (r) =>
  r && r.ltvPercent == null
    ? `Security class ${r.securityClass} has no LTV in the LAS collateral table. Set its LTV in Collateral Master Maintenance first.`
    : "";
