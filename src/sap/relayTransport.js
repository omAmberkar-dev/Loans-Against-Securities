/*
 * The browser's way to SAP (human, 2026-11-12; docs/SAP-RELAY-ARCHITECTURE.md): `fetch` to the SAP
 * local relay on the user's laptop (http://localhost:3001), which forwards the same path to SAP and
 * returns SAP's answer unchanged. It is the transport of the shared client
 * (server/integrations/sap/sap-core.mjs): { send, cookies: false, missingTokenMessage }.
 *
 *   cookies   none: a browser cannot send or read another site's cookies; the relay keeps SAP's
 *             session per login itself
 *   CSRF      SAP's x-csrf-token is readable only when the relay lists it in
 *             Access-Control-Expose-Headers. A token fetch SAP answered without one readable makes
 *             every save refuse with that reason, rather than a save sent without its token
 *   errors    the relay not running, the VPN down: thrown with a code the client turns into words
 *             (relayUnreachable); never the SAP host
 */
export const RELAY_DOWN = "RELAY_UNREACHABLE";
export const RELAY_UPSTREAM = "RELAY_UPSTREAM";
export const RELAY_TIMEOUT = "RELAY_TIMEOUT";

/* Why a call through the relay never reached SAP, in words the user can act on. */
export function relayUnreachable(error, relayUrl = "http://localhost:3001") {
  if (error?.code === RELAY_TIMEOUT) return "SAP did not answer in time: the VPN may have dropped, or SAP is busy. Check the VPN and try again.";
  if (error?.code === RELAY_UPSTREAM)
    return `The SAP local relay is running but could not reach SAP: connect the company VPN (FortiVPN) and try again.`;
  return `The SAP local relay is not answering at ${relayUrl}: start sap-relay.exe on this laptop (with the VPN connected), keep its window open, and try again.`;
}

export const MISSING_TOKEN_MESSAGE =
  "SAP answered, but the SAP local relay does not let the browser read SAP's CSRF token (x-csrf-token is not in Access-Control-Expose-Headers), so nothing can be saved. Ask for the relay update (docs/SAP-RELAY-ARCHITECTURE.md §1).";

const isJson = (raw) => {
  try {
    JSON.parse(raw);
    return true;
  } catch {
    return false;
  }
};

export function createRelayTransport({ relayUrl = "http://localhost:3001", fetch = globalThis.fetch.bind(globalThis) } = {}) {
  let missingToken = "";
  async function send(url, { method, headers, body, timeoutMs = 30000 }) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(url, { method, headers, body, mode: "cors", credentials: "omit", cache: "no-store", signal: ctl.signal, ...(/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/i.test(url) ? { targetAddressSpace: "loopback" } : {}) });
    } catch (e) {
      // The browser's own words (e.g. "Failed to fetch"), so a blocked request can be told from a stopped relay.
      throw Object.assign(new Error(e?.name === "AbortError" ? `timed out after ${timeoutMs}ms` : `${e?.name || "Error"}: ${e?.message || "no answer"}`), {
        code: e?.name === "AbortError" ? RELAY_TIMEOUT : RELAY_DOWN,
      });
    } finally {
      clearTimeout(timer);
    }
    const raw = await res.text();
    const out = {};
    res.headers.forEach((v, k) => (out[k.toLowerCase()] = v));
    // The relay's own failure to reach SAP (not an OData answer): the VPN is down.
    if ((res.status === 502 || res.status === 504) && raw && !isJson(raw)) throw Object.assign(new Error(`relay answered ${res.status}`), { code: RELAY_UPSTREAM });
    if (String(headers?.["x-csrf-token"] || "").toLowerCase() === "fetch") {
      missingToken = res.status >= 200 && res.status < 300 && !out["x-csrf-token"] ? MISSING_TOKEN_MESSAGE : "";
    }
    return { status: res.status, headers: out, raw };
  }
  return { send, cookies: false, missingTokenMessage: () => missingToken };
}
