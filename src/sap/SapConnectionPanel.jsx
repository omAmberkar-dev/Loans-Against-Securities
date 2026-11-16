/*
 * Settings & integrations → SAP connection (human, 2026-11-12; docs/SAP-RELAY-ARCHITECTURE.md): how
 * LAS reaches SAP. Relay mode: through this tab and the SAP local relay on this laptop, with the SAP
 * login the server holds (.env); server mode: straight from the LAS server.
 *
 *   Check relay   the relay's CORS preflight (OPTIONS): it reaches no SAP system and sends no login
 */
import React, { useEffect, useState } from "react";
import { KeyRound, Link2, PlugZap } from "lucide-react";
import { Badge } from "../components/Badge.jsx";
import { Button } from "../components/Button.jsx";
import { Panel } from "../components/Panel.jsx";
import { loadSapConfig } from "./client.js";

/* The relay answering its preflight: "ok", or why not. Nothing reaches SAP. */
export async function checkRelay(relayUrl, fetchFn = globalThis.fetch.bind(globalThis)) {
  try {
    const r = await fetchFn(`${relayUrl}/`, { method: "OPTIONS", mode: "cors", credentials: "omit", headers: { "Access-Control-Request-Method": "GET" } });
    return r.status < 500 ? { ok: true, text: `The relay is answering at ${relayUrl}.` } : { ok: false, text: `The relay at ${relayUrl} answered HTTP ${r.status}.` };
  } catch {
    return { ok: false, text: `Nothing is answering at ${relayUrl}: start sap-relay.exe on this laptop and keep its window open.` };
  }
}

export function SapConnectionPanel() {
  const [cfg, setCfg] = useState(null);
  const [cfgError, setCfgError] = useState("");
  const [relay, setRelay] = useState(null);
  useEffect(() => {
    loadSapConfig().then(setCfg, (e) => setCfgError(e.message || String(e)));
  }, []);
  const relayMode = cfg?.mode === "relay";
  return (
    <Panel className="bento-wide" title="SAP connection" subtitle="How LAS reaches SAP">
      {cfgError && (
        <p className="error" role="alert">
          The SAP connection settings could not be read: {cfgError}
        </p>
      )}
      {cfg && (
        <div className="sap-conn">
          <div className="sap-conn-row">
            <span>
              Mode <Badge>{relayMode ? "Through the SAP local relay" : "From the LAS server"}</Badge>
            </span>
            <span>
              <KeyRound size={15} aria-hidden="true" /> SAP login: the technical user in the LAS server's .env
            </span>
          </div>
          {relayMode && (
            <>
              <div className="sap-conn-row">
                <span>
                  <Link2 size={15} aria-hidden="true" /> Relay <code>{cfg.relayUrl}</code>
                </span>
                <Button secondary small onClick={async () => setRelay(await checkRelay(cfg.relayUrl))}>
                  <PlugZap size={14} /> Check relay
                </Button>
                {relay && (
                  <small className={relay.ok ? "sap-conn-ok" : "error"} role="status">
                    {relay.text}
                  </small>
                )}
              </div>
              <small className="muted">
                Keep sap-relay.exe running on this laptop with the VPN connected while you use LAS: every SAP call goes
                through it.
              </small>
            </>
          )}
        </div>
      )}
    </Panel>
  );
}
