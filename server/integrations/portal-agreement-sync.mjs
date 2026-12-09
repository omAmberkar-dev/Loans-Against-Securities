/*
 * What the checker's Approve tells the portal about an agreement (contract v2): "an agreement is ready to sign".
 * The approval runs on the backend (docs/SAP-CONNECTION-MODES.md): the notice is kept and sent
 * (portal-agreement-notice.mjs).
 */
import { queueSentNotice } from "./portal-agreement-notice.mjs";

export const notifyAgreementSent = (args) => queueSentNotice(args);
