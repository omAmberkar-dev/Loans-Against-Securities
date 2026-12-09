/*
 * SapConnector: how the LAS backend reaches SAP (docs/SAP-CONNECTION-MODES.md). The Target of an
 * Adapter: sap-core.mjs (the Client: sessions, CSRF, OData errors) calls only the methods below, and
 * each subclass adapts one middleware to them.
 *
 *   DirectConnector   node:https straight to SAP             (SAP_CONNECTION_MODE=direct)
 *   RelayConnector    http to sap-relay.exe beside the API   (SAP_CONNECTION_MODE=relay)
 *   BridgeConnector   a teammate's SAP Bridge over WebSocket (SAP_CONNECTION_MODE=bridge, phase 2)
 *
 * Two halves, as asked (human, 2026-12-08): the credentials (a SapCredentials, put on each request by
 * authorize()) and the network (send(), probe(), unreachable()), which is the subclass's own.
 *
 * The transport contract sap-core.mjs relies on:
 *   send(url, init) → { status, headers (lower-case, set-cookie an array), raw }; rejects only when
 *   the request never completed. `cookies` false when the middleware cannot carry SAP's cookies.
 */
import { BasicEnvCredentials } from "./sap-credentials.mjs";
import { UNREACHABLE_MESSAGE, unreachableReason } from "../sap-core.mjs";

export class SapConnector {
  /** @param {{ credentials?: import("./sap-credentials.mjs").SapCredentials }} [options] */
  constructor({ credentials = new BasicEnvCredentials() } = {}) {
    if (new.target === SapConnector) throw new TypeError("SapConnector is abstract: use DirectConnector, RelayConnector or BridgeConnector.");
    this.credentials = credentials;
  }

  /** "direct" | "relay" | "bridge": the SAP_CONNECTION_MODE value this connector serves. */
  get mode() {
    throw new TypeError(`${this.constructor.name} does not implement mode.`);
  }

  /** Whether SAP's session cookies travel through this middleware (sap-core keeps them if so). */
  get cookies() {
    return true;
  }

  /** Whether a refused login (HTTP 401) should stop every further call until restart, so retries
   *  through a shared middleware cannot lock the technical user. */
  get stopsOnRefusedLogin() {
    return false;
  }

  /** Puts the SAP login on a request: the credentials half. */
  authorize(service, headers) {
    return this.credentials.authorize(service, headers);
  }

  /** One request to SAP: the network half. */
  // eslint-disable-next-line no-unused-vars
  async send(url, init) {
    throw new TypeError(`${this.constructor.name} does not implement send().`);
  }

  /** Why a request never completed, in words a user can act on. Never the SAP host or address. */
  unreachable(error) {
    return unreachableReason(error) || UNREACHABLE_MESSAGE;
  }

  /** Why a save cannot carry SAP's CSRF token through this middleware, or "". */
  missingTokenMessage() {
    return "";
  }

  /** Can SAP be reached right now? { reachable, cause?, reason? }; `service` is one registry entry. */
  // eslint-disable-next-line no-unused-vars
  async probe(service) {
    throw new TypeError(`${this.constructor.name} does not implement probe().`);
  }

  /** What the Settings screen may show: never a host, user or password. */
  describe() {
    return { mode: this.mode };
  }
}
