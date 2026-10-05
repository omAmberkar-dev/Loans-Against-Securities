/*
 * The collateral master as the screens that use it read it: Collateral Master
 * Maintenance (its product type pick list and table) and the loan application's
 * collateral lines (collateral type, security and LTV). Both go through the same two
 * endpoints, so they always show the same SAP data: there is no second list.
 */
import { getCollateralMaster, getProductTypes } from "../api/endpoints.js";

/* SAP's product types (ZFS_SD_TRMMASTER) as pick-list options; the code is submitted. */
export const productTypeOptions = () =>
  getProductTypes().then((r) =>
    r.records.map((p) => ({
      value: p.code,
      label: `${p.code} – ${p.name || p.entityLabel}`,
    })),
  );

/* The security classes, as the Collateral Master Maintenance table lists them. */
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

/* Why a security cannot be lent against: it has no LTV in the collateral master. The
   LTV is never assumed, so the line cannot be saved until one is set there. */
export const missingLtv = (r) =>
  r && r.ltvPercent == null
    ? `Security class ${r.securityClass} has no LTV in the LAS collateral table (ZFS_LAS_WEB_T002). Set its LTV in Collateral Master Maintenance first.`
    : "";
