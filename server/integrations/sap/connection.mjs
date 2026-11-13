/*
 * Is SAP reachable from here (human, 2026-10-28)? SAP sits behind the FortiVPN, so a dropped
 * VPN is a SAP host that does not resolve or will not open a connection. One TCP connect to
 * the SAP host of the business partner service, no login and no OData call, so the screens
 * can ask every few seconds; the answer is kept for CACHE_MS, so many open screens still
 * make one connect. The reason is client.mjs's own sentence (never the host or its IP).
 */
import { connect } from "node:net";
import { relayMode } from "./client.mjs";
import { loadServices, unreachableReason } from "./client.mjs";

const TIMEOUT_MS = 4000;
const CACHE_MS = 5000;
let last = null; // { at, answer }
let pending = null;
let where; // the SAP host and port, read once from config/sap-services.json

function target() {
  if (where !== undefined) return where;
  const service = [...loadServices().values()].find((s) => s.base && !s.unavailable);
  if (!service) return (where = null);
  const url = new URL(service.base);
  return (where = { host: url.hostname, port: Number(url.port) || (url.protocol === "https:" ? 443 : 80) });
}

function probe({ host, port }) {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (answer) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(TIMEOUT_MS, () => done({ reachable: false, reason: unreachableReason({ code: "ETIMEDOUT" }) }));
    socket.once("connect", () => done({ reachable: true }));
    socket.once("error", (e) => done({ reachable: false, reason: unreachableReason(e) || "No connection to the SAP server could be opened." }));
  });
}

/* { reachable, reason?, checkedAt }; `configured: false` when SAP is not set up at all. */
export async function sapConnection(now = Date.now()) {
  /* Relay mode: the server never reaches SAP, not even to test a connection (human, 2026-11-13:
     on Azure this probe could not resolve SAP's name, so /api/state answered an empty "VPN not
     connected" workspace while the relay was working). Reachability is the tab's: its SAP calls
     say it themselves, and the VPN bar asks through the relay (health.controller.mjs). */
  if (relayMode()) return { reachable: true, mode: "relay", checkedBy: "browser", checkedAt: new Date(now).toISOString() };
  if (last && now - last.at < CACHE_MS) return last.answer;
  const t = target();
  if (!t) return { reachable: false, configured: false, checkedAt: new Date(now).toISOString() };
  pending ??= probe(t).then((answer) => {
    last = { at: Date.now(), answer: { ...answer, checkedAt: new Date().toISOString() } };
    pending = null;
    return last.answer;
  });
  return pending;
}
