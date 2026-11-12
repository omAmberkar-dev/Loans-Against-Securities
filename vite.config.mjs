import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
/*
 * The LAS API the screens talk to, through this dev server's /api proxy (the browser sees one
 * origin, so the session cookie, the origin check and each tab's SAP line work unchanged):
 *
 *   LAS_API_URL   a hosted LAS backend (human, 2026-11-12: the Azure App Service), e.g.
 *                 https://fs-las-api-….azurewebsites.net
 *   else          the LAS server on this machine, on .env's PORT (human, 2026-11-11)
 */
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ""), ...process.env };
  const hosted = /^https?:\/\/[^/\s]+\/?$/.test(String(env.LAS_API_URL || "").trim()) ? String(env.LAS_API_URL).trim().replace(/\/+$/, "") : "";
  const api = hosted || (/^\d+$/.test(String(env.PORT || "")) ? `http://127.0.0.1:${env.PORT}` : "");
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
