import { useEffect, useState } from "react";
import { askCustomerForDetails, getCustomerReadiness } from "../api/endpoints.js";
import { READINESS, listOf } from "../../server/services/customer-readiness-rules.mjs";

/*
 * The customer's Demat (before a sanction is created) or Bank details (before a drawdown is requested) as a form's gate
 * (human, 2026-11-23): while the customer's record lacks any of them, the form's button stays disabled, the missing fields
 * are named, and the customer's portal is asked for them. Only the record's own check counts: a customer with no record
 * in the customer table is not held back, and a check that fails does not block (the server refuses the save then).
 *
 *   gate = { kind: "demat" | "bank", partnerOf(values) }   the business partner the form is for, from its values
 *   useDetailsGate(gate, values) → { blocked, checking, missing, message, asked }
 */
const unpadded = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");

export function useDetailsGate(gate, values) {
  const kind = gate?.kind;
  const partner = gate ? unpadded(gate.partnerOf(values)) : "";
  const [state, setState] = useState({ partner: "", missing: [], checking: false, asked: false });

  useEffect(() => {
    if (!kind || !partner) {
      setState({ partner: "", missing: [], checking: false, asked: false });
      return undefined;
    }
    let live = true;
    setState({ partner, missing: [], checking: true, asked: false });
    getCustomerReadiness(partner, kind)
      .then((r) => {
        if (!live) return undefined;
        const missing = r.found ? r.missing : [];
        setState({ partner, missing, checking: false, asked: false });
        if (!missing.length) return undefined;
        // The portal is asked once for this customer's missing details; a failed ask still leaves the form blocked.
        return askCustomerForDetails(partner, kind)
          .then((a) => live && setState((s) => (s.partner === partner ? { ...s, asked: !!a.asked } : s)))
          .catch(() => {});
      })
      .catch(() => {
        if (live) setState({ partner, missing: [], checking: false, asked: false });
      });
    return () => {
      live = false;
    };
  }, [kind, partner]);

  const current = state.partner === partner;
  const missing = current ? state.missing : [];
  const checking = !!partner && (!current || state.checking);
  const blocked = !!kind && (checking || missing.length > 0);
  const title = kind ? READINESS[kind].title : "";
  const message = missing.length
    ? `${title} must be entered before ${READINESS[kind].before}: ${listOf(missing)} ${missing.length > 1 ? "are" : "is"} missing from the customer's record.`
    : "";
  return { blocked, checking, missing, message, asked: current && state.asked };
}
