/*
 * The app's SAP connection settings (human, 2026-11-12; docs/SAP-RELAY-ARCHITECTURE.md): signed in
 * to LAS, the tab reads GET /api/sap-config before the workspace is first read. The tab opens no
 * line to the backend (human, 2026-11-16: the /api/sap-tunnel/poll loop removed): the frontend makes
 * its SAP calls itself (src/local-api/), and the backend makes none through a tab.
 *
 *   useSapTunnel(user) → { cfg, ready }   ready once the settings are read (at once in server mode)
 */
import { useEffect, useState } from "react";
import { loadSapConfig } from "./client.js";

const SERVER_MODE = { mode: "server", relayUrl: "", transport: {}, services: {}, unknown: true };

export function useSapTunnel(user) {
  const [cfg, setCfg] = useState(null);
  const username = user?.username || "";
  useEffect(() => {
    if (!username) {
      setCfg(null);
      return;
    }
    let live = true;
    loadSapConfig({ fresh: true }).then(
      (c) => {
        if (live) setCfg(c);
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
