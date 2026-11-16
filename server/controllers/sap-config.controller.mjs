/*
 * GET /api/sap-config: what the browser needs to reach SAP through the SAP local relay (human,
 * 2026-11-12; docs/SAP-RELAY-ARCHITECTURE.md), and nothing more:
 *
 *   relayUrl   .env SAP_RELAY_URL, else http://localhost:3001 (the relay on the user's laptop)
 *   mode       .env SAP_TRANSPORT: "relay" (the frontend makes every SAP call itself, through the
 *              relay; src/local-api/) or "server" (the default: straight to SAP)
 *   transport  the same per area, for the Settings screen
 *   services   each config/sap-services.json service: its key, the PATH of its base (the relay adds
 *              the SAP host itself), sap-client, timeout and defaults
 *
 * Never sent: the SAP host or address, the technical user, the name of the password variable, the
 * password. Signed-in users only (routes/index.mjs); it reads config, never SAP.
 */
import { sendJson } from "../http/response.mjs";
import { loadServices } from "../integrations/sap/client.mjs";

/* The areas that move one by one (the plan's phase 3), and "reads" (phase 2). */
export const SAP_AREAS = ["reads", "receipts", "allocation", "drawdowns", "prepayment", "invoicing", "sanctions", "customers"];

/* .env SAP_TRANSPORT → "relay" | "server". The tunnel moves every SAP call at once (the server's
   own code makes them, the browser only carries them), so there is one switch, not one per area. */
export const sapMode = (raw = process.env.SAP_TRANSPORT) => (String(raw ?? "").trim().toLowerCase() === "relay" ? "relay" : "server");
/* { [area]: mode } for every area, for the Settings screen. */
export function sapTransport(raw = process.env.SAP_TRANSPORT) {
  const mode = sapMode(raw);
  return Object.fromEntries(SAP_AREAS.map((a) => [a, mode]));
}

export const relayUrl = (raw = process.env.SAP_RELAY_URL) => {
  const url = String(raw ?? "").trim().replace(/\/+$/, "");
  return /^https?:\/\/[^/\s]+$/.test(url) ? url : "http://localhost:3001";
};

/* The registry as the browser may see it. */
export function browserSapConfig({ services = loadServices(), env = process.env } = {}) {
  return {
    relayUrl: relayUrl(env.SAP_RELAY_URL),
    mode: sapMode(env.SAP_TRANSPORT),
    transport: sapTransport(env.SAP_TRANSPORT),
    services: Object.fromEntries(
      [...services.values()].map((s) => [
        s.key,
        { key: s.key, path: new URL(s.base).pathname.replace(/\/+$/, ""), client: s.client, timeoutMs: s.timeoutMs, defaults: s.defaults ?? {} },
      ]),
    ),
  };
}

export async function getSapConfig({ res }) {
  return sendJson(res, 200, browserSapConfig());
}
