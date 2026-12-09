import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
/*
 * Locally the frontend and the backend run apart, as when deployed (human, 2026-11-13: "split FE
 * and BE locally like deployment"; "3016 is meant to be a static FE. It should never call itself
 * via an API"):
 *
 *   frontend  this server (npm run dev) or the built static files (npm run preview / npm run las --
 *             start), on .env FE_PORT (3016). It serves pages only: no /api, no proxy.
 *   backend   the LAS server (server/index.mjs) on .env PORT (3017), called at its own address
 *             (src/api/base.js), as the deployed static site calls Azure.
 *
 * The frontend never calls SAP (docs/SAP-CONNECTION-MODES.md): every SAP route is the backend's.
 */
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ""), ...process.env };
  const fePort = /^\d+$/.test(String(env.FE_PORT || "")) ? Number(env.FE_PORT) : 3016;
  const apiPort = /^\d+$/.test(String(env.PORT || "")) ? Number(env.PORT) : 3017;
  const page = { host: "0.0.0.0", port: fePort, strictPort: true };
  /* Deployment packages made beside the project (dist/, dist.zip, las-backend.zip) are not the app's
     sources: a zip still being written is locked, and watching it stopped the dev server (EBUSY). */
  const watch = { ignored: ["**/*.zip", "**/dist/**", "**/test-results/**", "**/*.log"] };
  return {
    plugins: [react()],
    // The local backend's port, for a page opened on this machine (src/api/base.js).
    define: { __LAS_LOCAL_API_PORT__: JSON.stringify(String(apiPort)) },
    server: { ...page, watch },
    preview: page,
  };
});
