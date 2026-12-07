/*
 * Every Notification Center push to the Customer Onboarding portal goes through here, on the LAS
 * server (human, 2026-11-16: "real time or reliable synchronization"): pushed at once, and when the
 * portal is down or does not answer, kept in the outbox (workspace/portal-outbox-store.mjs) and
 * pushed again: on the next push that goes through, and on a timer (startPortalOutbox, server
 * start). The portal dedupes on source_key, so a retry never makes a second notice.
 *
 * In relay mode the browser asks the backend (POST /api/svc/portal-notify), which delivers through
 * here, so the backend's outbox keeps what the portal did not take.
 *
 *   retried   no answer, a portal error (5xx; 503 while its table is missing), its key refused
 *             (fixed in .env), 408, 429, and a 404 with no word of the portal's own (a portal not
 *             yet updated: no such route). Given up after PORTAL_OUTBOX_MAX_DAYS (7) days, logged
 *   refused   anything else the portal refuses (400, 409, 422: the notice itself is wrong; 404 "No
 *             portal customer") is not kept: retrying it would never succeed. The caller gets the
 *             error, as before
 *   skipped   PORTAL_API_URL / PORTAL_LAS_KEY not set: nothing to deliver to, nothing kept
 *
 * Nothing here ever throws into an email or an approval: approval-mail.mjs pushPortalNotice
 * catches. Only the source key and portal id are logged, never the content.
 */
import { randomUUID } from "node:crypto";
import { portalApiUrl, portalLasKey } from "../config.mjs";
import { readOutbox, updateOutbox } from "../workspace/portal-outbox-store.mjs";
import { pushNotification } from "./portal.mjs";

const DAY = 86400000;
const maxAgeMs = () => (Number(process.env.PORTAL_OUTBOX_MAX_DAYS) > 0 ? Number(process.env.PORTAL_OUTBOX_MAX_DAYS) : 7) * DAY;
const retryEveryMs = () => (Number(process.env.PORTAL_OUTBOX_RETRY_MS) > 0 ? Number(process.env.PORTAL_OUTBOX_RETRY_MS) : 60000);
/* 1, 2, 4, ... minutes after each failure, at most an hour. */
const backoff = (attempts) => Math.min(60000 * 2 ** Math.max(0, attempts - 1), 3600000);
const RETRIED = new Set([408, 429]);
export const retryable = (e) => !e?.status || e.status >= 500 || RETRIED.has(e.status) || (e.status === 404 && /^HTTP 404$/.test(e.message));
const connected = () => !!(portalApiUrl && portalLasKey);

/* Keeps one push for later (one per source_key: a newer one replaces it). */
async function enqueue(body, error, now = Date.now()) {
  await updateOutbox((items) => {
    const before = items.find((i) => i.source_key === body.source_key);
    const item = {
      id: randomUUID(),
      source_key: body.source_key,
      portal_id: body.portal_id,
      body,
      queuedAt: before?.queuedAt || new Date(now).toISOString(),
      attempts: (before?.attempts || 0) + 1,
      nextAt: new Date(now + backoff((before?.attempts || 0) + 1)).toISOString(),
      lastError: String(error || "").slice(0, 300),
    };
    return [...items.filter((i) => i.source_key !== body.source_key), item];
  });
}

let flushing = null;
/*
 * Pushes what the outbox holds: the items due (all of them with `force`, after a push went
 * through). { delivered, dropped, waiting }. One flush at a time in this process.
 */
export function flushOutbox({ force = false, now = Date.now } = {}) {
  if (!flushing)
    flushing = (async () => {
      if (!connected()) return { delivered: 0, dropped: 0, waiting: readOutbox().length };
      const due = readOutbox().filter((i) => force || Date.parse(i.nextAt) <= now());
      const outcome = new Map();
      for (const item of due) {
        try {
          await pushNotification(item.body);
          outcome.set(item.id, { done: true });
        } catch (e) {
          const tooOld = now() - Date.parse(item.queuedAt) > maxAgeMs();
          outcome.set(item.id, retryable(e) && !tooOld ? { error: e.message } : { drop: e.message });
        }
      }
      let delivered = 0,
        dropped = 0;
      const items = due.length
        ? await updateOutbox((list) =>
            list.flatMap((i) => {
              const o = outcome.get(i.id); // a newer push of the same key (another id) is kept as it is
              if (!o) return [i];
              if (o.done) {
                delivered++;
                console.log(`PORTAL_NOTIFICATION_DELIVERED ${i.source_key} portal=${i.portal_id} after ${i.attempts} failed attempt(s)`);
                return [];
              }
              if (o.drop) {
                dropped++;
                console.error(`PORTAL_NOTIFICATION_DROPPED ${i.source_key} portal=${i.portal_id}: ${o.drop}`);
                return [];
              }
              return [{ ...i, attempts: i.attempts + 1, nextAt: new Date(now() + backoff(i.attempts + 1)).toISOString(), lastError: String(o.error).slice(0, 300) }];
            }),
          )
        : readOutbox();
      return { delivered, dropped, waiting: items.length };
    })().finally(() => (flushing = null));
  return flushing;
}

/*
 * One notice to the portal: { pushed, id? } | { duplicate: true } | { queued: true, error } |
 * { skipped }. A refusal that a retry cannot fix throws, as pushNotification does.
 */
export async function deliverNotice(body, { now = Date.now } = {}) {
  // The notice as a SAP event too (sap/notice-event.mjs), the way the agreement's notice goes: written in the background, whether or
  // not the portal takes the push now; a failed write is logged and never holds the push.
  void import("./sap/notice-event.mjs")
    .then((m) => m.recordNoticeEvent(body))
    .catch((e) => console.error(`PORTAL_NOTICE_EVENT_FAILED ${body?.source_key || ""}: ${e.message}`));
  if (!connected()) {
    console.debug(`PORTAL_NOTIFICATION_SKIPPED ${body?.source_key || ""}: PORTAL_API_URL / PORTAL_LAS_KEY not set`);
    return { skipped: "the portal is not connected" };
  }
  let answer;
  try {
    answer = await pushNotification(body);
  } catch (e) {
    if (!retryable(e)) throw e;
    await enqueue(body, e.message, now());
    console.error(`PORTAL_NOTIFICATION_QUEUED ${body.source_key} portal=${body.portal_id}: ${e.message}`);
    return { queued: true, error: e.message };
  }
  // The portal answers: what waits for it goes now, in the background.
  try {
    if (readOutbox().length) flushOutbox({ force: true, now }).catch((e) => console.error(`PORTAL_OUTBOX_FLUSH_FAILED ${e.message}`));
  } catch (e) {
    console.error(`PORTAL_OUTBOX_FLUSH_FAILED ${e.message}`);
  }
  return answer;
}

/* The retry timer, from server start (index.mjs). Returns its stop. */
export function startPortalOutbox({ log = console } = {}) {
  if (!connected()) return () => {};
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      if (readOutbox().length) {
        const r = await flushOutbox();
        if (r.delivered || r.dropped) log.log(`PORTAL_OUTBOX delivered=${r.delivered} dropped=${r.dropped} waiting=${r.waiting}`);
      }
    } catch (e) {
      log.error(`PORTAL_OUTBOX_FLUSH_FAILED ${e.message}`);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(tick, retryEveryMs());
  timer.unref();
  const first = setTimeout(tick, 5000);
  first.unref();
  return () => {
    clearInterval(timer);
    clearTimeout(first);
  };
}
