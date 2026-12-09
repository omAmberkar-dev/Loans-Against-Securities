/*
 * GET /api/sap-config: how this LAS server reaches SAP, for Settings → SAP connection
 * (docs/SAP-CONNECTION-MODES.md). The browser never calls SAP, so it gets no service paths:
 *
 *   mode   SAP_CONNECTION_MODE: "direct" | "bridge" | "relay"
 *   label  the same in words
 *
 * Never sent: the SAP host or address, the technical user, the name of the password variable, the
 * password, the relay's address. Signed-in users only (routes/index.mjs); it reads config, never SAP.
 */
import { sendJson } from "../http/response.mjs";
import { sapConnector } from "../integrations/sap/client.mjs";

export function browserSapConfig(connector = sapConnector()) {
  const { mode, label } = connector.describe();
  return { mode, label };
}

export async function getSapConfig({ res }) {
  return sendJson(res, 200, browserSapConfig());
}
