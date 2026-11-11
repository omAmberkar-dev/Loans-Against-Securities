/*
 * The list reports under Reports & audit (human, 2026-11-04): reports on the lists LAS already
 * reads from SAP, in the DPD report's layout (ListReport.jsx: criteria, KPI cards, a totalled,
 * exportable table). Their columns are the work screens' own, so a report never disagrees with
 * the screen it comes from, and nothing is copied or made up. Read-only: a row opens its
 * read-only detail; no maker or checker action is offered.
 *
 *   Sanction List     GET /api/sanctions (SAP's sanction records), Applications & sanctions'
 *                     columns; Approved by default, any status by the criteria.
 *   Collateral List   GET /api/sap/collateral-master: the collateral master (ZFS_LAS_WEB_T002),
 *                     one row per security class, the Collateral Master screen's columns.
 *   Drawdown List     GET /api/sap/drawdowns (SAP's LasDrawdown rows), the List of Drawdowns'
 *                     columns; each drawdown's detail opened read-only, for a checker too.
 */
import React, { useEffect, useMemo, useState } from "react";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { collateralMasterRecords, productTypeText, securityName } from "../../forms/collateralMaster.js";
import { unpadded } from "../../forms/workflowForms.js";
import { compact, countText, date, num } from "../../utils/format.js";
import { lasStatusLabel } from "../../utils/lasStatus.js";
import {
  SanctionDetail,
  sanctionCols,
  useSanctions,
} from "../ApplicationsPage.jsx";
import { useApiDrawdowns } from "../loans/CheckerApprovalQueue.jsx";
import { drawdownTableCols } from "../loans/DrawdownList.jsx";
import { drawdownRows, loadProductTypes } from "../loans/loanService.js";
import { DealDialog } from "../loans/trm-deal/DealDialog.jsx";
import { PartnerLink } from "../loans/trm-deal/PartnerLink.jsx";
import "../loans/loans.css";
import { ListReport } from "./ListReport.jsx";

const sumOf = (rows, of) => rows.reduce((t, r) => t + (Number(of(r)) || 0), 0);
// A KPI's count, blank for none (utils/format.js countText).
const count = countText;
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

/*
 * The collateral master, ZFS_LAS_WEB_T002 (human, 2026-11-06: "we only want collaterals details
 * from T002"): one row per security class SAP keeps a T002 row for, as GET /api/sap/collateral-
 * master answers it (security-class.mjs readCollateralMaster), the Collateral Master screen's
 * columns, read-only. T002 has no company code, quantity, value or sanction: none is shown.
 */
const collateralCols = [
  { key: "securityClass", label: "Security class", render: (r) => <b>{r.securityClass}</b> },
  { key: "entityLabel", label: "Security type" },
  { key: "productType", label: "Product type", render: (r) => productTypeText(r.productType), export: (r) => productTypeText(r.productType) },
  { key: "longName", label: "Long name", wrap: true, render: (r) => <b>{securityName(r) || "—"}</b>, export: (r) => securityName(r) },
  { key: "issuerName", label: "Issuer", render: (r) => <b>{r.issuerName || "—"}</b> },
  // The issuer is an SAP business partner: its code opens SAP's display of it.
  { key: "issuer", label: "Issuer code", render: (r) => <PartnerLink partner={r.issuer} />, export: (r) => unpadded(String(r.issuer || "")) },
  { key: "issueStart", label: "Issue start", render: (r) => (r.issueStart ? date(r.issueStart) : ""), export: (r) => (r.issueStart ? date(r.issueStart) : "") },
  { key: "nominalValue", label: "Nominal value (₹)", render: (r) => num(r.nominalValue) },
  { key: "isin", label: "ISIN", render: (r) => r.isin || "—" },
  { key: "ltvPercent", label: "LTV (%)", numeric: true, render: (r) => (r.ltvPercent == null ? "—" : `${r.ltvPercent}%`) },
];
/* Lendable: SAP holds an LTV for the class, so a loan may be raised against it. */
export const LENDABLE = { yes: "Yes", no: "No (no LTV)" };

/* T002's classes: { records } once read, { error } when SAP could not give them. */
function useCollateralMaster() {
  const [state, setState] = useState({ records: null, error: "" });
  useEffect(() => {
    let current = true;
    collateralMasterRecords().then(
      (records) => current && setState({ records: Array.isArray(records) ? records : [], error: "" }),
      (e) => current && setState({ records: null, error: e.message }),
    );
    return () => {
      current = false;
    };
  }, []);
  return state;
}

export function CollateralListReport() {
  const { records, error } = useCollateralMaster();
  const readAt = useReadAt(records);
  return (
    <ListReport
      title="Collateral List"
      description="The collateral master as SAP holds it (ZFS_LAS_WEB_T002): each security class with its ISIN, issuer and LTV."
      name="Collateral List"
      rows={records}
      error={error}
      readAt={readAt}
      cols={collateralCols}
      dateLabel="Issue start"
      dateOf={(r) => r.issueStart}
      companyOf={null}
      customerLabel="Issuer"
      customerOf={(r) => partner(r.issuer, r.issuerName)}
      picks={[
        { key: "entity", label: "Security type", of: (r) => r.entityLabel || "" },
        { key: "productType", label: "Product type", of: (r) => productTypeText(r.productType) },
        { key: "lendable", label: "Lendable", of: (r) => (r.lendable ? LENDABLE.yes : LENDABLE.no) },
      ]}
      kpis={(rs) => {
        const ltv = rs.map((r) => r.ltvPercent).filter((v) => v != null);
        return [
          ["Security Classes", count(rs.length)],
          ["Lendable (with LTV)", count(rs.filter((r) => r.lendable).length)],
          ["Without LTV", count(rs.filter((r) => !r.lendable).length)],
          ["Issuers", count(distinct(rs, (r) => unpadded(String(r.issuer || ""))))],
          ["Average LTV", ltv.length ? `${(ltv.reduce((a, b) => a + Number(b), 0) / ltv.length).toFixed(2)}%` : ""],
        ];
      }}
    />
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
