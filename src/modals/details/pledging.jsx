/*
 * Collateral pledging on an application (human, 2026-11-03): its status in TPI, TPI's lines, and
 * the maker's Initiate Pledging. TPI pledges (no approval in LAS); the Sanction Checker sees the
 * application only once TPI holds every line Pledged (src/utils/pledging.js).
 */
import React, { useRef, useState } from "react";
import { Send } from "lucide-react";
import { initiatePledging } from "../../api/endpoints.js";
import { StatusBadge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Table } from "../../components/Table.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { alphaOut } from "../../utils/sapNumber.js";
import { dateTime, isZero, num, pctText } from "../../utils/format.js";
import { lineStatusText, lineTone, pledgingOf } from "../../utils/pledging.js";
import { details, section } from "./detailsGrid.jsx";

/* The application's pledging status as a pill: amber Initiated, green Pledged, grey Not initiated. */
export const PledgingBadge = ({ view }) => <StatusBadge tone={view.tone}>{view.label}</StatusBadge>;

/* Whether the maker may initiate: nothing in TPI under the application's key. */
export const mayInitiate = (view) => view.code === "none";

/* TPI's collateral lines, as TPI holds them. */
export const tpiLineCols = [
  { key: "collateralType", label: "Collateral type" },
  { key: "security", label: "Security" },
  { key: "isin", label: "ISIN" },
  { key: "dematNumber", label: "Demat number" },
  { key: "quantity", label: "Quantity", render: (l) => (l.quantity == null ? "—" : isZero(l.quantity) ? "" : l.quantity.toLocaleString("en-IN", { maximumFractionDigits: 3 })) },
  { key: "collateralValue", label: "Collateral value (₹)", render: (l) => (l.collateralValue == null ? "—" : num(l.collateralValue)) },
  { key: "totalValue", label: "Total value (₹)", render: (l) => (l.totalValue == null ? "—" : num(l.totalValue)) },
  { key: "ltv", label: "LTV (%)", render: (l) => (l.ltv == null ? "—" : pctText(l.ltv)) },
  { key: "maxLoanAmount", label: "Max loan (₹)", render: (l) => (l.maxLoanAmount == null ? "—" : num(l.maxLoanAmount)) },
  { key: "status", label: "Pledging status", render: (l) => <StatusBadge tone={lineTone(l)}>{lineStatusText(l)}</StatusBadge>, export: lineStatusText },
  { key: "updatedAt", label: "Updated", render: (l) => dateTime(l.updatedAt || l.createdAt), export: (l) => dateTime(l.updatedAt || l.createdAt) },
];

/* What a status means for the user, one line. */
export function pledgingNote(view) {
  if (view.code === "none")
    return view.incomplete
      ? "No TPI pledging record was found, but TPI's list is truncated, so it may be incomplete."
      : "Not initiated: the collateral has not been sent to TPI for pledging. The Sanction Checker does not see the application until it is pledged.";
  if (view.code === "initiated") return "Awaiting pledging: TPI has the collateral and has not pledged every line yet. The Sanction Checker sees the application once it has.";
  if (view.code === "pledged") return "Pledged in TPI: the application is with the Sanction Checker, who still decides the sanction.";
  if (view.code === "changed")
    return "The application's securities or quantities are no longer the ones TPI pledged, so it is not with the Sanction Checker. TPI has no way yet to replace a pledging record: ask TPI to correct it.";
  if (view.code === "unavailable") return `TPI's pledging status could not be read: ${view.message}`;
  return `TPI holds the collateral as "${view.label}", a status LAS does not expect, so it is not treated as pledged.`;
}

/*
 * Initiate Pledging: the server builds the body from SAP again and sends it to TPI (POST
 * /api/pledging/initiate), refusing a second record. Disabled from the first click until TPI has
 * answered; the outcome shows in place, then the workspace is read again.
 */
export function InitiatePledgingButton({ p, onDone }) {
  const { reload, setModal, setNotice } = useWorkspace();
  const [busy, setBusy] = useState(false),
    [failure, setFailure] = useState("");
  const going = useRef(false);
  async function go() {
    if (going.current) return;
    going.current = true;
    setBusy(true);
    setFailure("");
    try {
      const r = await initiatePledging({ companyCode: p.companyCode, srNo: p.sapSrNo });
      await reload();
      setNotice(r.message);
      // Sent, but not seen in TPI's list again: said in red, not folded into the success.
      if (r.warning) setModal({ type: "result", tone: "error", title: "Initiated, with a problem", lines: [r.message, r.warning] });
      onDone?.(r);
    } catch (e) {
      // Nothing was initiated: the button stays, with TPI's (or LAS's) reason above it.
      setFailure(e.message);
      await reload();
    } finally {
      going.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      {failure && (
        <div className="error" role="alert">
          Pledging was not initiated: {failure}
        </div>
      )}
      <Button loading={busy} aria-busy={busy || undefined} onClick={go}>
        <Send size={14} />
        {busy ? "Sending to TPI…" : "Initiate Pledging"}
      </Button>
    </>
  );
}

/* The pledging section of an application's preview (maker and checker alike). */
export function PledgingSection({ p, error }) {
  const { data, maker } = useWorkspace();
  const view = pledgingOf(p, data.pledging);
  return section(
    "Collateral pledging (TPI)",
    <>
      <div className="detail-heading">
        <PledgingBadge view={view} />
        <span>{pledgingNote(view)}</span>
      </div>
      {error && (
        <div className="error" role="alert">
          The application is saved in SAP (Request Id {alphaOut(p.sapSrNo)}), but collateral pledging was not initiated: {error}
        </div>
      )}
      {view.lines.length > 0 && (
        <Table cols={tpiLineCols} rows={view.lines.map((l, i) => ({ ...l, id: `${l.id ?? i}-${l.security}` }))} name="TPI pledging lines" plain />
      )}
      {details([
        ["Submitted to TPI", view.submittedAt && dateTime(view.submittedAt)],
        ["Pledged at", view.pledgedAt && dateTime(view.pledgedAt)],
        ["TPI read at", data.pledging?.checkedAt && dateTime(data.pledging.checkedAt)],
      ])}
      {maker && mayInitiate(view) && [10, 20, 30].includes(p.stage) && !p.returned && (
        <div className="button-row">
          <InitiatePledgingButton p={p} />
        </div>
      )}
    </>,
  );
}
