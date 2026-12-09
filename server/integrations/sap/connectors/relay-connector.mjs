/*
 * RelayConnector (SAP_CONNECTION_MODE=relay): the LAS backend runs on a VPN laptop beside the SAP
 * local relay (sap-relay.exe, SAP_RELAY_URL, default http://localhost:3001), which forwards the same
 * path and query to SAP and returns SAP's answer unchanged. Dev / fallback only (Q1); the browser no
 * longer talks to the relay.
 *
 * The relay adds no login: the backend's credentials travel with each call, as they always did.
 */
import { SapConnector } from "./sap-connector.mjs";
import { httpSend } from "./http-send.mjs";

export const DEFAULT_RELAY_URL = "http://localhost:3001";
/* Thrown codes, read by unreachable(). ECONNREFUSED and friends are Node's own. */
export const RELAY_UPSTREAM = "RELAY_UPSTREAM"; // the relay answered, but could not reach SAP (VPN down)

const isJson = (raw) => {
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
};

/** SAP_RELAY_URL as an origin ("http://host:port"), or the default; anything else is refused. */
export function relayUrlFrom(raw) {
  const url = String(raw ?? "").trim().replace(/\/+$/, "");
  if (!url) return DEFAULT_RELAY_URL;
  if (!/^https?:\/\/[^/\s]+$/.test(url)) throw new Error(`SAP_RELAY_URL must be an http(s) origin such as ${DEFAULT_RELAY_URL} (got "${url}").`);
  return url;
}

export class RelayConnector extends SapConnector {
  /** @param {{ relayUrl?: string, credentials?: import("./sap-credentials.mjs").SapCredentials }} [options] */
  constructor({ relayUrl = DEFAULT_RELAY_URL, ...rest } = {}) {
    super(rest);
    this.relayUrl = relayUrlFrom(relayUrl);
  }

  get mode() {
    return "relay";
  }

  /* One relay is shared by every request on this machine: a wrong password retried through it would
     lock the technical user, so a refused login stops every call until restart (as the old job relay). */
  get stopsOnRefusedLogin() {
    return true;
  }

  /* The service's full SAP address → the relay's: same path and query, the relay adds the SAP host. */
  async send(url, init) {
    const target = new URL(url);
    const res = await httpSend(this.relayUrl + target.pathname + target.search, init);
    // The relay's own failure to reach SAP is a 502/504 that is not an OData answer: the VPN is down.
    if ((res.status === 502 || res.status === 504) && res.raw && !isJson(res.raw)) {
      throw Object.assign(new Error(`relay answered ${res.status}`), { code: RELAY_UPSTREAM });
    }
    return res;
  }

  /* Why a call through the relay never reached SAP, in words the user can act on. */
  unreachable(error) {
    // TODO(human): map the failure to a sentence (see the Learn by Doing request).
    return super.unreachable(error);
  }

  /* One GET of the service's root through the relay, with the login (the relay refuses requests
     without one): any answer of SAP's means the relay runs and SAP is reachable. */
  async probe(service) {
    const headers = this.authorize(service, { accept: "application/json" });
    try {
      await this.send(`${service.base}/?sap-client=${encodeURIComponent(service.client)}`, { method: "GET", headers, rejectUnauthorized: service.rejectUnauthorized, timeoutMs: 5000 });
      return { reachable: true };
    } catch (error) {
      return { reachable: false, cause: error?.code === RELAY_UPSTREAM ? "vpn" : "relay", reason: this.unreachable(error) };
    }
  }

  describe() {
    return { mode: this.mode, label: "From the LAS server, through the SAP local relay beside it", relayUrl: this.relayUrl };
  }
}
