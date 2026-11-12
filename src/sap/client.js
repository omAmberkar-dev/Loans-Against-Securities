/*
 * The SAP connection settings the browser needs (human, 2026-11-12; docs/SAP-RELAY-ARCHITECTURE.md):
 * GET /api/sap-config, { relayUrl, mode: "relay" | "server", transport, services }. Paths only, never
 * the SAP host or a password. In relay mode this tab carries the server's SAP calls to the relay
 * (tunnel.js); the SAP login travels with each call from the server (.env).
 */
import { request } from "../api/client.js";

let config = null;
/* An answer of another shape (an older server) is refused here, never half used. */
const checked = (c) => {
  if (!c || typeof c.relayUrl !== "string" || !c.transport || typeof c.transport !== "object" || !c.services || typeof c.services !== "object")
    throw new Error("The LAS server did not describe the SAP connection (GET /api/sap-config).");
  return c;
};
export const loadSapConfig = ({ fresh = false } = {}) => {
  if (fresh || !config) config = request("/sap-config").then(checked).catch((e) => ((config = null), Promise.reject(e)));
  return config;
};
