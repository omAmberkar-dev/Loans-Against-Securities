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
import { port, portProblem } from "./config.mjs";
import { startDrawdownSettler } from "./integrations/sap/drawdown-settler.mjs";
import { startCollateralMonitor } from "./integrations/collateral-monitor.mjs";
import { startLimitMonitor } from "./integrations/limit-monitor.mjs";
import { startPortalOutbox } from "./integrations/portal-outbox.mjs";
import { startAgreementNotices } from "./integrations/portal-agreement-notice.mjs";
import { startPortalEvents } from "./integrations/portal-sap-events.mjs";
import { startClosureProcessor } from "./integrations/closure-processor.mjs";
import { startSanctionPipeline } from "./integrations/sanction-pipeline.mjs";
import { jobRelayUrl, jobsCanReachSap, relayMode } from "./integrations/sap/client.mjs";
import { sentToCheckerFileStore } from "./integrations/sent-to-checker-store.mjs";
import { setSentToCheckerStore } from "./services/sent-to-checker.mjs";

// The applications the maker has sent to the checker are kept in the LAS server's file (2026-11-23).
setSentToCheckerStore(sentToCheckerFileStore);

const server = http.createServer(handleRequest);
// Azure Functions custom handler: the host names the port to listen on (and forwards requests to it).
const functionsPort = Number(process.env.FUNCTIONS_CUSTOMHANDLER_PORT);
const listenPort = functionsPort || port;
// Otherwise the port is .env's PORT alone (config.mjs): without one, say so and stop.
if (!functionsPort && portProblem()) {
  console.error(portProblem());
  process.exit(1);
}
server.listen(listenPort, "127.0.0.1", () => {
  // LAS always works against SAP: there is no simulation mode (human, 2026-10-13).
  console.log(`LAS Central running at http://127.0.0.1:${listenPort} · SAP: every approval creates real records in SAP`);
  if (relayMode())
    console.log(
      "SAP through the browser and the SAP local relay (SAP_TRANSPORT=relay): the frontend makes every SAP call of its screens itself (src/local-api/), and this API refuses those routes; the scheduled jobs and the portal reach SAP only through the job runner's relay (SAP_JOB_RELAY_URL). The server never calls SAP itself",
    );
  // The portal notifications the portal did not take yet, pushed again (portal-outbox.mjs). No SAP
  // call: in relay mode too, as the browser's pushes go through this server.
  startPortalOutbox();
  startAgreementNotices();
  // What the portal tells LAS through SAP (agreements signed, returns corrected), only with PORTAL_PATH_SAP=on (portal-sap-events.mjs).
  startPortalEvents();
  // The schedulers call SAP without a user: in relay mode only through a job runner's relay.
  if (!jobsCanReachSap()) return;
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
