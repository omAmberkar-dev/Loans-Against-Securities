import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { requireSapReachable, sapConnection } from "../integrations/sap/connection.mjs";
import { connectionMode, loadServices, sapLoginRefused } from "../integrations/sap/client.mjs";
import { urlConfigStatus } from "../integrations/url-config.mjs";
import { reloadUrlConfig } from "../integrations/sap/url-master.mjs";
import { saveAddress } from "../integrations/sap/url-address-save.mjs";
import { DomainError, can } from "../services/index.mjs";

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
  const answer = await sapConnection();
  // The addresses (SAP's URL master) not loaded yet: the screens say the connection is not established and when the
  // server tries again (url-config.mjs). No detail here: it goes to the log and to Settings (admins).
  const u = urlConfigStatus();
  const addresses = u.on && !u.loaded ? { loaded: false, retryInSeconds: u.retryInSeconds, attempts: u.attempts } : undefined;
  return sendJson(res, 200, addresses ? { ...answer, addresses } : answer);
}

/* GET /api/sap/url-config: where the addresses come from and what was read (no secret is in the table). */
export function urlConfigGet({ res }) {
  return sendJson(res, 200, urlConfigStatus());
}
/* POST /api/sap/url-config/save: an admin changes one address in SAP (only the address; the company and API name stay). */
export async function urlConfigSave({ req, res, user }) {
  if (!can(user, "settingsSave")) throw new DomainError("Only an admin can change an address.", 403);
  const b = (await readJsonBody(req)) || {};
  return sendJson(res, 200, await saveAddress(b, user.username));
}
/* POST /api/sap/url-config/reload: Reload addresses. An admin only (settings:maintain, like Settings). */
export async function urlConfigReload({ res, user }) {
  if (!can(user, "settingsSave")) throw new DomainError("Only an admin can reload the addresses.", 403);
  // Checked first: an unreachable SAP is named as VPN, SAP Bridge or relay, not as a missing address.
  await requireSapReachable();
  return sendJson(res, 200, await reloadUrlConfig());
}
