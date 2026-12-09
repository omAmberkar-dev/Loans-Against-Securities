/*
 * Everything the server reads from its environment, in one place. `npm start` and
 * `npm run dev` pass --env-file-if-exists=.env, so a local .env fills these in too;
 * variables already set in the shell win.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { urlConfigOn, urlOf, urlRow } from "./integrations/url-config.mjs";

export const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

/* The port LAS listens on: .env PORT and nothing else (human, 2026-11-11: "get the port number in
   the .env and only pass the reference"). No default: a missing or bad PORT stops the start
   (index.mjs) rather than LAS opening on a port nobody configured. */
export const port = Number(process.env.PORT);
export const portProblem = () =>
  Number.isInteger(port) && port > 0 && port < 65536 ? "" : `PORT is not set to a port number in .env (it is "${process.env.PORT ?? ""}"). Set e.g. PORT=3017 and start again.`;
/* Once the server reads its addresses from SAP (SAP only, integrations/url-config.mjs) APP_URL is the row LINK /
   APP_URL of the URL master and .env APP_URL is not read; without the row, links use the frontend on this machine
   or the address the user opened LAS at (http/request.mjs), as without APP_URL before. */
const fePort = () => (/^\d+$/.test(String(process.env.FE_PORT || "").trim()) ? String(process.env.FE_PORT).trim() : "");
const configuredAppUrl = () => (urlConfigOn() ? urlRow("LINK", "APP_URL")?.url || "" : process.env.APP_URL || "").trim();
export const appUrlSet = () => !!configuredAppUrl();
export const appUrl = () => (configuredAppUrl() || (fePort() ? `http://127.0.0.1:${fePort()}` : "")).trim().replace(/\/+$/, "");
export const demoPassword = process.env.LAS_DEMO_PASSWORD || "LasDemo!2026";
/* The shared-services API behind the Request vendor account screen (email verification
   and GSTIN lookup). The app id names this application to the email-verification service.
   SAP only: the row SHARED / SHARED_SERVICES of the URL master (refused, naming the key, without it). */
export const sharedServicesUrl = () =>
  (urlConfigOn() ? urlOf("SHARED", "SHARED_SERVICES") : process.env.SHARED_SERVICES_URL || "https://fs-quad-shared.azurewebsites.net").replace(/\/+$/, "");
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

/* Agreement signing, contract v2 (docs/LAS-AGREEMENT-INTEGRATION.md of the portal). The portal's backend calls
   /api/integrations/customer-portal/v1 with this static key in X-Integration-Key (the portal's
   LAS_CENTRAL_INTEGRATION_KEY); LAS pushes its "agreement sent" notice to the portal signed with
   LAS_CALLBACK_SECRET (HMAC-SHA256 of the raw body, X-LAS-Signature). Unset, each refuses with a 503. */
export const portalIntegrationKey = process.env.LAS_CENTRAL_INTEGRATION_KEY || "";
export const lasCallbackSecret = process.env.LAS_CALLBACK_SECRET || "";

/* SAP is the default (AGENTS.md: all storage on SAP). The portal path through SAP (2026-11-27): what LAS and the Customer Onboarding
   portal exchange (returns, events, documents) goes through SAP tables (T024/T025, T030, T017). On unless PORTAL_PATH_SAP is set to
   off/false/0/no. */
const offSwitch = (name) => /^(0|false|off|no)$/i.test(String(process.env[name] || "").trim());
export const sapPortalPath = () => !offSwitch("PORTAL_PATH_SAP");

/* LAS's own stores in SAP (AGENTS.md; table layouts: T076–T078, integrations/sap/table-layouts.mjs). On unless LAS_SAP_STORES is set
   to off/false/0/no. */
export const sapStores = () => !offSwitch("LAS_SAP_STORES");

/* Portal drawdowns on SAP need seven Portal* columns on T004 that SAP does not have yet (docs/abap/ZFS_LAS_WEB_T004-portal-drawdown.md). Until they
   exist, LAS_SAP_STORES=on alone must not move them: this second switch, LAS_SAP_PORTAL_DRAWDOWNS=on, is set once $metadata shows the columns. */
export const sapPortalDrawdowns = () => sapStores() && /^(1|true|on|yes|sap)$/i.test(String(process.env.LAS_SAP_PORTAL_DRAWDOWNS || "").trim());

/* The maker-to-checker send on the application row (T001 SentToCheckerBy/At, exposed 2026-12-03): with LAS_SAP_STORES=on and LAS_SAP_SENT_TO_CHECKER=on it is
   kept in SAP, otherwise in data/sent-to-checker.json. The second switch lets the first stay on while the columns are not live in a given system. */
export const sapSentToChecker = () => sapStores() && /^(1|true|on|yes|sap)$/i.test(String(process.env.LAS_SAP_SENT_TO_CHECKER || "").trim());
