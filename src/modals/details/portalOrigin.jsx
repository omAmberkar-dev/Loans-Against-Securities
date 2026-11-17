/*
 * An application a customer made on the Customer Onboarding portal (human, 2026-11-16): SAP's T001
 * row in the maker's queue like any other, its origin kept by LAS (GET /api/portal/loan-origins,
 * server/integrations/portal-loan-applications.mjs): the portal customer, when, and what they wrote
 * (purpose, the securities as they gave them, remarks). The maker completes the rest (loan type,
 * penal interest, collateral lines) and sends it to the checker as usual.
 */
import React, { useEffect, useState } from "react";
import { getPortalLoanOrigins } from "../../api/endpoints.js";
import { Badge } from "../../components/Badge.jsx";
import { localDate, money } from "../../utils/format.js";
import "../../styles/portalReview.css";
import { details, section } from "./detailsGrid.jsx";

/* { "<companyCode>/<SrNo>": origin }, read once per screen; {} until read or when it cannot be. */
export function usePortalOrigins() {
  const [origins, setOrigins] = useState({});
  useEffect(() => {
    let current = true;
    getPortalLoanOrigins()
      .then((r) => current && setOrigins(r?.origins || {}))
      .catch(() => {}); // Without it the applications still show, only without their portal source.
    return () => {
      current = false;
    };
  }, []);
  return origins;
}

/* The origin of a workspace application, or undefined. */
export const originOf = (origins, p) => (p ? origins[p.id] || origins[`${p.companyCode}/${p.sapSrNo}`] : undefined);

export const PortalBadge = () => <Badge tone="blue">Portal</Badge>;

/* The application list's columns with a Portal badge beside its Record source (tables/columns.jsx). */
export const withPortalBadge = (cols, origins) =>
  cols.map((c) =>
    c.key !== "source"
      ? c
      : {
          ...c,
          render: (r) => (originOf(origins, r) ? (<>{c.render ? c.render(r) : r.source} <PortalBadge /></>) : c.render ? c.render(r) : r.source),
          export: (r) => [c.export ? c.export(r) : r.source, originOf(origins, r) && "Portal"].filter(Boolean).join(" · "),
        },
  );

const when = (iso) => {
  const d = new Date(iso);
  return iso && !Number.isNaN(d.getTime()) ? localDate(d, true) : iso || "";
};
const cell = (v) => (v == null || v === "" ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));

/* The securities as the customer listed them ({ security_name, isin, quantity } from the portal's form). */
function Securities({ items }) {
  if (!items?.length) return <p className="muted">None given.</p>;
  return (
    <table className="prv-table" aria-label="Securities offered">
      <thead>
        <tr>
          <th>Security</th>
          <th>ISIN</th>
          <th>Quantity</th>
        </tr>
      </thead>
      <tbody>
        {items.map((s, i) =>
          s && typeof s === "object" ? (
            <tr key={i}>
              <td>{cell(s.security_name ?? s.name)}</td>
              <td>{cell(s.isin)}</td>
              <td>{cell(s.quantity)}</td>
            </tr>
          ) : (
            <tr key={i}>
              <td colSpan={3}>{cell(s)}</td>
            </tr>
          ),
        )}
      </tbody>
    </table>
  );
}

/* The application view's Source section, for the maker and the checker alike; nothing for one raised in LAS. */
export function PortalOriginSection({ p }) {
  const o = originOf(usePortalOrigins(), p);
  if (!o) return null;
  return (
    <>
      {details(
        [
          ["Source", "Applied through Portal"],
          ["Portal customer id", String(o.portalId ?? "")],
          ["Submitted", when(o.submittedAt)],
          ["Requested amount", o.requestedAmount == null ? "" : money(o.requestedAmount)],
          ["Tenure", o.tenureMonths ? `${o.tenureMonths} months` : ""],
          ["Purpose", o.purpose],
          ["Customer remarks", o.remarks],
        ],
        "Portal application",
      )}
      {section("Securities offered by the customer", <Securities items={o.collateral} />)}
    </>
  );
}
