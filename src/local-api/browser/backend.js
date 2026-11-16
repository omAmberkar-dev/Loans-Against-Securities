/*
 * The LAS backend, as the browser stand-ins below call it: one JSON call, its failure rethrown with
 * what the backend said (the message and status, and TPI's fields / unanswered when present).
 */
import { apiFetch } from "../../api/client.js";
import { DomainError } from "../../../server/services/errors.mjs";

export async function backend(path, payload) {
  const r = await apiFetch(path, payload === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  let d = null;
  try {
    d = await r.json();
  } catch {
    d = null;
  }
  if (!r.ok) {
    const e = new DomainError(d?.error || `The LAS backend refused this (HTTP ${r.status}).`, r.status);
    if (d?.fields) e.fields = d.fields;
    if (d?.unanswered) e.unanswered = true;
    e.body = d;
    throw e;
  }
  return d;
}
