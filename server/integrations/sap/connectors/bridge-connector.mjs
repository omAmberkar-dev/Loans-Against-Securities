/*
 * SAP_CONNECTION_MODE=bridge: SAP through SAP Bridge, the desktop app on a teammate's machine (docs/SAP-CONNECTION-MODES.md,
 * phase 2). The backend runs where it cannot reach SAP (App Service); the teammate's machine can (its VPN), keeps a
 * WebSocket open to the backend, and makes each SAP call LAS sends down it.
 *
 * The adapter over bridge/bridge-hub.mjs: which machine a call goes to is the hub's (the user's own bridge, or the
 * longest-connected one for work with no user); this class turns sap-core's send() into one bridge request and back.
 *
 * What differs from direct (the Bridge guide's table): TLS is the desktop app's (its "skip TLS verification" setting),
 * redirects are not followed, the body is buffered, and Set-Cookie arrives newline-joined (split back into the array
 * sap-core expects). SAP's session cookies are kept as in direct: every machine signs in as the same technical user.
 */
import { SapConnector } from "./sap-connector.mjs";
import { bridgeHub } from "./bridge/bridge-hub.mjs";
import { asBridgeError } from "./bridge/sapBridge.mjs";

const PROBE_TIMEOUT_MS = 8000;

/* The bridge's answer as sap-core reads a transport's: lower-case headers, set-cookie an array, the body as text. */
function asTransportAnswer({ status, headers, body }) {
  const lower = {};
  for (const [name, value] of Object.entries(headers || {})) {
    const key = name.toLowerCase();
    lower[key] = key === "set-cookie" ? String(value).split("\n").filter(Boolean) : String(value);
  }
  return { status, headers: lower, raw: body ? body.toString("utf8") : "" };
}

export class BridgeConnector extends SapConnector {
  /** @param {{ credentials?: import("./sap-credentials.mjs").SapCredentials, hub?: import("./bridge/bridge-hub.mjs").BridgeHub }} [options] */
  constructor({ credentials, hub = bridgeHub } = {}) {
    super({ credentials });
    this.hub = hub;
  }

  get mode() {
    return "bridge";
  }

  /* A refused login stops every call until restart, as through the relay: each retry from any teammate's
     machine counts towards SAP locking the technical user. */
  get stopsOnRefusedLogin() {
    return true;
  }

  async send(url, { method, headers, body, timeoutMs }) {
    const email = this.hub.target();
    const answer = await this.hub.registry.request(email, {
      method,
      url,
      headers,
      body: body === undefined ? undefined : Buffer.from(body),
      timeoutMs,
    });
    return asTransportAnswer(answer);
  }

  /* Why a call through SAP Bridge never reached SAP. Never the SAP host, and never whose machine it was:
     the answer can reach any signed-in user. */
  unreachable(error) {
    const bridge = asBridgeError(error);
    if (!bridge) return super.unreachable(error);
    switch (bridge.code) {
      case "bridge_user_missing":
      case "bridge_not_connected":
      case "no_bridge_connected":
        return bridge.message;
      case "bridge_disconnected":
        return "The SAP Bridge connection closed during the call. Reconnect SAP Bridge, refresh to check whether it was saved, then try again.";
      case "bridge_timeout":
      case "timeout":
        return "SAP did not answer in time through SAP Bridge. Check the VPN on the connected machine, refresh to check whether it was saved, then try again.";
      case "sap_unreachable":
        return "SAP Bridge is connected, but its machine cannot reach SAP. Connect the VPN on that machine and try again.";
      case "host_not_allowed":
        return "SAP Bridge refused the call: this SAP server is not in the app's allowed hosts. Add it under Manage apps in SAP Bridge.";
      case "method_not_allowed":
        return "SAP Bridge refused the call: it does not allow this kind of request.";
      default:
        return "The call through SAP Bridge did not complete. The detail is in the LAS server log.";
    }
  }

  /* Can SAP be reached through the bridge this caller would use? One GET of the service root, with the login. */
  async probe(service) {
    try {
      this.hub.target(); // no bridge for this caller: said as such, before any call
    } catch (error) {
      return { reachable: false, cause: "bridge", reason: this.unreachable(error) };
    }
    const headers = this.authorize(service, { accept: "application/json" });
    try {
      await this.send(`${service.base}/?sap-client=${encodeURIComponent(service.client)}`, { method: "GET", headers, timeoutMs: PROBE_TIMEOUT_MS });
      return { reachable: true };
    } catch (error) {
      return { reachable: false, cause: asBridgeError(error)?.code === "sap_unreachable" ? "vpn" : "bridge", reason: this.unreachable(error) };
    }
  }

  describe() {
    return { mode: this.mode, label: "From the LAS server, through SAP Bridge on a teammate's machine" };
  }
}
