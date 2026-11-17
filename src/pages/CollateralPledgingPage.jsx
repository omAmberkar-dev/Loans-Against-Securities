/*
 * Collateral pledging (human, 2026-11-03): the stage between the Sanction Maker and the Sanction
 * Checker. Every application waiting for the checker's approval, one row per collateral line,
 * with its pledging status in TPI. TPI is the store and TPI pledges: there is no approval here.
 * The Sanction Checker sees an application only once TPI holds every line Pledged.
 *
 * An approved sanction stays on the page while TPI holds lines for it (human, 2026-11-05: "why
 * can't I see the pledged and initiated"): its pledged collateral, and collateral added after
 * approval that TPI has Initiated or Pledged. The Stage column says which.
 *
 * Not the "Collateral & pledges" page (CollateralPage.jsx), which is the register of a
 * sanctioned facility's pledged securities.
 *
 * TPI's records come with the workspace (GET /api/state `pledging`, read beside SAP); Refresh
 * reads TPI again now. A line TPI holds shows TPI's own values; an application not yet sent shows
 * LAS's (SAP's) lines, and its preview the body Initiate Pledging would send.
 */
import React, { useEffect, useState } from "react";
import { ExternalLink, RefreshCw } from "lucide-react";
import { getPledgingPreview, getTpiTransfers, refreshPledging } from "../api/endpoints.js";
import { StatusBadge } from "../components/Badge.jsx";
import { Button } from "../components/Button.jsx";
import { Loader } from "../components/Loader.jsx";
import { Modal } from "../components/Modal.jsx";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { Tabs } from "../components/Tabs.jsx";
import { ExtraCollateral } from "./ApplicationsPage.jsx";
import { details, section } from "../modals/details/detailsGrid.jsx";
import { InitiatePledgingButton, PledgingBadge, mayInitiate, pledgingNote } from "../modals/details/pledging.jsx";
import { isApproved, pendingApproval } from "../modals/details/proposal.jsx";
import { CompanyCode } from "../components/SapName.jsx";
import { date, dateTime, isZero, num, pctText } from "../utils/format.js";
import { addedCollateral, keyOfApplication, keyOfRecord, lineStatusText, lineTone, pledgingOf } from "../utils/pledging.js";
import { alphaOut } from "../utils/sapNumber.js";

// None: the dash; 0: blank (human, 2026-11-03).
const qty = (v) => (v == null ? "—" : isZero(v) ? "" : Number(v).toLocaleString("en-IN", { maximumFractionDigits: 3 }));
const amount = (v) => (v == null ? "—" : num(v));
const pct = (v) => (v == null ? "—" : pctText(v));

/* A line of the TPI body (TPI's names) → the screen's. */
const bodyLine = (l) => ({
  collateralType: l.CollateralType,
  security: l.Security,
  isin: l.ISIN,
  dematNumber: l.DematNumber,
  quantity: l.Quantity,
  collateralValue: l.CollateralValue,
  totalValue: l.TotalValue,
  ltv: l.LTV,
  maxLoanAmount: l.MaxLoanAmount,
});
/* An application's own line (SAP's T003, as the workspace reads it) → the screen's. */
const lasLine = (l) => ({
  collateralType: l.productType,
  security: l.securityClass || l.securityId,
  isin: l.isin,
  dematNumber: "",
  quantity: l.quantity,
  collateralValue: l.unitValue,
  totalValue: l.value,
  ltv: l.ltvPercent,
  maxLoanAmount: l.maxLoanAmount,
});

/* One row per collateral line of each pending application, and of each approved sanction TPI
   holds lines for: TPI's line once TPI holds it. */
export function pledgingRows(proposals, pledging) {
  const listed = (p) => pendingApproval(p) || (isApproved(p) && pledgingOf(p, pledging).lines.length > 0);
  return proposals.filter(listed).flatMap((p) => {
    const view = pledgingOf(p, pledging);
    const lines = view.lines.length ? view.lines.map((l) => ({ ...l, fromTpi: true })) : (p.collateralLines || []).map(lasLine);
    const base = {
      p,
      view,
      companyCode: p.companyCode,
      srNo: alphaOut(p.sapSrNo || ""),
      sanctionNo: p.sanctionNo || "",
      customerNo: alphaOut(view.records[0]?.customerNo || p.partner || ""),
      customerName: view.records[0]?.customerName || p.partnerDesc || "",
      pledgingLabel: view.label,
      stage: pendingApproval(p) ? "Waiting for checker" : "Approved",
    };
    return (lines.length ? lines : [{}]).map((l, i) => ({ ...base, ...l, id: `${p.id}#${i}`, line: i + 1 }));
  });
}

/* TPI's records that match no LAS application (human, 2026-11-05: "the collateral list that is
   there in TPI"): pledged or initiated in TPI under a SanctionNo that is no Request Id LAS holds
   (entered in TPI itself, or an application LAS no longer lists). Shown as TPI holds them,
   read only. */
export function tpiOnlyRows(proposals, pledging) {
  if (pledging?.error) return [];
  const known = new Set(proposals.map(keyOfApplication).filter(Boolean));
  const seen = new Set();
  return (pledging?.records || []).flatMap((r) => {
    const key = keyOfRecord(r);
    if (known.has(key) || seen.has(key)) return [];
    seen.add(key);
    // TPI's own lines stand in for the application's, so its status reads as TPI's.
    const p = {
      id: `tpi:${key}`,
      companyCode: r.companyCode,
      sapSrNo: r.sanctionNo,
      collateralLines: (r.lines || []).map((l) => ({ securityClass: l.security, quantity: l.quantity })),
    };
    const view = pledgingOf(p, pledging);
    return view.lines.map((l, i) => ({
      p,
      view,
      tpiOnly: true,
      companyCode: r.companyCode,
      srNo: r.sanctionNo,
      sanctionNo: "",
      customerNo: alphaOut(r.customerNo || ""),
      customerName: r.customerName || "",
      pledgingLabel: view.label,
      stage: "Only in TPI",
      ...l,
      fromTpi: true,
      id: `${p.id}#${i}`,
      line: i + 1,
    }));
  });
}

/* A line's change of account holder (Sale of Securities), as TPI's transfer tables hold it: TPI's
   Transfer Ownership button on its Collateral pledging (NSDL) screen settles it (human, 2026-11-17). By the
   line's LineNo, else (TPI's list without LineNo) its security. */
const TRANSFER = { "03": ["Transfer requested", "amber"], "04": ["Ownership transferred", "green"], "07": ["Transfer rejected", "red"] };
const unpad = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");
export function transferOfLine(transfers, row) {
  for (const t of transfers?.records || []) {
    if (t.companyCode !== row.companyCode || unpad(t.sanctionNo) !== unpad(row.srNo)) continue;
    const l =
      t.lines.find((x) => row.lineNo && unpad(x.lineNo) === unpad(row.lineNo)) ||
      // Else by security: a row without LineNo, or an older pledge TPI numbered itself (not as T003).
      t.lines.find((x) => unpad(x.security) === unpad(row.security));
    if (l) return { ...l, saleReqNo: t.saleReqNo, tpiRef: t.tpiRef };
  }
  return null;
}

const COLS = [
  { key: "companyCode", label: "Company code" },
  { key: "srNo", label: "Application Ref (Request Id)", render: (r) => <b>{r.srNo || r.p.id}</b>, export: (r) => r.srNo || r.p.id },
  { key: "sanctionNo", label: "Sanction No", render: (r) => r.sanctionNo || "—" },
  { key: "stage", label: "Stage", render: (r) => <StatusBadge tone={r.stage === "Approved" ? "green" : r.tpiOnly ? "grey" : "amber"}>{r.stage}</StatusBadge> },
  { key: "customerNo", label: "Customer No" },
  { key: "customerName", label: "Customer name", render: (r) => <b>{r.customerName}</b> },
  { key: "collateralType", label: "Collateral type" },
  { key: "security", label: "Security" },
  { key: "isin", label: "ISIN" },
  { key: "dematNumber", label: "Demat number", render: (r) => r.dematNumber || "—" },
  { key: "quantity", label: "Quantity", render: (r) => qty(r.quantity) },
  { key: "collateralValue", label: "Collateral value (₹)", render: (r) => amount(r.collateralValue) },
  { key: "totalValue", label: "Total value (₹)", render: (r) => amount(r.totalValue) },
  { key: "ltv", label: "LTV (%)", render: (r) => pct(r.ltv) },
  { key: "maxLoanAmount", label: "Max loan amount (₹)", render: (r) => amount(r.maxLoanAmount) },
  // When TPI received the line (TPI's CreatedAt).
  { key: "createdAt", label: "Submission date", render: (r) => (r.createdAt ? dateTime(r.createdAt) : "—"), export: (r) => (r.createdAt ? dateTime(r.createdAt) : "") },
  {
    key: "status",
    label: "Line status",
    render: (r) => (r.fromTpi ? <StatusBadge tone={lineTone(r)}>{lineStatusText(r)}</StatusBadge> : "—"),
    export: (r) => (r.fromTpi ? lineStatusText(r) : ""),
  },
  { key: "pledgingLabel", label: "Pledging status", render: (r) => <PledgingBadge view={r.view} />, export: (r) => r.view.label },
  {
    key: "transfer",
    label: "Ownership transfer",
    render: (r) =>
      r.transfer ? (
        <span title={`Sale Request ${unpad(r.transfer.saleReqNo)}${r.transfer.tpiRef ? ` · ${r.transfer.tpiRef}` : ""}`}>
          <StatusBadge tone={TRANSFER[r.transfer.status]?.[1]}>{TRANSFER[r.transfer.status]?.[0] || r.transfer.status}</StatusBadge>{" "}
          <small className="muted">
            {num(r.transfer.transferredQuantity ?? r.transfer.transferQuantity)} · Sale {unpad(r.transfer.saleReqNo)}
          </small>
        </span>
      ) : (
        "—"
      ),
    export: (r) => (r.transfer ? `${TRANSFER[r.transfer.status]?.[0] || r.transfer.status} (Sale ${r.transfer.saleReqNo})` : ""),
  },
];

export function CollateralPledgingPage() {
  const { data, proposalRows, reload } = useWorkspace();
  // The Sanction page's Extra collateral, as a tab here too (human, 2026-11-16).
  const [view, setView] = useState("pledging");
  const added = addedCollateral(proposalRows, data.pledging);
  const [open, setOpen] = useState(null),
    [refreshing, setRefreshing] = useState(false),
    [failure, setFailure] = useState("");
  const pledging = data.pledging;
  // TPI's change-of-account-holder requests, beside each pledged line (Sale of Securities).
  const [transfers, setTransfers] = useState(null);
  useEffect(() => {
    getTpiTransfers().then(setTransfers, () => setTransfers(null));
  }, [pledging]);
  const rows = [...pledgingRows(data.proposals, pledging), ...tpiOnlyRows(data.proposals, pledging)].map((r) => ({ ...r, transfer: transferOfLine(transfers, r) }));
  async function refresh() {
    setRefreshing(true);
    setFailure("");
    try {
      await refreshPledging();
    } catch (e) {
      setFailure(e.message);
    }
    await reload();
    setRefreshing(false);
  }
  const counts = ["Not initiated", "Initiated", "Pledged", "Extra pledged"].map((label) => [label, new Set(rows.filter((r) => r.view.label === label).map((r) => r.p.id)).size]);
  return (
    <>
      <Tabs
        sub
        items={[
          ["pledging", "Collateral pledging"],
          ["extra", <>Extra collateral<span className="ra-count">{added.length}</span></>],
        ]}
        active={view}
        onSelect={setView}
      />
      {view === "extra" ? (
        <ExtraCollateral added={added} />
      ) : (
      <Panel
        title="Collateral pledging"
        subtitle={`Applications waiting for the Sanction Checker, approved sanctions TPI holds collateral for, and TPI's records LAS has no application for (Only in TPI), by collateral line, as TPI holds them. ${counts.map(([l, n]) => `${l}: ${n}`).join(" · ")}`}
        action={
          <Button secondary onClick={refresh} loading={refreshing} aria-busy={refreshing || undefined} tip="Read TPI's pledging records again now">
            <RefreshCw size={14} />
            {refreshing ? "Reading TPI…" : "Refresh"}
          </Button>
        }
      >
        {(failure || pledging?.error) && (
          <div className="error" role="alert">
            TPI's collateral pledging could not be read: {failure || pledging.error} No application shows as pledged, and the Sanction Checker
            cannot decide any until TPI answers.
          </div>
        )}
        {pledging?.truncated && (
          <p className="notice amber" role="note">
            TPI says its list is truncated: it may not include every record, so an application shown as Not initiated may already be in TPI.
          </p>
        )}
        <Table refresh={false}
          cols={COLS}
          rows={rows}
          name="Collateral pledging"
          filterKey="pledgingLabel"
          filters={["Not initiated", "Initiated", "Pledged", "Extra pledged"]}
          exportLabel
          onRow={(r) => !r.tpiOnly && setOpen(r.p.id)}
        />
        {pledging?.checkedAt && <p className="muted">TPI read at {dateTime(pledging.checkedAt)}.</p>}
      </Panel>
      )}
      {open && <PledgingPreview id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

/* The body Initiate Pledging would send, for an application TPI does not hold yet:
   { loading } → { body } | { error }. */
function useBodyPreview(p, wanted) {
  const [state, setState] = useState({ loading: wanted });
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    setState({ loading: true });
    getPledgingPreview({ companyCode: p.companyCode, srNo: p.sapSrNo }).then(
      (r) => live && setState({ body: r.body }),
      (e) => live && setState({ error: e.message }),
    );
    return () => {
      live = false;
    };
  }, [p.id, wanted]);
  return state;
}

const collateralCols = [
  { key: "collateralType", label: "Collateral type" },
  { key: "security", label: "Security" },
  { key: "isin", label: "ISIN" },
  { key: "dematNumber", label: "Demat number", render: (l) => l.dematNumber || "—" },
  { key: "quantity", label: "Quantity", render: (l) => qty(l.quantity) },
  {
    key: "status",
    label: "Pledging status",
    render: (l) => (l.status ? <StatusBadge tone={lineTone(l)}>{lineStatusText(l)}</StatusBadge> : "Not sent"),
    export: (l) => (l.status ? lineStatusText(l) : "Not sent"),
  },
];
const valuationCols = [
  { key: "security", label: "Security" },
  { key: "collateralValue", label: "Collateral value (₹)", render: (l) => amount(l.collateralValue) },
  { key: "totalValue", label: "Total value (₹)", render: (l) => amount(l.totalValue) },
  { key: "ltv", label: "LTV (%)", render: (l) => pct(l.ltv) },
  { key: "maxLoanAmount", label: "Max loan amount (₹)", render: (l) => amount(l.maxLoanAmount) },
];
const sum = (lines, k) => (lines.every((l) => l[k] != null) ? Math.round(lines.reduce((t, l) => t + l[k], 0) * 100) / 100 : null);

/* One application's pledging: grouped as the user asked (customer, sanction, collateral,
   valuation), TPI's values once TPI holds it. Read from the workspace each render, so an
   initiation or a Refresh shows at once. */
export function PledgingPreview({ id, onClose }) {
  const { proposal } = useWorkspace();
  const p = proposal(id);
  // Gone from the workspace (deleted, or no longer read): nothing to show.
  return p ? <PreviewOf p={p} onClose={onClose} /> : null;
}
function PreviewOf({ p, onClose }) {
  const { data, maker, setModal } = useWorkspace();
  const view = pledgingOf(p, data.pledging);
  const preview = useBodyPreview(p, view.code === "none");
  const lines = view.lines.length ? view.lines : preview.body ? preview.body.Collateral.map(bodyLine) : (p.collateralLines || []).map(lasLine);
  const rows = lines.map((l, i) => ({ ...l, id: `${l.id ?? i}-${l.security}` }));
  const record = view.records[0];
  return (
    <Modal
      wide="preview"
      art="collateral"
      title={`Collateral pledging · Request Id ${alphaOut(p.sapSrNo || "") || p.id}`}
      subtitle={[p.partnerDesc, p.companyCode && `Company code ${p.companyCode}`].filter(Boolean).join(" · ")}
      onClose={onClose}
    >
      <div className="modal-body record-body pledging-preview">
        {/* Customer and sanction side by side, the tables across both (human, 2026-11-03): the
            record pop-ups' layout, at the deal display's width (styles/uniform.css). */}
        <div className="detail-heading">
          <PledgingBadge view={view} />
          <span>{pledgingNote(view)}</span>
        </div>
        {details(
          [
            ["Customer No", alphaOut(record?.customerNo || p.partner || "")],
            ["Customer name", record?.customerName || p.partnerDesc],
            ["Company code", p.companyCode && <CompanyCode code={p.companyCode} />],
          ],
          "Customer information",
        )}
        {details(
          [
            ["Application Ref (Request Id)", alphaOut(p.sapSrNo || "") || p.id],
            // SAP's Sanction No exists only once the checker approves; TPI holds the Request Id in its place.
            ["Sanction No", p.sanctionNo || "Set at the Sanction Checker's approval"],
            ["Sent to TPI as SanctionNo", alphaOut(p.sapSrNo || "")],
            ["Raised", p.createdAt && `${date(p.createdAt)}${p.createdBy ? ` by ${p.createdBy}` : ""}`],
            ["Submitted to TPI", view.submittedAt && dateTime(view.submittedAt)],
            ["Pledged at", view.pledgedAt && dateTime(view.pledgedAt)],
          ],
          "Sanction information",
        )}
        {view.code === "none" && preview.loading && (
          <p className="ld-busy">
            <Loader label="Building the TPI request" /> Building the request from SAP…
          </p>
        )}
        {view.code === "none" && preview.error && (
          <div className="error" role="alert">
            {preview.error}
          </div>
        )}
        {section(
          view.lines.length ? "Collateral details (as TPI holds them)" : preview.body ? "Collateral details (as they would be sent)" : "Collateral details",
          <Table refresh={false} cols={collateralCols} rows={rows} name="Collateral details" plain />,
        )}
        {section(
          "Valuation details",
          <>
            <Table refresh={false} cols={valuationCols} rows={rows} name="Valuation details" plain />
            {details([
              ["Total value (₹)", sum(lines, "totalValue") != null && num(sum(lines, "totalValue")), "is-total"],
              ["Max loan amount (₹)", sum(lines, "maxLoanAmount") != null && num(sum(lines, "maxLoanAmount")), "is-total"],
            ])}
          </>,
        )}
      </div>
      <footer className="modal-foot">
        <Button secondary onClick={onClose}>
          Close
        </Button>
        <div className="button-row">
          <Button
            secondary
            onClick={() => {
              onClose();
              setModal({ type: "proposal", id: p.id });
            }}
          >
            <ExternalLink size={14} />
            Open application
          </Button>
          {maker && mayInitiate(view) && <InitiatePledgingButton p={p} />}
        </div>
      </footer>
    </Modal>
  );
}
