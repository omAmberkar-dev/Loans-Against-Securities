/*
 * What LAS's own SAP flows tell the Customer Onboarding portal (human, 2026-11-16): each
 * communication emailed to a portal customer (approval-mail.mjs customerMail → the portal's
 * Notification Center).
 *
 * Those flows run on the backend (routes/sap-routes.mjs; docs/SAP-CONNECTION-MODES.md), so the
 * calls go to the portal directly, through the outbox (integrations/portal-outbox.mjs), which keeps
 * and retries what the portal did not take. sent_by is the signed-in user, set by the flow.
 */
import { deliverNotice } from "./portal-outbox.mjs";

export const notifyPortal = (body) => deliverNotice(body);
