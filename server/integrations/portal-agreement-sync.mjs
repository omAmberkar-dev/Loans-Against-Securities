/*
 * What the checker's Approve tells the portal about an agreement (contract v2): "an agreement is ready to sign".
 * The approval runs in the browser in relay mode, which never holds the portal's callback secret: there this
 * module is swapped for src/local-api/browser/agreement-sync.js (vite.config.mjs), which asks the LAS backend
 * (POST /api/svc/agreement-sent). Here, on the server, the notice is kept and sent (portal-agreement-notice.mjs).
 */
import { queueSentNotice } from "./portal-agreement-notice.mjs";

export const notifyAgreementSent = (args) => queueSentNotice(args);
