/*
 * Settings & integrations → SAP connection (docs/SAP-CONNECTION-MODES.md): how the LAS server reaches
 * SAP (SAP_CONNECTION_MODE: direct, bridge or relay), and a check that it can right now. Every SAP
 * call is the server's, with the SAP login only the server holds; this tab never calls SAP.
 */
import React, { useEffect, useState } from "react";
import { KeyRound, PlugZap } from "lucide-react";
import { Badge } from "../components/Badge.jsx";
import { Button } from "../components/Button.jsx";
import { Panel } from "../components/Panel.jsx";
import { getSapConnection } from "../api/endpoints.js";
import { loadSapConfig } from "./client.js";

const MODE_NAMES = { direct: "Direct", bridge: "SAP Bridge", relay: "SAP local relay" };

export function SapConnectionPanel({ className = "bento-wide" }) {
  const [cfg, setCfg] = useState(null);
  const [cfgError, setCfgError] = useState("");
  const [check, setCheck] = useState(null);
  useEffect(() => {
    loadSapConfig().then(setCfg, (e) => setCfgError(e.message || String(e)));
  }, []);
  const runCheck = async () => {
    try {
      const r = await getSapConnection();
      setCheck(r.reachable ? { ok: true, text: "SAP is reachable from the LAS server." } : { ok: false, text: r.reason || "SAP cannot be reached from the LAS server." });
    } catch (e) {
      setCheck({ ok: false, text: e.message || String(e) });
    }
  };
  return (
    <Panel className={className} title="SAP connection" subtitle="How LAS reaches SAP">
      {cfgError && (
        <p className="error" role="alert">
          The SAP connection settings could not be read: {cfgError}
        </p>
      )}
      {cfg && (
        <div className="sap-conn">
          <div className="sap-conn-tiles">
            <div className="sap-conn-tile">
              <span className="sap-conn-label">Mode</span>
              <strong>
                <Badge>{MODE_NAMES[cfg.mode] || cfg.mode}</Badge>
              </strong>
              {cfg.label && <small className="muted">{cfg.label}</small>}
            </div>
            <div className="sap-conn-tile">
              <span className="sap-conn-label">
                <KeyRound size={14} aria-hidden="true" /> SAP login
              </span>
              <strong>Technical user</strong>
              <small className="muted">Held in the LAS server's settings</small>
            </div>
          </div>
          <div className="sap-conn-actions">
            {check && (
              <small className={check.ok ? "sap-conn-ok" : "error"} role="status">
                {check.text}
              </small>
            )}
            <Button secondary small onClick={runCheck}>
              <PlugZap size={14} /> Check connection
            </Button>
          </div>
        </div>
      )}
    </Panel>
  );
}
