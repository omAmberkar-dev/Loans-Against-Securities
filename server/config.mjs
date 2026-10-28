/*
 * Everything the server reads from its environment, in one place. `npm start` and
 * `npm run dev` pass --env-file-if-exists=.env, so a local .env fills these in too;
 * variables already set in the shell win.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

export const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

export const distDir = path.join(rootDir, "dist");
export const port = Number(process.env.PORT || 3016);
export const demoPassword = process.env.LAS_DEMO_PASSWORD || "LasDemo!2026";
/* The shared-services API behind the Request vendor account screen (email verification
   and GSTIN lookup). The app id names this application to the email-verification service. */
export const sharedServicesUrl = (
  process.env.SHARED_SERVICES_URL || "https://fs-quad-shared.azurewebsites.net"
).replace(/\/+$/, "");
export const sharedServicesAppId = process.env.SHARED_SERVICES_APP_ID || "vss";
/* Who the Request customer account emails go to. The groups are the vendor app's Maker and
   Checker groups (its Configure Emails screen) reduced to a comma-separated list each; the
   defaults are the development test addresses. */
const emails = (value, fallback) =>
  (value || fallback)
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean);
export const notifyMakerEmails = emails(process.env.NOTIFY_MAKER_EMAILS, "neekhat.a@fourthsignal.com");
export const notifyCheckerEmails = emails(process.env.NOTIFY_CHECKER_EMAILS, "om.a@fourthsignal.com");
/* The customer's own email is used when there is one; this is the test fallback. */
export const notifyCustomerFallbackEmail = emails(process.env.NOTIFY_CUSTOMER_EMAIL, "neekhat.a@fourthsignal.com")[0];
/* Where Request customer account requests are kept: always SAP, the service ZFS_SD_LASWEB
   (registry key lasWeb). LAS keeps no database of its own (human, 2026-10-14), so there is no
   local store to choose instead. */
export const customerStore = "sap";
/* The Customer Onboarding portal's LAS API (its supplier-portal-backend las_integration.py):
   the applications customers submit there, which the LAS maker and checker review. Called
   from this server only; the key (the portal's LAS_INTEGRATION_KEY) goes in X-LAS-Key and
   never reaches the browser. */
export const portalApiUrl = (process.env.PORTAL_API_URL || "").replace(/\/+$/, "");
export const portalLasKey = process.env.PORTAL_LAS_KEY || "";
/* The other direction: the portal's backend reads a signed-in customer's loan journey from
   LAS (controllers/customer-portal.controller.mjs), sending this key in X-Portal-Key. The
   portal's .env holds the same value under the same name; the browser never sees it. */
export const portalJourneyKey = process.env.PORTAL_JOURNEY_KEY || "";
