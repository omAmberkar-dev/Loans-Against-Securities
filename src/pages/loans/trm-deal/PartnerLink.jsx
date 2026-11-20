/*
 * A business partner number (a customer, an issuer) that opens SAP's display of the partner
 * (human, 2026-11-02), in the same frame as the Drawdown No and Facility No pop-ups. The
 * partner comes from GET /api/sap/customer-details (server/integrations/sap/bp-details.mjs,
 * API_BUSINESS_PARTNER): name, first address, GSTIN and email. Read only.
 */
import React, { useCallback, useEffect, useState } from "react";
import { LoadNote } from "./LoadNote.jsx";
import { getCustomerDetails } from "../../../api/endpoints.js";
import { Button } from "../../../components/Button.jsx";
import { Loader } from "../../../components/Loader.jsx";
import { Modal } from "../../../components/Modal.jsx";
import { alphaOut } from "../../../utils/sapNumber.js";
import { details, strip } from "../../../modals/details/detailsGrid.jsx";

/** SAP's business partner `partner`, read only. */
export function PartnerDialog({ partner, onClose }) {
  const [bp, setBp] = useState(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    setBp(null);
    try {
      setBp(await getCustomerDetails(partner));
    } catch (failure) {
      setError(failure.message);
    } finally {
      setLoading(false);
    }
  }, [partner]);
  useEffect(() => {
    load();
  }, [load]);
  return (
    // The same frame and look as the Facility and Drawdown No pop-ups: a summary strip, then titled sections.
    <Modal title={bp ? `Display Business Partner: ${bp.name || alphaOut(partner)}` : `Business Partner ${alphaOut(partner)}`} wide="deal" onClose={onClose}>
      <div className="modal-body fac">
        {loading && (
          <p className="td-muted td-loading">
            <Loader label="Loading from SAP" />
            Loading from SAP…
          </p>
        )}
        {error && <LoadNote message={error} onRetry={load} />}
        {bp && !loading && (
          <>
            {strip([
              ["Business Partner", alphaOut(bp.partner), "lead"],
              ["Name", bp.name],
            ])}
            {details(
              [
                ["Street", bp.address],
                ["City", bp.city],
                ["Region", bp.state],
                ["Postal Code", bp.postalCode],
                ["Country", bp.country],
              ],
              "Standard Address",
            )}
            {details([["GSTIN (IN3)", bp.gstin]], "Tax Numbers")}
            {details([["Email", bp.email]], "Communication")}
          </>
        )}
      </div>
      <footer className="modal-foot">
        <Button secondary onClick={onClose}>
          Close
        </Button>
      </footer>
    </Modal>
  );
}

/* The partner number as a link to its display; without a number it reads `empty`. */
export function PartnerLink({ partner, empty = "—", children }) {
  const [open, setOpen] = useState(false);
  const shown = alphaOut(partner);
  if (!shown) return <>{empty}</>;
  return (
    <>
      <button
        type="button"
        className="table-link"
        aria-label={`Display SAP business partner ${shown}`}
        onClick={(e) => {
          // A row around it opens something else.
          e.stopPropagation();
          setOpen(true);
        }}
      >
        {children ?? shown}
      </button>
      {open && <PartnerDialog partner={String(partner).trim()} onClose={() => setOpen(false)} />}
    </>
  );
}
