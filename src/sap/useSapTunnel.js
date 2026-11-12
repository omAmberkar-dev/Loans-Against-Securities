/*
 * The app's SAP connection (human, 2026-11-12; docs/SAP-RELAY-ARCHITECTURE.md): signed in to LAS,
 * the tab reads GET /api/sap-config and, in relay mode, opens its line (tunnel.js) before the
 * workspace is first read, so the server's first SAP calls have a tab to go through. Signed out, the
 * line is closed. The SAP login is the server's (.env): there is no SAP sign-in in the browser.
 *
 *   useSapTunnel(user) → { cfg, ready }   ready once the settings are read (at once in server mode)
 */
import { useEffect, useState } from "react";
import { loadSapConfig } from "./client.js";
import { startSapTunnel, stopSapTunnel } from "./tunnel.js";

const SERVER_MODE = { mode: "server", relayUrl: "", transport: {}, services: {}, unknown: true };

export function useSapTunnel(user) {
  const [cfg, setCfg] = useState(null);
  const username = user?.username || "";
  useEffect(() => {
    if (!username) {
      stopSapTunnel();
      setCfg(null);
      return;
    }
    let live = true;
    loadSapConfig({ fresh: true }).then(
      (c) => {
        if (!live) return;
        // Another LAS user in this browser: a new line, owned by them (the server checks it).
        stopSapTunnel();
        if (c.mode === "relay") startSapTunnel(c);
        setCfg(c);
      },
      // A server that does not describe the connection (an older one) works as before: server
      // mode. A relay-mode server always answers this, so no relay setup is skipped by it.
      () => live && setCfg(SERVER_MODE),
    );
    return () => {
      live = false;
    };
  }, [username]);
  return { cfg, ready: !!cfg };
}
