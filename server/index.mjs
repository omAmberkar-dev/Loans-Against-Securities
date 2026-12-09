/*
 * Server entry point: `npm start` runs this file.
 *
 *   config.mjs     environment
 *   app.mjs        request pipeline
 *   routes/        endpoint table → controllers/
 *   controllers/   HTTP in/out for each endpoint
 *   middleware/    session, same-origin and login throttling
 *   services/      business rules (no HTTP, no SQL)
 *   workspace/     the workspace read from SAP on every request, sessions, configuration (no database)
 *   integrations/  outbound systems (SAP)
 */
import http from "node:http";
import { handleRequest } from "./app.mjs";
import { reloadUrlConfig } from "./integrations/sap/url-master.mjs";
import { port, portProblem } from "./config.mjs";
import { startDrawdownSettler } from "./integrations/sap/drawdown-settler.mjs";
import { startCollateralMonitor } from "./integrations/collateral-monitor.mjs";
import { startLimitMonitor } from "./integrations/limit-monitor.mjs";
import { startPortalOutbox } from "./integrations/portal-outbox.mjs";
import { startAgreementNotices } from "./integrations/portal-agreement-notice.mjs";
import { startPortalEvents } from "./integrations/portal-sap-events.mjs";
import { startClosureProcessor } from "./integrations/closure-processor.mjs";
import { startSanctionPipeline } from "./integrations/sanction-pipeline.mjs";
import { BRIDGE_PATH, assertConnectionMode, bridgeHub } from "./integrations/sap/connectors/index.mjs";
import { sentToCheckerFileStore } from "./integrations/sent-to-checker-store.mjs";
import { setSentToCheckerStore } from "./services/sent-to-checker.mjs";

// The applications the maker has sent to the checker are kept in the LAS server's file (2026-11-23).
setSentToCheckerStore(sentToCheckerFileStore);

/* SAP_CONNECTION_MODE (direct | bridge | relay) must be set and valid before anything starts
   (docs/SAP-CONNECTION-MODES.md, Q6): a server that guessed its road to SAP would fail later, on a
   checker's click. */
let sapMode;
try {
  const checked = assertConnectionMode();
  sapMode = checked.mode;
  for (const warning of checked.warnings) console.warn(`SAP setting ignored: ${warning}`);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}

const server = http.createServer(handleRequest);
// SAP Bridge: the desktop app's WebSocket upgrade, on the server itself (it never passes through the API pipeline).
if (sapMode === "bridge") bridgeHub.install(server);
// Azure Functions custom handler: the host names the port to listen on (and forwards requests to it).
const functionsPort = Number(process.env.FUNCTIONS_CUSTOMHANDLER_PORT);
const listenPort = functionsPort || port;
// Otherwise the port is .env's PORT alone (config.mjs): without one, say so and stop.
if (!functionsPort && portProblem()) {
  console.error(portProblem());
  process.exit(1);
}
// This machine only, unless HOST says otherwise; on Azure (WEBSITE_SITE_NAME) every interface, as App Service
// reaches the app from outside its container (and a Function App's host still finds it on localhost).
const listenHost = process.env.HOST || (process.env.WEBSITE_SITE_NAME ? "0.0.0.0" : "127.0.0.1");
server.listen(listenPort, listenHost, async () => {
  // LAS always works against SAP: there is no simulation mode (human, 2026-10-13).
  console.log(`LAS Central running at http://127.0.0.1:${listenPort} · SAP: every approval creates real records in SAP`);
  console.log(`SAP connection: ${sapMode} (SAP_CONNECTION_MODE)`);
  // Every address is read from SAP's URL master (docs/URL-CONFIG-IN-SAP.md), before the jobs below start; again on Reload addresses.
  const urls = await reloadUrlConfig();
  console.log(urls.error ? `URL master: not read (${urls.error})` : `URL master: ${urls.count} addresses read from SAP (${urls.table})`);
  if (sapMode === "bridge") console.log(`SAP Bridge: desktop apps connect to ws://<this host>:${listenPort}${BRIDGE_PATH} (wss:// when hosted)`);
  // The portal notifications the portal did not take yet, pushed again (portal-outbox.mjs). No SAP call.
  startPortalOutbox();
  startAgreementNotices();
  // What the portal tells LAS through SAP (agreements signed, returns corrected), only with PORTAL_PATH_SAP=on (portal-sap-events.mjs).
  startPortalEvents();
  // The schedulers call SAP without a user, through the same connector as every other call.
  // Settles every LAS drawdown deal SAP still holds as a contract (drawdown-settler.mjs).
  startDrawdownSettler();
  // The daily collateral shortfall run, at config/collateral-monitoring.json's time (IST), with a
  // catch-up shortly after start when today's is due (collateral-monitor.mjs).
  startCollateralMonitor();
  // Limit monitoring's end-of-day check and alert e-mail, after the market's close (limit-monitor.mjs).
  startLimitMonitor();
  // The steps of every approved loan closure: TPI unpledge polling, the sale, the letters, CIBIL (closure-processor.mjs).
  startClosureProcessor();
  // The sanction's agreement stage: unsigned offers expired, pledging after the signature, the facility
  // after the pledge (sanction-pipeline.mjs). Idle until SAP's T001 has SancStage.
  startSanctionPipeline();
});
