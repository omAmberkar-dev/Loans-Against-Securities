/*
 * GET /api/sap-config: what the browser needs to reach SAP through the SAP local relay (human,
 * 2026-11-12; docs/SAP-RELAY-ARCHITECTURE.md), and nothing more:
 *
 *   relayUrl   .env SAP_RELAY_URL, else http://localhost:3001 (the relay on the user's laptop)
 *   mode       .env SAP_TRANSPORT: "relay" (every SAP call goes through the user's browser tab and
 *              the relay; integrations/sap/tunnel.mjs) or "server" (the default: straight to SAP)
 *   transport  the same per area, for the Settings screen
 *   services   each config/sap-services.json service: its key, the PATH of its base (the relay adds
 *              the SAP host itself), sap-client, timeout and defaults
 *
 * Never sent: the SAP host or address, the technical user, the name of the password variable, the
 * password. Signed-in users only (routes/index.mjs); it reads config, never SAP.
 */
import { sendJson } from "../http/response.mjs";
import { readJsonBody } from "../http/request.mjs";
import { loadServices } from "../integrations/sap/client.mjs";
import { REPLY_LIMIT, openTunnel, pollTunnel, tunnelReply } from "../integrations/sap/tunnel.mjs";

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

/* GET /api/sap-tunnel?tab=<id>: the tab's line to SAP (tunnel.mjs). Signed-in users only. */
export async function getSapTunnel({ req, res, url, user }) {
  openTunnel({ req, res, url, user });
}

/* GET /api/sap-tunnel/poll?tab=<id>: the tab's calls, long-polled (tunnel.mjs pollTunnel). */
export async function getSapTunnelPoll({ url, res, user }) {
  const r = await pollTunnel({ tabId: url.searchParams.get("tab"), user });
  if (r.status !== 200) return res.writeHead(r.status).end();
  return sendJson(res, 200, { calls: r.calls });
}

/* POST /api/sap-tunnel/reply: a tab's answer to one SAP call (up to 30 MB: a SAP read can be large). */
export async function postSapTunnelReply({ req, res, user }) {
  const b = await readJsonBody(req, REPLY_LIMIT);
  const r = await tunnelReply(user, b);
  res.writeHead(r.status).end();
}
