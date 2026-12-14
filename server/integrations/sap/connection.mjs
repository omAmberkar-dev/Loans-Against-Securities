/*
 * Is SAP reachable from here right now (human, 2026-10-28)? Asked of the connector in use
 * (SAP_CONNECTION_MODE, connectors/): direct opens one TCP connection to SAP's host, relay asks SAP
 * through the relay. The answer is kept for CACHE_MS, so many open screens still make one check.
 * The reason is the connector's own sentence (never the host or its IP).
 *
 *   sapConnection() → { mode, reachable, cause?, reason?, configured?, checkedAt }
 */
import { loadServices, sapConnector } from "./client.mjs";
import { DomainError } from "../../services/errors.mjs";

const CACHE_MS = 5000;
let last = null; // { at, mode, answer }
let pending = null;

/* The service the check goes to: the first one with a login, as before. */
const target = () => [...loadServices().values()].find((s) => s.base && !s.unavailable && !s.simulated) || null;

export async function sapConnection(now = Date.now()) {
  const connector = sapConnector();
  const mode = connector.mode;
  if (last && last.mode === mode && now - last.at < CACHE_MS) return last.answer;
  const service = target();
  if (!service) return { mode, reachable: false, configured: false, checkedAt: new Date(now).toISOString() };
  pending ??= connector.probe(service).then((answer) => {
    last = { at: Date.now(), mode, answer: { mode, ...answer, checkedAt: new Date().toISOString() } };
    pending = null;
    return last.answer;
  });
  return pending;
}

/*
 * Run when the user acts (sign-in, Reload addresses), never on page load. If SAP cannot be reached, the action
 * stops with the connector's own reason (VPN, SAP Bridge, relay, or a timeout), not a "not configured" message.
 * A service with no login at all (configured === false) is not blocked here: its own error says what is missing.
 */
export async function requireSapReachable(now = Date.now()) {
  const answer = await sapConnection(now);
  if (answer.reachable || answer.configured === false) return answer;
  throw new DomainError(answer.reason || "SAP cannot be reached right now. Check the VPN and try again.", 503);
}
