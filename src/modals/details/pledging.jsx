/*
 * Collateral pledging on an application (human, 2026-11-03): its status in TPI, TPI's lines, and
 * the maker's Initiate Pledging. TPI pledges (no approval in LAS); the Sanction Checker sees the
 * application only once TPI holds every line Pledged (src/utils/pledging.js).
 */
import React, { useRef, useState } from "react";
import { Info, Send } from "lucide-react";
import { initiatePledging } from "../../api/endpoints.js";
import { StatusBadge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { alphaOut } from "../../utils/sapNumber.js";
import { dateTime } from "../../utils/format.js";
import { pledgingOf } from "../../utils/pledging.js";

/* The application's pledging status as a pill: amber Initiated, green Pledged, grey Not initiated. */
export const PledgingBadge = ({ view }) => <StatusBadge tone={view.tone}>{view.label}</StatusBadge>;

/* Whether the maker may initiate: nothing in TPI under the application's key. */
export const mayInitiate = (view) => view.code === "none";

/* What a status means for the user, one line. */
export function pledgingNote(view) {
  if (view.code === "none")
    return view.incomplete
      ? "No TPI pledging record was found, but TPI's list is truncated, so it may be incomplete."
      : "Not initiated: the collateral has not been sent to TPI for pledging. The Sanction Checker does not see the application until it is pledged.";
  if (view.code === "initiated") return "Awaiting pledging: TPI has the collateral and has not pledged every line yet. The Sanction Checker sees the application once it has.";
  if (view.code === "pledged") return "Pledged in TPI: the application is with the Sanction Checker, who still decides the sanction.";
  if (view.code === "extra")
    return "Extra pledged: every collateral line of the application is pledged in TPI, and TPI holds more lines besides (for example collateral added later and rejected, which TPI cannot delete).";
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

/* A collateral line's TPI line: matched on the security class (TPI's `security`), as
   utils/pledging.js compares holdings. */
export const tpiLineOf = (view, line) =>
  view.lines.find((l) => String(l.security ?? "").trim().replace(/^0+(?=\d)/, "") === String(line.securityClass || line.securityId || "").trim().replace(/^0+(?=\d)/, ""));

/* The section heading, with a small info icon whose tooltip says when the application was submitted to TPI,
   pledged, and when TPI was last read (human, 2026-11-17). Without any of those, the heading alone. */
export function PledgingHeading({ p }) {
  const { data } = useWorkspace();
  const view = pledgingOf(p, data.pledging);
  const when = [
    view.submittedAt && `Submitted to TPI ${dateTime(view.submittedAt)}`,
    view.pledgedAt && `Pledged ${dateTime(view.pledgedAt)}`,
    data.pledging?.checkedAt && `TPI read ${dateTime(data.pledging.checkedAt)}`,
  ].filter(Boolean);
  return (
    <>
      Collateral &amp; Pledging (TPI)
      {when.length > 0 && (
        <span className="info-tip" tabIndex={0} role="img" aria-label={when.join(". ")} data-tip={when.join(" · ")}>
          <Info size={15} aria-hidden="true" />
        </span>
      )}
    </>
  );
}

/*
 * The pledging part of the application's merged "Collateral & Pledging (TPI)" section (human, 2026-11-09:
 * "merge and have a compact no scroll view"): a refusal of the first Initiate, and the maker's Initiate
 * Pledging. TPI's status and what it means are no longer narrated above the lines (human, 2026-11-17): each
 * line's own TPI status and demat number are columns of the collateral table (proposal.jsx).
 */
export function PledgingSummary({ p, error }) {
  const { data, maker } = useWorkspace();
  const view = pledgingOf(p, data.pledging);
  return (
    <>
      {error && (
        <div className="error" role="alert">
          The application is saved in SAP (Request Id {alphaOut(p.sapSrNo)}), but collateral pledging was not initiated: {error}
        </div>
      )}
      {maker && mayInitiate(view) && [10, 20, 30].includes(p.stage) && !p.returned && (
        <div className="button-row">
          <InitiatePledgingButton p={p} />
        </div>
      )}
    </>
  );
}
