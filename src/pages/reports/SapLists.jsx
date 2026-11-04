/*
 * The list reports under Reports & audit (human, 2026-11-04): reports on the lists LAS already
 * reads from SAP, in the DPD report's layout (ListReport.jsx: criteria, KPI cards, a totalled,
 * exportable table). Their columns are the work screens' own, so a report never disagrees with
 * the screen it comes from, and nothing is copied or made up. Read-only: a row opens its
 * read-only detail; no maker or checker action is offered.
 *
 *   Sanction List     GET /api/sanctions (SAP's sanction records), Applications & sanctions'
 *                     columns; Approved by default, any status by the criteria.
 *   Collateral List   the collateral lines of the approved sanctions, one row per line, as SAP
 *                     holds them on the sanction (the sanction detail's Collateral columns).
 *   Drawdown List     GET /api/sap/drawdowns (SAP's LasDrawdown rows), the List of Drawdowns'
 *                     columns; each drawdown's detail opened read-only, for a checker too.
 */
import React, { useEffect, useMemo, useState } from "react";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { unpadded } from "../../forms/workflowForms.js";
import { compact, num } from "../../utils/format.js";
import { lasStatusLabel } from "../../utils/lasStatus.js";
import {
  SanctionDetail,
  collateralLineCols,
  isApprovedSanction,
  sanctionCols,
  useSanctions,
} from "../ApplicationsPage.jsx";
import { useApiDrawdowns } from "../loans/CheckerApprovalQueue.jsx";
import { drawdownTableCols } from "../loans/DrawdownList.jsx";
import { drawdownRows, loadProductTypes } from "../loans/loanService.js";
import { DealDialog } from "../loans/trm-deal/DealDialog.jsx";
import "../loans/loans.css";
import { ListReport } from "./ListReport.jsx";

const sumOf = (rows, of) => rows.reduce((t, r) => t + (Number(of(r)) || 0), 0);
const count = (n) => n.toLocaleString("en-IN");
// A KPI's money: the rupee figure in lakhs and crores as the Overview reads it; blank for none.
const rupees = (v) => (v ? compact(v) : "");
const distinct = (rows, of) => new Set(rows.map(of).filter(Boolean)).size;
/* When the rows were read: the time they last changed on this screen. */
const useReadAt = (rows) => useMemo(() => (rows ? new Date() : null), [rows]);
const partner = (code, name) => ({ code: unpadded(String(code || "")), name: name || "" });

/* ── Sanction List ─────────────────────────────────────────────────────────────────────── */

export function SanctionListReport() {
  const { data } = useWorkspace();
  const { result, error } = useSanctions(data);
  const [open, setOpen] = useState(null);
  const rows = result ? (result.records || []).map((r) => ({ ...r, statusText: lasStatusLabel(r.Status || "02") })) : null;
  const readAt = useReadAt(result);
  return (
    <>
      <ListReport
        title="Sanction List"
        description="Loan sanctions and their facility details as SAP holds them: limit, utilisation, dates and status."
        name="Sanction List"
        rows={rows}
        error={error}
        readAt={readAt}
        cols={sanctionCols}
        onRow={setOpen}
        dateLabel="Sanction date"
        dateOf={(r) => r.CreatedOn}
        companyOf={(r) => r.CompanyCode || ""}
        customerOf={(r) => partner(r.BusinessPartner, r.BusinessPartnerDescription)}
        picks={[{ key: "status", label: "Status", of: (r) => r.statusText, defaults: lasStatusLabel("02") }]}
        kpis={(rs) => {
          const ltv = rs.map((r) => Number(r.LtvPct)).filter((v) => v > 0);
          return [
            ["Sanctions", count(rs.length)],
            ["Total Sanctioned Amount", rupees(sumOf(rs, (r) => r.LimitAmount))],
            ["Total Utilised", rupees(sumOf(rs, (r) => r.UtilizedAmount))],
            ["Customers", count(distinct(rs, (r) => unpadded(String(r.BusinessPartner || ""))))],
            ["Average LTV", ltv.length ? `${(ltv.reduce((a, b) => a + b, 0) / ltv.length).toFixed(2)}%` : ""],
          ];
        }}
      />
      {open && <SanctionDetail s={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/* ── Collateral List ───────────────────────────────────────────────────────────────────── */

/* Each approved sanction's collateral lines, with the sanction they secure. Value is SAP's value
   of one unit (T003 CollateralValue); Total value is quantity × that. */
export const collateralListRows = (records) =>
  records.filter(isApprovedSanction).flatMap((s) =>
    (s.CollateralLines || []).map((l, i) => ({
      ...l,
      id: `${s.id || `${s.CompanyCode}/${s.SrNo}`}#${i + 1}`,
      SrNo: s.SrNo,
      SanctionNumber: s.SanctionNumber,
      CompanyCode: s.CompanyCode,
      BusinessPartner: s.BusinessPartner,
      BusinessPartnerDescription: s.BusinessPartnerDescription,
      CreatedOn: s.CreatedOn,
      TotalValue: l.Quantity == null || l.CollateralValue == null ? null : Math.round(l.Quantity * l.CollateralValue * 100) / 100,
      sanction: s,
    })),
  );
/* The sanction's own columns (Request Id, the link; Facility No; the partner), then the line's,
   with its total value after its unit value. */
const SANCTION_KEYS = ["SrNo", "SanctionNumber", "BusinessPartnerDescription", "BusinessPartner"];
const lineCols = collateralLineCols((l) => l.CompanyCode, true);
const at = lineCols.findIndex((c) => c.key === "CollateralValue") + 1;
const collateralCols = [
  ...SANCTION_KEYS.map((k) => sanctionCols.find((c) => c.key === k)),
  ...lineCols.slice(0, at),
  { key: "TotalValue", label: "Total value (₹)", total: true, render: (l) => (l.TotalValue == null ? "" : num(l.TotalValue)) },
  ...lineCols.slice(at),
];

export function CollateralListReport() {
  const { data } = useWorkspace();
  const { result, error } = useSanctions(data);
  const [open, setOpen] = useState(null);
  const rows = result ? collateralListRows(result.records || []) : null;
  const readAt = useReadAt(result);
  return (
    <>
      <ListReport
        title="Collateral List"
        description="Collateral pledged against each approved sanction, line by line, as SAP holds it."
        name="Collateral List"
        rows={rows}
        error={error}
        readAt={readAt}
        cols={collateralCols}
        onRow={(r) => setOpen(r.sanction)}
        dateLabel="Sanction date"
        dateOf={(r) => r.CreatedOn}
        companyOf={(r) => r.CompanyCode || ""}
        customerOf={(r) => partner(r.BusinessPartner, r.BusinessPartnerDescription)}
        picks={[{ key: "security", label: "Security class", of: (r) => String(r.Security || "") }]}
        kpis={(rs) => [
          ["Collateral Lines", count(rs.length)],
          ["Total Quantity", sumOf(rs, (r) => r.Quantity).toLocaleString("en-IN", { maximumFractionDigits: 3 })],
          ["Total Collateral Value", rupees(sumOf(rs, (r) => r.TotalValue))],
          ["Total Max Eligible Loan", rupees(sumOf(rs, (r) => r.MaxLoanAmount))],
          ["Distinct Securities", count(distinct(rs, (r) => r.Security))],
        ]}
      />
      {open && <SanctionDetail s={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/* ── Drawdown List ─────────────────────────────────────────────────────────────────────── */

const DRAWDOWN_STATUSES = ["Pending", "Approved", "Reversed", "Rejected"];

export function DrawdownListReport() {
  const { data, setModal } = useWorkspace();
  const drawdowns = useApiDrawdowns(data, true);
  const [deal, setDeal] = useState(null);
  // Each row's product description, from SAP's product types (the List of Drawdowns' own read).
  const [types, setTypes] = useState(null);
  useEffect(() => {
    loadProductTypes().then(
      (list) => setTypes(new Map(list.map((p) => [p.value, p.description]))),
      () => {},
    );
  }, []);
  const rows = drawdowns.loading
    ? null
    : drawdownRows(drawdowns.records).map((r) => ({ ...r, productDesc: r.productDesc || types?.get(r.productType) || "" }));
  const readAt = useReadAt(drawdowns.loading ? null : drawdowns.records);
  // The drawdown's detail, read-only for every role (DrawdownApproval.jsx readOnly; ModalHost view).
  const open = (r) => setModal({ type: "request", id: r.requestId || r.id, drawdown: r.record, view: true, readOnly: true });
  return (
    <>
      <ListReport
        title="Drawdown List"
        description="Loan disbursements as SAP numbers them: amount, facility, value date and status."
        name="Drawdown List"
        rows={rows}
        error={drawdowns.error}
        readAt={readAt}
        cols={drawdownTableCols({ onOpen: open, onDeal: setDeal })}
        dateLabel="Value date"
        dateOf={(r) => r.startDate}
        companyOf={(r) => r.companyCode || ""}
        customerOf={(r) => partner(r.bp, r.bpName)}
        picks={[{ key: "status", label: "Status", of: (r) => r.status || "" }]}
        kpis={(rs) => [
          ["Drawdowns", count(rs.length)],
          ["Total Drawdown Amount", rupees(sumOf(rs, (r) => r.amount))],
          ...DRAWDOWN_STATUSES.map((s) => [s, count(rs.filter((r) => r.status === s || (s === "Reversed" && r.status === "Returned")).length)]),
        ]}
        tableProps={{ initialSort: [{ col: "startDate", desc: true }], tableClassName: "ld-table" }}
      />
      {deal && <DealDialog key={`${deal.companyCode}/${deal.deal}`} target={deal} onClose={() => setDeal(null)} />}
    </>
  );
}
