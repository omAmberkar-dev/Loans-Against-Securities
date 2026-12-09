/*
 * Which connector the backend uses (docs/SAP-CONNECTION-MODES.md):
 *
 *   SAP_CONNECTION_MODE=direct | bridge | relay
 *
 * The server refuses to start when it is unset or unknown (Q6: server/index.mjs calls
 * assertConnectionMode). Code run outside the server (the tests, tools/) with it unset gets direct,
 * the only mode that needs nothing else running.
 */
import { BridgeConnector } from "./bridge-connector.mjs";
import { DirectConnector } from "./direct-connector.mjs";
import { RelayConnector } from "./relay-connector.mjs";
import { BasicEnvCredentials } from "./sap-credentials.mjs";

export { SapConnector } from "./sap-connector.mjs";
export { SapCredentials, BasicEnvCredentials, MissingCredentialError } from "./sap-credentials.mjs";
export { BridgeConnector, DirectConnector, RelayConnector };
export { BRIDGE_PATH, BRIDGE_STATUS_PATH, bridgeHub, BridgeHub } from "./bridge/bridge-hub.mjs";

export const CONNECTION_MODES = Object.freeze(["direct", "bridge", "relay"]);
/* Settings of the old relay design, ignored now: named at start-up with their replacement. */
export const RETIRED_SETTINGS = Object.freeze({
  SAP_TRANSPORT: "SAP_CONNECTION_MODE (direct | bridge | relay)",
  SAP_JOB_RELAY_URL: "SAP_CONNECTION_MODE=relay with SAP_RELAY_URL",
  VITE_SAP_RELAY_URL: "nothing: the browser no longer calls SAP or the relay",
});

export class ConnectionModeError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConnectionModeError";
  }
}

const normalized = (raw) => String(raw ?? "").trim().toLowerCase();

/** The mode named by `env`; unset → "direct" unless `required`. An unknown value always throws. */
export function connectionModeFrom(env = process.env, { required = false } = {}) {
  const mode = normalized(env.SAP_CONNECTION_MODE);
  if (!mode) {
    if (required) throw new ConnectionModeError(`SAP_CONNECTION_MODE is not set. Set it in .env (or the host's app settings) to one of: ${CONNECTION_MODES.join(" | ")}.`);
    return "direct";
  }
  if (!CONNECTION_MODES.includes(mode)) throw new ConnectionModeError(`SAP_CONNECTION_MODE="${env.SAP_CONNECTION_MODE}" is not a connection mode. Use one of: ${CONNECTION_MODES.join(" | ")}.`);
  return mode;
}

/** Start-up check: the mode (throws when unset or unknown) and warnings for retired settings. */
export function assertConnectionMode(env = process.env) {
  const mode = connectionModeFrom(env, { required: true });
  createConnector(mode, { env }); // a bad SAP_RELAY_URL fails here, not on the first call
  const warnings = Object.entries(RETIRED_SETTINGS)
    .filter(([name]) => normalized(env[name]))
    .map(([name, instead]) => `${name} is no longer read; use ${instead}.`);
  return { mode, warnings };
}

/** A new connector for `mode`. */
export function createConnector(mode, { env = process.env, credentials = new BasicEnvCredentials(env) } = {}) {
  switch (mode) {
    case "direct":
      return new DirectConnector({ credentials });
    case "relay":
      return new RelayConnector({ credentials, relayUrl: env.SAP_RELAY_URL });
    case "bridge":
      return new BridgeConnector({ credentials });
    default:
      throw new ConnectionModeError(`Unknown SAP connection mode "${mode}".`);
  }
}

/* The connector in use, made once per (mode, relay URL) so the tests can switch modes through env. */
let current = null;
let currentKey = "";
export function connector(env = process.env) {
  const mode = connectionModeFrom(env);
  const key = `${mode}|${mode === "relay" ? normalized(env.SAP_RELAY_URL) : ""}`;
  if (!current || key !== currentKey) {
    current = createConnector(mode, { env });
    currentKey = key;
  }
  return current;
}
