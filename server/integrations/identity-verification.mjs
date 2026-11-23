/*
 * The call to the identity-verification service (services/identity-verification.mjs). Its
 * URLs are config/verification-services.json, one per check ({ "PAN": "<url>", "GSTIN":
 * "<url>", "AADHAAR": "<url>", "DEMAT", "UDYAM" and "BANK" likewise), read on every call so a change to the file applies at once,
 * without a restart. VERIFICATION_SERVICES_CONFIG names another file instead.
 *
 * Resolves to { status, body }, or to null when the service could not be reached or did not
 * answer JSON. The number is never logged.
 */
import { readFileSync } from "node:fs";
import { DomainError } from "../services/errors.mjs";

const configFile = () => process.env.VERIFICATION_SERVICES_CONFIG || new URL("../../config/verification-services.json", import.meta.url);

/* The URL of a check, from the file as it is now. */
export function serviceUrl(type) {
  let services;
  try {
    services = JSON.parse(readFileSync(configFile(), "utf8"));
  } catch (e) {
    throw new DomainError(`The verification services file could not be read (${e.message}).`, 503);
  }
  const url = typeof services?.[type] === "string" ? services[type].trim() : "";
  if (!/^https?:\/\//.test(url)) throw new DomainError(`No verification service is set up for ${type} in config/verification-services.json.`, 503);
  return url;
}

export async function callVerification(type, body, { timeout = 20000 } = {}) {
  const url = serviceUrl(type);
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    const json = await r.json().catch(() => undefined);
    return json === undefined ? null : { status: r.status, body: json };
  } catch {
    return null;
  }
}
