/*
 * A business partner number (a customer, an issuer) that opens SAP's display of the partner
 * (human, 2026-11-02), in the same frame as the Drawdown No and Facility No pop-ups. The
 * partner comes from GET /api/sap/customer-details (server/integrations/sap/bp-details.mjs,
 * API_BUSINESS_PARTNER): name, first address, GSTIN and email. Read only.
 */
import React, { useCallback, useEffect, useState } from "react";
import { AlertCircle, RefreshCw } from "lucide-react";
import { getCustomerDetails } from "../../../api/endpoints.js";
import { Button } from "../../../components/Button.jsx";
import { Loader } from "../../../components/Loader.jsx";
import { Modal } from "../../../components/Modal.jsx";
import { alphaOut } from "../../../utils/sapNumber.js";
import "./trmDeal.css";

const Row = ({ label, children }) => (
  <div className="ftr-row">
    <span>{label}</span>
    <span className="ftr-vals">
      <span className="ftr-val wide">{children || ""}</span>
    </span>
  </div>
);
const Box = ({ title, children }) => (
  <fieldset className="ftr-box">
    <legend>{title}</legend>
    {children}
  </fieldset>
);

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
    <Modal title={bp ? `Display Business Partner: ${bp.name || alphaOut(partner)}` : `Business Partner ${alphaOut(partner)}`} wide="compact" onClose={onClose}>
      <div className="modal-body">
        {loading && (
          <p className="td-muted td-loading">
            <Loader label="Loading from SAP" />
            Loading from SAP…
          </p>
        )}
        {error && (
          <div className="td-error" role="alert">
            <AlertCircle size={16} />
            <span>{error}</span>
            <Button secondary small onClick={load}>
              <RefreshCw size={14} />
              Retry
            </Button>
          </div>
        )}
        {bp && !loading && (
          <div className="ftr">
            <div className="ftr-head">
              <div>
                <Row label="Business Partner">{alphaOut(bp.partner)}</Row>
              </div>
              <div>
                <Row label="Name">{bp.name}</Row>
              </div>
            </div>
            <div className="ftr-panel">
              <div className="ftr-cols">
                <Box title="Standard Address">
                  <Row label="Street">{bp.address}</Row>
                  <Row label="City">{bp.city}</Row>
                  <Row label="Region">{bp.state}</Row>
                  <Row label="Postal Code">{bp.postalCode}</Row>
                  <Row label="Country">{bp.country}</Row>
                </Box>
                <div>
                  <Box title="Tax Numbers">
                    <Row label="GSTIN (IN3)">{bp.gstin}</Row>
                  </Box>
                  <Box title="Communication">
                    <Row label="Email">{bp.email}</Row>
                  </Box>
                </div>
              </div>
            </div>
          </div>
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
