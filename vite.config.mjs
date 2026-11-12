import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
/* The API's port is .env's PORT (human, 2026-11-11), as the server's own (server/config.mjs). */
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ""), ...process.env };
  const api = /^\d+$/.test(String(env.PORT || "")) ? `http://127.0.0.1:${env.PORT}` : "";
  return {
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5176,
    strictPort: true,
    /* The API rejects any POST whose Origin header disagrees with its own Host
       (server/middleware/same-origin.mjs). The dev server runs on a different port, so the proxy has to
       present the API's own origin — otherwise every mutation, sign-in included, is
       refused 403 and the dev server is read-only. */
    proxy: {
      "/api": {
        target: api || "http://127.0.0.1",
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on("proxyReq", (proxyReq) => {
            if (proxyReq.getHeader("origin"))
              proxyReq.setHeader("origin", api);
          });
        },
      },
    },
  },
};
});
