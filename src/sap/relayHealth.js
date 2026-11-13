/*
 * Is SAP reachable through the SAP local relay (human, 2026-11-12: in relay mode the LAS server
 * never reaches SAP, so the "VPN is down" check is the browser's)? One GET of a service's root
 * through the relay, with NO login: any answer SAP gives (even its 401) means the relay is running
 * and SAP is reachable over the VPN. With no user named, the check can never count towards locking
 * the technical user.
 *
 *   { reachable: true } | { reachable: false, cause: "relay" | "vpn" | "timeout", reason }
 */
const TIMEOUT_MS = 5000;

export async function sapThroughRelay(cfg, fetchFn = globalThis.fetch.bind(globalThis)) {
  const s = cfg?.services?.lasDrawdown || Object.values(cfg?.services || {})[0];
  if (!cfg?.relayUrl || !s) return { reachable: true };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  let res;
  try {
    res = await fetchFn(`${cfg.relayUrl}${s.path}/?sap-client=${encodeURIComponent(s.client)}`, {
      method: "GET",
      mode: "cors",
      credentials: "omit",
      cache: "no-store",
      headers: { accept: "application/json" },
      signal: ctl.signal,
      ...(/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/i.test(cfg.relayUrl) ? { targetAddressSpace: "loopback" } : {}),
    });
  } catch (e) {
    if (e?.name === "AbortError")
      return { reachable: false, cause: "timeout", reason: "SAP did not answer through the relay in time: the VPN may have dropped, or SAP is busy." };
    return {
      reachable: false,
      cause: "relay",
      reason: `The SAP local relay is not answering at ${cfg.relayUrl}: start sap-relay.exe on this laptop and keep its window open.`,
    };
  } finally {
    clearTimeout(timer);
  }
  // The relay's own failure to reach SAP (not SAP's answer): the VPN is down.
  if (res.status === 502 || res.status === 504) {
    const text = await res.text().catch(() => "");
    let json = true;
    try {
      JSON.parse(text);
    } catch {
      json = false;
    }
    if (!json) return { reachable: false, cause: "vpn", reason: "The SAP local relay is running but cannot reach SAP: connect FortiVPN." };
  }
  return { reachable: true };
}
