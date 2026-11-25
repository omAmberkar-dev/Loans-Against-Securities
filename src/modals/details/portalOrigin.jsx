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
import { details } from "./detailsGrid.jsx";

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
          // Pushback to Customer (portal-loan-pushback.mjs): where it is, and the last round's remarks.
          ["Correction status", o.pushback?.status],
          ["Returned to customer", o.pushback?.returnedAt ? `${when(o.pushback.returnedAt)} by ${o.pushback.returnedBy} (round ${o.pushback.round})` : ""],
          ["Remarks to customer", o.pushback?.remarks],
          ["Fields to correct", (o.pushback?.items || []).map((i) => (i.remark ? `${i.label}: ${i.remark}` : i.label)).join("; ")],
          ["Resubmitted by customer", o.pushback?.resubmittedAt ? when(o.pushback.resubmittedAt) : ""],
        ],
        "Portal application",
      )}
    </>
  );
}
