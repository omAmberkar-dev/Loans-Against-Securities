/*
 * The call to the identity-verification service (services/identity-verification.mjs). Its
 * URLs are the TPI group rows of SAP's URL master (ZFS_LAS_WEB_URLM), one per check (PAN, GSTIN,
 * AADHAAR, DEMAT, UDYAM and BANK), read at start and on "Reload addresses" in Settings. The JSON file
 * config/verification-services.json is read only when the URL master is off (VERIFICATION_SERVICES_CONFIG
 * names another file instead).
 *
 * Resolves to { status, body }, or to null when the service could not be reached or did not
 * answer JSON. The number is never logged.
 */
import { readFileSync } from "node:fs";
import { DomainError } from "../services/errors.mjs";
import { urlConfigOn, urlOf } from "./url-config.mjs";

const configFile = () => process.env.VERIFICATION_SERVICES_CONFIG || new URL("../../config/verification-services.json", import.meta.url);

/* The URL of a check: its row of group TPI in SAP's URL master once the server reads addresses from SAP
   (integrations/url-config.mjs, SAP only), else the file as it is now (tests, scripts). */
export function serviceUrl(type) {
  if (urlConfigOn()) return urlOf("TPI", type);
  let services;
  try {
    services = JSON.parse(readFileSync(configFile(), "utf8"));
  } catch (e) {
    throw new DomainError(`The verification services file could not be read (${e.message}).`, 503);
  }
  const url = typeof services?.[type] === "string" ? services[type].trim() : "";
  if (!/^https?:\/\//.test(url)) throw new DomainError(`No verification service is set up for ${type} in the TPI group of SAP's URL master (ZFS_LAS_WEB_URLM).`, 503);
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
