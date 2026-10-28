import { timingSafeEqual } from "node:crypto";
import { portalJourneyKey } from "../config.mjs";
import { DomainError } from "../services/index.mjs";

export const PORTAL_KEY_HEADER = "x-portal-key";

/* The Customer Onboarding portal's backend calling the customer journey API: no session,
   its shared key in X-Portal-Key instead (PORTAL_JOURNEY_KEY in both apps' .env), compared
   in constant time. Unset here is a 503 that says what to fix; a wrong key is a 401. */
export function requirePortalKey(req) {
  if (!portalJourneyKey)
    throw new DomainError("The customer journey API is not set up: PORTAL_JOURNEY_KEY is missing from LAS's .env.", 503);
  const given = Buffer.from(String(req.headers[PORTAL_KEY_HEADER] || ""));
  const expected = Buffer.from(portalJourneyKey);
  if (given.length !== expected.length || !timingSafeEqual(given, expected))
    throw new DomainError("Invalid or missing X-Portal-Key.", 401);
}
