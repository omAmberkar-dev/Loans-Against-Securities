/*
 * What LAS's own SAP flows tell the Customer Onboarding portal (human, 2026-11-16): each
 * communication emailed to a portal customer (approval-mail.mjs customerMail → the portal's
 * Notification Center).
 *
 * Those flows run in the browser in relay mode (routes/sap-routes.mjs, src/local-api/), which never
 * holds the portal's key: there this module is swapped for src/local-api/browser/portal-sync.js
 * (vite.config.mjs), which asks the LAS backend (POST /api/svc/portal-notify,
 * frontend-services.controller.mjs), and the backend calls the portal with the signed-in user's
 * name. Here, on the server, the calls go to the portal directly, through the outbox
 * (integrations/portal-outbox.mjs), which keeps and retries what the portal did not take.
 */
import { deliverNotice } from "./portal-outbox.mjs";

export const notifyPortal = (body) => deliverNotice(body);
