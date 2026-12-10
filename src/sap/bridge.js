/*
 * SAP Bridge, the browser's part (docs/SAP-CONNECTION-MODES.md, phase 2; the Bridge guide's Part B).
 *
 * When the backend's SAP_CONNECTION_MODE is bridge, its SAP calls go through the machine of the person using LAS,
 * where the SAP Bridge desktop app runs on the VPN. The backend finds that machine by the person's email, which every
 * API call carries in X-Bridge-User (api/client.js). The email is a per-browser setting (localStorage), not the
 * sign-in: LAS's role accounts are shared, a bridge belongs to a person (decision Q3c). Empty: no header.
 *
 * The browser still never calls SAP or the bridge: only this header, and GET /bridge/status for the chip.
 */
import { useSyncExternalStore } from "react";
import { apiBase } from "../api/base.js";

const EMAIL_KEY = "las-sap-bridge-email";
export const BRIDGE_CHANGED_EVENT = "las-sap-bridge-changed";
export const BRIDGE_HEADER = "X-Bridge-User";
/* Fired by the sign-in page when no email is set: the chip opens its popover so the person can enter it. */
export const BRIDGE_PROMPT_EVENT = "las-sap-bridge-prompt";

export const isValidBridgeEmail = (value) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(value ?? "").trim());

export function readBridgeEmail() {
  try {
    const stored = window.localStorage.getItem(EMAIL_KEY);
    return stored && isValidBridgeEmail(stored) ? stored : null;
  } catch {
    return null;
  }
}

/* Saves the email (trimmed, lower-cased) or clears it with null / "". A typo is refused: false, nothing saved. */
export function writeBridgeEmail(email) {
  const value = String(email ?? "").trim().toLowerCase();
  if (value && !isValidBridgeEmail(value)) return false;
  try {
    if (value) window.localStorage.setItem(EMAIL_KEY, value);
    else window.localStorage.removeItem(EMAIL_KEY);
  } catch {
    // no storage (private mode): nothing saved, no header sent
  }
  window.dispatchEvent(new Event(BRIDGE_CHANGED_EVENT));
  return true;
}

/* The header for one API call: only when an email is set. */
export function bridgeHeaders() {
  const email = typeof window === "undefined" ? null : readBridgeEmail();
  return email ? { [BRIDGE_HEADER]: email } : {};
}

function subscribe(onChange) {
  window.addEventListener(BRIDGE_CHANGED_EVENT, onChange);
  window.addEventListener("storage", onChange); // another tab changed it
  return () => {
    window.removeEventListener(BRIDGE_CHANGED_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/* The email saved in this browser, or null, kept in step across tabs. */
export const useBridgeEmail = () => useSyncExternalStore(subscribe, readBridgeEmail, () => null);

/* "unavailable" (this backend has no SAP Bridge: another mode, or not reachable), "connected" or "disconnected".
   No sign-in: the answer is only a yes or no. A real boolean is required, so a page answering 200 is never a bridge. */
export async function fetchBridgeStatus(email, { fetchImpl = fetch, base = apiBase() } = {}) {
  try {
    const r = await fetchImpl(`${base}/bridge/status?email=${encodeURIComponent(email || "-")}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return "unavailable";
    const body = await r.json();
    if (typeof body?.connected !== "boolean") return "unavailable";
    return body.connected ? "connected" : "disconnected";
  } catch {
    return "unavailable";
  }
}
