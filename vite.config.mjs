import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
 * The frontend makes every SAP call itself (human, 2026-11-13: "FE is the only thing that should
 * ever call SAP but only via the 3001"): the server's SAP routes are built in (src/local-api/), with
 * the modules below swapped for their browser versions. Their SAP calls then go from the tab to the
 * SAP local relay, and what needs the backend's secrets (e-mail, notifications, TPI) to the backend.
 */
const root = path.dirname(fileURLToPath(import.meta.url));
const at = (p) => path.resolve(root, p).split(path.sep).join("/").toLowerCase();
const BROWSER = {
  "server/integrations/sap/client.mjs": "src/local-api/browser/sap-client.js",
  "server/integrations/sap/connection.mjs": "src/local-api/browser/connection.js",
  "server/config.mjs": "src/local-api/browser/config.js",
  "server/http/request.mjs": "src/local-api/browser/request.js",
  "server/integrations/mailer.mjs": "src/local-api/browser/mailer.js",
  "server/integrations/notifications.mjs": "src/local-api/browser/notifications.js",
  "server/integrations/tpi-pledging.mjs": "src/local-api/browser/tpi-pledging.js",
  "server/integrations/closure-processor.mjs": "src/local-api/browser/closure-processor.js",
  "server/integrations/collateral-valuation.mjs": "src/local-api/browser/collateral-valuation.js",
  "server/integrations/vendor-checks.mjs": "src/local-api/browser/vendor-checks.js",
  // The Customer Onboarding portal's key is the backend's (POST /api/svc/portal-loan, /api/svc/portal-notify).
  "server/integrations/portal-sync.mjs": "src/local-api/browser/portal-sync.js",
  // The "agreement sent" notice to the portal is signed with the backend's secret (POST /api/svc/agreement-sent).
  "server/integrations/portal-agreement-sync.mjs": "src/local-api/browser/agreement-sync.js",
  // The portal drawdowns' stages are the backend's store (GET /api/portal/drawdown-origins).
  "server/integrations/portal-drawdown-guard.mjs": "src/local-api/browser/portal-drawdown-guard.js",
  // A portal loan application with the customer for correction is held; its origin records are the backend's (GET /api/portal/loan-origins).
  "server/integrations/portal-loan-guard.mjs": "src/local-api/browser/portal-loan-guard.js",
  "server/integrations/tpi-transfer-db.mjs": "src/local-api/browser/tpi-transfer-db.js",
};
const swaps = new Map(Object.entries(BROWSER).map(([from, to]) => [at(from), path.resolve(root, to)]));
const NODE = { fs: "src/local-api/node/fs.js", crypto: "src/local-api/node/crypto.js", url: "src/local-api/node/url.js" };
function browserModules() {
  return {
    name: "las-browser-modules",
    enforce: "pre",
    async resolveId(source, importer, options) {
      const builtin = /^(?:node:)?(fs|crypto|url)$/.exec(source);
      if (builtin) return path.resolve(root, NODE[builtin[1]]);
      if (!importer || !source.startsWith(".")) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      const swap = resolved && swaps.get(resolved.id.split("?")[0].split(path.sep).join("/").toLowerCase());
      return swap || null;
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ""), ...process.env };
  const fePort = /^\d+$/.test(String(env.FE_PORT || "")) ? Number(env.FE_PORT) : 3016;
  const apiPort = /^\d+$/.test(String(env.PORT || "")) ? Number(env.PORT) : 3017;
  const page = { host: "0.0.0.0", port: fePort, strictPort: true };
  /* Deployment packages made beside the project (dist/, dist.zip, las-backend.zip) are not the app's
     sources: a zip still being written is locked, and watching it stopped the dev server (EBUSY). */
  const watch = { ignored: ["**/*.zip", "**/dist/**", "**/test-results/**", "**/*.log"] };
  return {
    plugins: [browserModules(), react()],
    // The local backend's port, for a page opened on this machine (src/api/base.js).
    define: { __LAS_LOCAL_API_PORT__: JSON.stringify(String(apiPort)) },
    server: { ...page, watch },
    preview: page,
  };
});
