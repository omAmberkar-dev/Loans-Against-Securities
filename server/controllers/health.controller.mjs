import { sendJson } from "../http/response.mjs";
import { sapConnection } from "../integrations/sap/connection.mjs";
import { connectionMode, loadServices, sapLoginRefused } from "../integrations/sap/client.mjs";

const registryState = () => {
  try {
    loadServices();
    return "ok";
  } catch (e) {
    return e.message;
  }
};

/* GET /api/health — unauthenticated: the LAS server is up, and how it reaches SAP (SAP_CONNECTION_MODE:
   direct | bridge | relay). It checks nothing in SAP. */
export function health({ res }) {
  return sendJson(res, 200, {
    status: "ok",
    sap: connectionMode(),
    // Whether the SAP service registry loads (config/sap-services.json): "ok" or why not. Names no host.
    sapConfig: registryState(),
    // "ok", or why every SAP call is stopped (a refused login, until the server restarts).
    sapLogin: sapLoginRefused() || "ok",
  });
}

/* GET /api/sap/connection — whether SAP (behind the VPN) can be reached right now, for the screens'
   "VPN is down" banner. The connector in use checks it (integrations/sap/connection.mjs). */
export async function sapConnectionStatus({ res }) {
  return sendJson(res, 200, await sapConnection());
}
