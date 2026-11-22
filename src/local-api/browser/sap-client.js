/*
 * The browser's SAP client: stands in for server/integrations/sap/client.mjs in the frontend build
 * (vite.config.mjs), with every export it has (human, 2026-11-13: "FE is the only thing that should
 * ever call SAP but only via the 3001. BE should only be responsible for the non SAP calls").
 *
 * Each SAP call goes from this tab straight to the SAP local relay (http://localhost:3001 unless
 * the build sets VITE_SAP_RELAY_URL), the path only: the relay adds the SAP host. The Basic-auth
 * header is the registry's (config/sap-services.json user, built-in password: registry.mjs), sent
 * with every call as the relay requires it. Sessions, CSRF and SAP's error words are the shared
 * core's (sap-core.mjs), as on the server.
 */
import registry from "../../../config/sap-services.json";
import { checkedServices, closureSimulationMode } from "../../../server/integrations/sap/registry.mjs";
import { createSapClient, sapLoginMessage } from "../../../server/integrations/sap/sap-core.mjs";
import { DomainError } from "../../../server/services/errors.mjs";
import { invalidateWorkspace } from "../../../server/workspace/workspace-cache.mjs";
import { createRelayTransport, relayUnreachable } from "../../sap/relayTransport.js";
import { noteSapAnswer } from "../../sap/activity.js";
import { backend } from "./backend.js";

export {
  NON_JSON_MESSAGE,
  UNREACHABLE_MESSAGE,
  logonRefusedMessage,
  odataErrorMessage,
  sapForbiddenMessage,
  sapLoginMessage,
  unreachableReason,
} from "../../../server/integrations/sap/sap-core.mjs";

const fromBuild = String(import.meta.env?.VITE_SAP_RELAY_URL || "").trim().replace(/\/+$/, "");
export const RELAY_URL = /^https?:\/\/[^/\s]+$/.test(fromBuild) ? fromBuild : "http://localhost:3001";

let services = null;
/* The registry, bundled with the screens: a bad one is said as such (503), as on the server. */
export function loadServices() {
  if (services) return services;
  try {
    return (services = checkedServices(registry, "config/sap-services.json", { simulateClosure: closureSimulationMode(import.meta.env?.VITE_CLOSURE_SIMULATION) }));
  } catch (e) {
    throw new DomainError(`The SAP service registry (config/sap-services.json) is not valid: ${e.message}`, 503);
  }
}

const relay = createRelayTransport({ relayUrl: RELAY_URL });
const transport = {
  cookies: false,
  missingTokenMessage: relay.missingTokenMessage,
  // The service's full address → the relay's, same path and query.
  send(url, init) {
    const u = new URL(url);
    return relay.send(RELAY_URL + u.pathname + u.search, init);
  },
};

/* SAP refusing the technical user before any call has worked stops every call from this tab (many
   retries with a wrong password would lock the user); a 401 after the login has worked is that one
   service refusing it (as the server's job client, sap/client.mjs). A reload starts again. */
let refusedLogin = "";
let loginWorked = false;
const serviceRefusedMessage = (service) =>
  `SAP refused the ${service?.key || "SAP"} service for user ${service?.user || "the technical user"} (HTTP 401), although the same login works for LAS's other SAP services. The password is not the problem: the user lacks authorization for this service, or the service is not published for it. Check SU53 for that user and /IWFND/ERROR_LOG in SAP.`;
const client = createSapClient(transport, {
  // DEV ONLY: a simulated service (closure-sim.mjs) lives on the LAS backend, which answers for it.
  simulate: (service, method, path, query, body, headers) => backend("/svc/closure-sim", { method, path, query, body, headers }),
  loginMessage: (service) => (loginWorked ? serviceRefusedMessage(service) : sapLoginMessage(service)),
  blocked: () => refusedLogin,
  onStatus: (service, status) => {
    if (status) noteSapAnswer();
    if (status && status !== 401) loginWorked = true;
    if (status === 401 && !refusedLogin && !loginWorked) refusedLogin = `${sapLoginMessage(service)} Every SAP call is stopped until the page is reloaded.`;
  },
  unreachable: (error) => relayUnreachable(error, RELAY_URL),
  log: (...a) => console.error(...a),
});
export const sapLoginRefused = () => refusedLogin;

/* The frontend reaches SAP only through the relay. */
export const relayMode = () => true;
export const jobRelayUrl = () => "";
export const NO_JOB_RELAY = "";
export const relayUrlForMessages = () => RELAY_URL;
export const NO_TAB = "";
export const jobsCanReachSap = () => false;
// Every call here is made by this tab.
export const inUserTab = () => true;

export async function sapRequest(...args) {
  if (String(args[1] || "GET").toUpperCase() === "GET") return client.sapRequest(...args);
  invalidateWorkspace();
  try {
    return await client.sapRequest(...args);
  } finally {
    invalidateWorkspace();
  }
}
export const sapGetRaw = (...args) => client.sapGetRaw(...args);
export const resetSession = (key) => client.resetSession(key);