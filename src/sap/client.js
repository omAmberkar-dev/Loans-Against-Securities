/*
 * How the LAS server reaches SAP (docs/SAP-CONNECTION-MODES.md): GET /api/sap-config,
 * { mode: "direct" | "bridge" | "relay", label }. For Settings only: the browser never calls SAP.
 */
import { request } from "../api/client.js";

let config = null;
/* An answer of another shape (an older server) is refused here, never half used. */
const checked = (c) => {
  if (!c || typeof c.mode !== "string") throw new Error("The LAS server did not describe its SAP connection (GET /api/sap-config).");
  return c;
};
export const loadSapConfig = ({ fresh = false } = {}) => {
  if (fresh || !config) config = request("/sap-config").then(checked).catch((e) => ((config = null), Promise.reject(e)));
  return config;
};
