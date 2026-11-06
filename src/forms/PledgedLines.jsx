/*
 * The collateral already pledged on an approved sanction, read only, inside the Add collateral form
 * (human, 2026-11-04: the whole sanction is shown, only the collateral to add can be changed). One
 * row per T003 line, with the purchase deal the checker's approval recorded on it.
 */
import React from "react";
import { Table } from "../components/Table.jsx";
import { DealLink } from "../pages/loans/trm-deal/DealLink.jsx";
import { num, pctText } from "../utils/format.js";
import { FeeSummary } from "./FeeCharges.jsx";
import { productTypeText } from "./collateralMaster.js";

const amount = (v) => (v == null ? "—" : num(v));

export function PledgedLines({ lines = [], companyCode }) {
  if (!lines.length) return <p className="panel-note">No collateral is pledged on this sanction yet.</p>;
  return (
    <Table
      name="Collateral pledged on the sanction"
      plain
      showSearch={false}
      rows={lines.map((l) => ({ ...l, id: l.securityId || l.securityClass }))}
      cols={[
        { key: "productType", label: "Collateral type", render: (r) => productTypeText(r.productType), export: (r) => productTypeText(r.productType) },
        { key: "name", label: "Security", render: (r) => <b>{r.name}</b> },
        { key: "securityClass", label: "Security class" },
        { key: "isin", label: "ISIN" },
        { key: "quantity", label: "Quantity", render: (r) => num(r.quantity) },
        { key: "unitValue", label: "Collateral value (₹)", total: false, render: (r) => amount(r.unitValue) },
        { key: "value", label: "Total value (₹)", render: (r) => amount(r.value) },
        { key: "ltvPercent", label: "LTV (%)", total: false, render: (r) => (r.ltvPercent == null ? "—" : pctText(r.ltvPercent)) },
        { key: "maxLoanAmount", label: "Max loan (₹)", render: (r) => amount(r.maxLoanAmount) },
        {
          key: "transaction",
          label: "Purchase Transaction No.",
          keep: true,
          render: (r) => <DealLink number={r.transaction} companyCode={companyCode} />,
        },
      ]}
    />
  );
}

/* The sanction's Fees & Charges, read only, in the same form. */
export function SanctionFees({ fees = [], startDate }) {
  return fees.length ? <FeeSummary fees={fees} postedOn="the facility" highlightTotals defaultDate={startDate} /> : <p className="panel-note">No fees or charges on this sanction.</p>;
}
