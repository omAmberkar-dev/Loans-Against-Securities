/*
 * This tab's end of the SAP tunnel (human, 2026-11-12: "totally dependent on the relay";
 * server/integrations/sap/tunnel.mjs; docs/SAP-RELAY-ARCHITECTURE.md). In relay mode the LAS
 * server never reaches SAP: each SAP call its code makes for this tab arrives here, and this tab
 * sends it to SAP through the SAP local relay on this laptop, then hands the answer back. The call
 * comes with the SAP login the server uses (.env); nothing of it is kept here.
 *
 *   line     EventSource /api/sap-tunnel?tab=<TAB_ID> (it reconnects by itself)
 *   a call   { id, method, path, headers, body, timeoutMs }: only a SAP path (/sap/…) is taken,
 *            to the relay's address; anything else is refused
 *   answer   POST /api/sap-tunnel/reply { tab, id, status, headers, raw | error, missingToken }
 */
import { TAB_ID, TAB_HEADER } from "./tab.js";
import { apiCredentials, apiUrl } from "../api/base.js";
import { createRelayTransport } from "./relayTransport.js";

let source = null;
let transport = null;
let relayUrl = "";
const status = { connected: false, calls: 0, listeners: new Set() };
const notify = () => status.listeners.forEach((fn) => fn({ connected: status.connected, calls: status.calls }));
export const subscribeTunnel = (fn) => (status.listeners.add(fn), () => status.listeners.delete(fn));
export const tunnelState = () => ({ connected: status.connected, calls: status.calls });

const KEPT = ["content-type", "x-csrf-token", "etag", "location", "sap-messages", "sap-message"];
async function answer(body) {
  try {
    await fetch(apiUrl("/sap-tunnel/reply"), {
      method: "POST",
      credentials: apiCredentials,
      headers: { "Content-Type": "application/json", [TAB_HEADER]: TAB_ID },
      body: JSON.stringify({ tab: TAB_ID, ...body }),
    });
  } catch {
    // The server is gone: its call fails on its own timeout.
  }
}

async function carry(call) {
  status.calls++;
  notify();
  const { id, method, path, headers, body, timeoutMs } = call;
  try {
    if (typeof path !== "string" || !path.startsWith("/sap/")) return await answer({ id, error: { code: "REFUSED", message: "not a SAP path" } });
    const res = await transport.send(relayUrl + path, { method, headers, body, timeoutMs });
    const kept = {};
    for (const h of KEPT) if (res.headers[h]) kept[h] = res.headers[h];
    await answer({ id, status: res.status, headers: kept, raw: res.raw, missingToken: transport.missingTokenMessage() });
  } catch (e) {
    await answer({ id, error: { code: e?.code || "RELAY_UNREACHABLE", message: e?.message || "relay error" } });
  } finally {
    status.calls--;
    notify();
  }
}

/* Opens this tab's line (once); `cfg` is GET /api/sap-config's answer. */
export function startSapTunnel(cfg) {
  if (source) return;
  relayUrl = cfg.relayUrl;
  transport = createRelayTransport({ relayUrl });
  source = new EventSource(apiUrl(`/sap-tunnel?tab=${encodeURIComponent(TAB_ID)}`), { withCredentials: apiCredentials === "include" });
  source.addEventListener("open", () => ((status.connected = true), notify()));
  source.addEventListener("error", () => ((status.connected = false), notify()));
  source.addEventListener("sap", (e) => {
    let call;
    try {
      call = JSON.parse(e.data);
    } catch {
      return;
    }
    carry(call);
  });
}

export function stopSapTunnel() {
  source?.close();
  source = null;
  status.connected = false;
  notify();
}
