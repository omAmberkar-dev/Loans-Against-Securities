/*
 * Stands in for server/config.mjs in the frontend build. Nothing secret: the settings that are the
 * backend's (the mailbox, the notification lists, the portal's keys) are the backend's alone, and
 * empty here; the e-mail links are this page's own address.
 */
const here = () => (typeof window !== "undefined" ? window.location.origin : "");
export const rootDir = "";
export const port = 0;
export const portProblem = () => "";
export const appUrl = here;
export const demoPassword = "";
export const sharedServicesUrl = "";
export const sharedServicesAppId = "";
export const notifyMakerEmails = [];
export const notifyCheckerEmails = [];
// Empty: the backend puts its NOTIFY_CUSTOMER_EMAIL in (POST /api/svc/mail).
export const notifyCustomerFallbackEmail = "";
export const customerStore = "sap";
export const portalApiUrl = "";
export const portalLasKey = "";
// The portal path through SAP (server/config.mjs sapPortalPath) is the server's: the browser never reads portal events or origins itself.
export const sapPortalPath = () => false;
export const portalJourneyKey = "";
export const portalIntegrationKey = "";
export const lasCallbackSecret = "";
