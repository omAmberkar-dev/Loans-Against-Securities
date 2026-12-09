/*
 * The SAP Bridge hub: LAS's side of SAP_CONNECTION_MODE=bridge (docs/SAP-CONNECTION-MODES.md, phase 2).
 *
 * One BridgeRegistry for the process (the vendored sapBridge.mjs): the SAP Bridge desktop app on a teammate's
 * machine opens a WebSocket to /bridge/connect and says who it is (an email); LAS's SAP calls are then sent down
 * that socket and made from that machine, on its VPN.
 *
 * Who a call is for (decisions Q3, Q3b):
 *   a LAS user's request    the browser names its bridge in X-Bridge-User (the SAP Bridge chip). None named:
 *                           refused, users never ride on someone else's machine by accident.
 *   no user                 the schedulers (outside any request) and the customer portal's calls (its own key,
 *                           runWithoutBridgeUser): the bridge connected longest, so one job run does not hop
 *                           machines midway. None connected: refused, the job logs it and tries at its next run.
 *
 * The registry is in memory: one process, one instance (App Service scale 1, no cluster).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { BridgeError, BridgeNotConnected, BridgeRegistry, currentBridgeUser, normalizeEmail, runAsBridgeUser, runWithBridgeUser } from "./sapBridge.mjs";

export const BRIDGE_PATH = "/bridge/connect";
export const BRIDGE_STATUS_PATH = "/bridge/status";

/* A LAS user's request that names no bridge: the same status as "nobody connected" (503). */
export class BridgeUserMissing extends BridgeError {
  constructor() {
    super("Enter your SAP Bridge email in the SAP Bridge chip (top bar) to use SAP from this app.");
    this.status = 503;
    this.code = "bridge_user_missing";
  }
}

/* Nobody connected at all, for a call with no user (a scheduler, the customer portal). */
export class NoBridgeConnected extends BridgeNotConnected {
  constructor() {
    super();
    this.message = "Nobody is connected in SAP Bridge, so LAS cannot reach SAP for this background work right now.";
    this.code = "no_bridge_connected";
  }
}

export class BridgeHub {
  constructor({ registry = new BridgeRegistry(), now = () => Date.now() } = {}) {
    this.registry = registry;
    this.now = now;
    /* email → when LAS first saw it connected. The registry keeps no times, so the hub notes them, at each
       look and on a short timer once installed. */
    this.seen = new Map();
    this.scope = new AsyncLocalStorage();
    this.installed = false;
  }

  /** Accepts the desktop app's WebSocket on the server's /bridge/connect. Once per server. */
  install(server) {
    if (this.installed) return;
    this.registry.attach(server, BRIDGE_PATH);
    this.installed = true;
    this.timer = setInterval(() => this.look(), 2000);
    this.timer.unref();
  }

  /** Brings the connect times in step with the registry: newcomers noted now, the gone forgotten. */
  look() {
    const live = new Set(this.registry.connectedEmails());
    for (const email of this.seen.keys()) if (!live.has(email)) this.seen.delete(email);
    for (const email of live) if (!this.seen.has(email)) this.seen.set(email, this.now());
    return live;
  }

  /** The email connected longest, or "" when nobody is. */
  longestConnected() {
    this.look();
    let best = "";
    for (const [email, since] of this.seen) if (!best || since < this.seen.get(best)) best = email;
    return best;
  }

  /** Runs one HTTP request's handling: its X-Bridge-User (if any) follows every await below. */
  runRequest(req, fn) {
    return this.scope.run({ request: true }, () => runWithBridgeUser(req, fn));
  }

  /** Runs `fn` as work with no user of its own (the customer portal's calls): on the longest-connected bridge. */
  runWithoutUser(fn) {
    return this.scope.run({ request: false }, () => runAsBridgeUser(null, fn));
  }

  /** The email whose machine makes the call now; throws a BridgeError (status 503) when there is none. */
  target() {
    const named = currentBridgeUser();
    if (named) return named;
    if (this.scope.getStore()?.request) throw new BridgeUserMissing();
    const any = this.longestConnected();
    if (!any) throw new NoBridgeConnected();
    return any;
  }

  /** GET /bridge/status?email= → { connected } (the chip polls it, no sign-in): only a yes or no, never who is connected. */
  status(req, res) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const header = req.headers["x-bridge-user"];
    const email = normalizeEmail(url.searchParams.get("email") || (Array.isArray(header) ? header[0] : header) || "");
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify({ connected: this.registry.isConnected(email) }));
  }
}

/* The one hub of the server process. */
export const bridgeHub = new BridgeHub();
