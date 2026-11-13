/* Where the API lives (human, 2026-11-13). The frontend is a static site and never calls its own
   address as an API ("3016 is meant to be a static FE. It should never call itself via an API"):
     deployed (any non-local address)  the hosted LAS backend (Azure). VITE_API_BASE, when a build
                                sets one, names another.
     local (localhost / 127.0.0.1)  the local backend, on this machine at .env PORT (3017), apart
                                from the page (FE_PORT, 3016) as when deployed (vite.config.mjs).
   The screen tests (NODE_ENV "test") and the API client run in Node call their own fake server. */
export const HOSTED_API = "https://fs-las-api-dwadfachgqbpgnfm.centralindia-01.azurewebsites.net";
const BUILT = String(import.meta.env?.VITE_API_BASE || HOSTED_API).trim().replace(/\/+$/, "");
// Set by vite.config.mjs from .env PORT; absent outside a Vite build (Node).
const LOCAL_API_PORT = typeof __LAS_LOCAL_API_PORT__ !== "undefined" ? __LAS_LOCAL_API_PORT__ : "3017";

let testRun = false;
try {
  testRun = process.env.NODE_ENV === "test";
} catch {
  testRun = false;
}
const here = typeof window !== "undefined" ? window.location : null;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
export const isLocalPage = (location) => !!location && LOCAL_HOSTS.has(String(location.hostname || "").toLowerCase());
/* The local backend, on the page's own host name (localhost stays localhost, 127.0.0.1 stays
   127.0.0.1), so page and API are the same site and differ only by port. */
export const localApi = (location, port = LOCAL_API_PORT) => `${location.protocol}//${location.host.replace(/:\d+$/, "")}:${port}`;

const base = testRun || !here ? "" : isLocalPage(here) ? localApi(here) : BUILT;

export const apiBase = () => base;
export const apiUrl = (path) => base + "/api" + path;
// The backend is always another origin: the session cookie goes with each call (and the Bearer token, src/api/client.js).
export const apiCredentials = () => (base ? "include" : "same-origin");
// Nothing to decide before the first call any more; kept so the API client can await it.
export const apiReady = Promise.resolve(base);
