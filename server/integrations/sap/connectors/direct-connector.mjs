/*
 * DirectConnector (SAP_CONNECTION_MODE=direct): the LAS backend calls SAP itself over HTTPS. For a
 * backend inside SAP's network (the final deployment), on the VPN, and the tests' fake gateway.
 */
import { connect } from "node:net";
import { SapConnector } from "./sap-connector.mjs";
import { httpSend } from "./http-send.mjs";
import { unreachableReason } from "../sap-core.mjs";

const PROBE_TIMEOUT_MS = 4000;

export class DirectConnector extends SapConnector {
  get mode() {
    return "direct";
  }

  send(url, init) {
    return httpSend(url, init);
  }

  /* One TCP connect to the service's host: no login, no OData call, so it can run every few seconds
     without counting towards locking the SAP user. A dropped VPN is a name that does not resolve or a
     connection that cannot be opened. */
  probe(service) {
    const url = new URL(service.base);
    const host = url.hostname,
      port = Number(url.port) || (url.protocol === "https:" ? 443 : 80);
    return new Promise((resolve) => {
      const socket = connect({ host, port });
      const done = (answer) => {
        socket.destroy();
        resolve(answer);
      };
      socket.setTimeout(PROBE_TIMEOUT_MS, () => done({ reachable: false, cause: "vpn", reason: unreachableReason({ code: "ETIMEDOUT" }) }));
      socket.once("connect", () => done({ reachable: true }));
      socket.once("error", (e) => done({ reachable: false, cause: "vpn", reason: unreachableReason(e) || "No connection to the SAP server could be opened." }));
    });
  }

  describe() {
    return { mode: this.mode, label: "From the LAS server, straight to SAP" };
  }
}
