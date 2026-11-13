/* Where the API lives (human, 2026-11-13: "hardcode this backend api in the frontend so that the url
   is hit and the data is doing all the crud operations", "with the proper fallback options too ...
   so that the localhost seen also works").

   The hosted LAS backend (Azure) first, from every page. VITE_API_BASE, when a build sets one, names
   another. A page on this machine (localhost / 127.0.0.1) falls back to its own LAS server when the
   hosted one cannot be used from it: not reachable, or not allowing this origin (its ALLOWED_ORIGINS
   does not name it, so the browser refuses the answer). The hosted static website has no server of
   its own, so it never falls back. A page served from the API's own address calls itself.

     apiReady   resolves once the choice is made (a short check of the hosted /api/health); the API
                client waits for it before its first call
     useLocal   the switch, also made when a call to the hosted backend fails mid-session */
export const HOSTED_API = "https://fs-las-api-dwadfachgqbpgnfm.centralindia-01.azurewebsites.net";
const BUILT = String(import.meta.env?.VITE_API_BASE || HOSTED_API).trim().replace(/\/+$/, "");
const PROBE_MS = 5000;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
export const isLocalPage = (location) => !!location && LOCAL_HOSTS.has(String(location.hostname || "").toLowerCase());

/* The base a page starts with: the built API, or "" (its own origin) when it is the API's address. */
export function apiBaseFor(built, location) {
  if (!built || !location) return built || "";
  try {
    if (new URL(built).origin === location.origin) return "";
  } catch {
    return "";
  }
  return built;
}

const here = typeof window !== "undefined" ? window.location : null;
/* The screen tests (bundled with NODE_ENV "test") run against their own fake server, on the page's
   origin: never the hosted backend. Vite's build sets NODE_ENV "production". */
let testRun = false;
try {
  testRun = process.env.NODE_ENV === "test";
} catch {
  testRun = false;
}
// No page (the API client run in Node, as the relay tests do): its own origin, as before.
let base = testRun || !here ? "" : apiBaseFor(BUILT, here);
// Only a local page has somewhere to fall back to.
const canFallBack = () => !!base && isLocalPage(here);

export const apiBase = () => base;
export const apiUrl = (path) => base + "/api" + path;
// Cross-origin calls carry the session cookie; same-origin ones need nothing more.
export const apiCredentials = () => (base ? "include" : "same-origin");

/* Switches this page to its own LAS server, once; true when it switched. */
export function useLocal(reason = "") {
  if (!canFallBack()) return false;
  console.warn(`LAS: the hosted backend ${base} cannot be used from this page${reason ? ` (${reason})` : ""}; using this machine's LAS server instead.`);
  base = "";
  return true;
}

/* Whether the hosted backend answers this page: its health, with the cookie mode real calls use,
   so a backend that does not allow this origin fails here as the calls would. */
export async function hostedUsable(url = base, fetcher = globalThis.fetch, ms = PROBE_MS) {
  try {
    const r = await fetcher(url + "/api/health", { credentials: "include", signal: AbortSignal.timeout(ms) });
    return r.ok;
  } catch {
    return false;
  }
}

export const apiReady = canFallBack()
  ? hostedUsable().then((ok) => {
      if (!ok) useLocal("it did not answer, or does not allow this origin");
      return base;
    })
  : Promise.resolve(base);
