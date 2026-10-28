import { sendJson } from "../http/response.mjs";
import { sapConnection } from "../integrations/sap/connection.mjs";

/* GET /api/health — unauthenticated. */
export function health({ res }) {
  return sendJson(res, 200, {
    status: "ok",
  });
}

/* GET /api/sap/connection — whether SAP (behind the VPN) can be reached right now, for the
   screens' "VPN is down" banner (integrations/sap/connection.mjs). */
export async function sapConnectionStatus({ res }) {
  return sendJson(res, 200, await sapConnection());
}
