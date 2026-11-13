/* Where the API lives (human, 2026-11-13):
     deployed (the static website, any non-local address)  the hosted LAS backend (Azure): "FE
                                deployed as a static app should never call itself as an API".
                                VITE_API_BASE, when a build sets one, names another.
     local (localhost / 127.0.0.1)  the local backend, on the page's own origin: "local dev runs
                                should call the local back end". npm run dev and npm run preview
                                proxy /api to it (vite.config.mjs); npm start serves the page itself.
   The screen tests (NODE_ENV "test") and the API client run in Node call their own fake server. */
export const HOSTED_API = "https://fs-las-api-dwadfachgqbpgnfm.centralindia-01.azurewebsites.net";
const BUILT = String(import.meta.env?.VITE_API_BASE || HOSTED_API).trim().replace(/\/+$/, "");

let testRun = false;
try {
  testRun = process.env.NODE_ENV === "test";
} catch {
  testRun = false;
}
const here = typeof window !== "undefined" ? window.location : null;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
export const isLocalPage = (location) => !!location && LOCAL_HOSTS.has(String(location.hostname || "").toLowerCase());

const base = testRun || !here || isLocalPage(here) ? "" : BUILT;

export const apiBase = () => base;
export const apiUrl = (path) => base + "/api" + path;
// Cross-origin calls carry the session cookie (the Bearer token goes as well: src/api/client.js).
export const apiCredentials = () => (base ? "include" : "same-origin");
// Nothing to decide before the first call any more; kept so the API client can await it.
export const apiReady = Promise.resolve(base);
