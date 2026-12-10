import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import https from "node:https";
import { createConnector, DirectConnector, RelayConnector, BridgeConnector } from "../server/integrations/sap/connectors/index.mjs";

/* Connector routing (SAP_CONNECTION_MODE): relay and bridge never open a socket or an HTTPS
   request toward SAP itself while the connector is built. Only the relay address is named. */

test("each mode builds its own connector class; relay and bridge are never the direct one", () => {
  const env = { SAP_RELAY_URL: "http://127.0.0.1:9" };
  assert.ok(createConnector("direct", { env }) instanceof DirectConnector);
  assert.ok(createConnector("relay", { env }) instanceof RelayConnector);
  assert.ok(createConnector("bridge", { env }) instanceof BridgeConnector);
  assert.ok(!(createConnector("relay", { env }) instanceof DirectConnector));
  assert.ok(!(createConnector("bridge", { env }) instanceof DirectConnector));
});

test("building a relay or bridge connector opens no socket and no HTTPS request", () => {
  const env = { SAP_RELAY_URL: "http://127.0.0.1:9" };
  const origConnect = net.Socket.prototype.connect;
  const origRequest = https.request;
  let sockets = 0;
  let requests = 0;
  net.Socket.prototype.connect = function (...args) {
    sockets++;
    return origConnect.apply(this, args);
  };
  https.request = function (...args) {
    requests++;
    return origRequest.apply(https, args);
  };
  try {
    createConnector("relay", { env });
    createConnector("bridge", { env });
  } finally {
    net.Socket.prototype.connect = origConnect;
    https.request = origRequest;
  }
  assert.equal(sockets, 0, "no TCP socket opened while building relay or bridge");
  assert.equal(requests, 0, "no HTTPS request made while building relay or bridge");
});
