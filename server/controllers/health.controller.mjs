import { sendJson } from "../http/response.mjs";
import { sapConnection } from "../integrations/sap/connection.mjs";
import { inUserTab, loadServices, relayMode, sapRequest } from "../integrations/sap/client.mjs";
import { odataErrorMessage } from "../integrations/sap/sap-core.mjs";
import { sapService } from "../integrations/sap/customer.mjs";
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
    // Which server process answered, and since when: calls to a different pid or a small uptime show
    // several processes or a restart (the SAP tunnel's tabs live in one process's memory).
    process: { pid: process.pid, uptimeSeconds: Math.round(process.uptime()) },
  });
}

/* GET /api/sap/connection — whether SAP (behind the VPN) can be reached right now, for the
   screens' "VPN is down" banner (integrations/sap/connection.mjs). */
export async function sapConnectionStatus({ res }) {
  /* Relay mode: the check goes as every SAP call does, through the asking tab and its relay, with
     the technical user's login (human, 2026-11-13: the relay refuses a request without an
     Authorization header). One GET of the drawdown service's root: any answer of SAP's means the
     relay runs and SAP is reachable; the relay or the VPN failing comes back as 502. */
  if (relayMode()) {
    if (!inUserTab()) return sendJson(res, 200, { mode: "relay", configured: false, checkedBy: "browser" });
    let service;
    try {
      service = sapService("lasDrawdown");
    } catch (e) {
      return sendJson(res, 200, { mode: "relay", configured: false, reason: e.message });
    }
    const r = await sapRequest(service, "GET", "", "");
    if (![502, 503, 504].includes(r.status)) return sendJson(res, 200, { mode: "relay", reachable: true });
    const reason = odataErrorMessage(r.body, "SAP could not be reached through the relay.");
    return sendJson(res, 200, { mode: "relay", reachable: false, cause: /sap-relay.exe|relay is not answering/i.test(reason) ? "relay" : "vpn", reason });
  }
  return sendJson(res, 200, await sapConnection());
}
