import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
/*
 * The LAS API the screens talk to, through this dev (and preview) server's /api proxy: the LAS
 * server on this machine, on .env's PORT (human, 2026-11-13: local runs call the local backend;
 * only the deployed static site calls the hosted one, src/api/base.js). The browser sees one
 * origin, so the session cookie, the origin check and each tab's SAP line work unchanged.
 */
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ""), ...process.env };
  // Always the local backend (human, 2026-11-13: "local dev runs should call local back end"; only
  // the deployed site calls the hosted one): LAS_API_URL no longer points local screens at Azure.
  const api = /^\d+$/.test(String(env.PORT || "")) ? `http://127.0.0.1:${env.PORT}` : "";
  /* The API rejects any POST whose Origin disagrees with its own Host (server/middleware/same-origin.mjs):
     the proxy presents the API's own origin, as the server compares it. */
  const apiOrigin = api ? `http://${new URL(api).host}` : "";
  return {
    plugins: [react()],
    server: {
      host: "127.0.0.1",
      port: 5176,
      strictPort: true,
      proxy: {
        "/api": {
          target: api || "http://127.0.0.1",
          changeOrigin: true,
          secure: true,
          configure: (proxy) => {
            proxy.on("proxyReq", (proxyReq) => {
              if (proxyReq.getHeader("origin")) proxyReq.setHeader("origin", apiOrigin);
            });
          },
        },
      },
    },
  };
});
