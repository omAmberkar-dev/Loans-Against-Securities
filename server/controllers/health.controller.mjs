import { sendJson } from "../http/response.mjs";
import { sapConnection } from "../integrations/sap/connection.mjs";
import { loadServices, relayMode } from "../integrations/sap/client.mjs";
import { tunnelLoginRefused } from "../integrations/sap/tunnel.mjs";

const registryState = () => {
  try {
    loadServices();
    return "ok";
  } catch (e) {
    return e.message;
  }
};

/* GET /api/health — unauthenticated: the LAS server is up, and how it reaches SAP ("relay": through
   the users' browsers and the SAP local relay; "server": straight). It checks nothing in SAP. */
export function health({ res }) {
  return sendJson(res, 200, {
    status: "ok",
    sap: relayMode() ? "relay" : "server",
    // Whether the SAP service registry loads (config/sap-services.json): "ok" or why not. Names no host.
    sapConfig: registryState(),
    // "ok", or why every SAP call is stopped (a refused login, until the server restarts).
    ...(relayMode() && { sapLogin: tunnelLoginRefused() || "ok" }),
  });
}

/* GET /api/sap/connection — whether SAP (behind the VPN) can be reached right now, for the
   screens' "VPN is down" banner (integrations/sap/connection.mjs). */
export async function sapConnectionStatus({ res }) {
  // Relay mode: this server never reaches SAP, not even to test a connection; each browser tab
  // checks through its relay (src/sap/relayHealth.js).
  if (relayMode()) return sendJson(res, 200, { mode: "relay", configured: false, checkedBy: "browser" });
  return sendJson(res, 200, await sapConnection());
}
