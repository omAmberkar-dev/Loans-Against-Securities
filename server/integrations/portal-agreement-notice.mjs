/*
 * The "agreement sent" notice to the Customer Onboarding portal (contract v2 section 2; human, 2026-11-18).
 * When the checker's Approve offers an agreement (sap/sanction-agreement.mjs offerAgreement), LAS Central tells
 * the portal, which moves the customer to "sign your agreement":
 *
 *   POST {PORTAL_API_URL}/integrations/las/events        X-LAS-Signature: sha256=<hex HMAC-SHA256(LAS_CALLBACK_SECRET, body)>
 *   { contract_version, event_id, event_type: "las.agreement.sent.v1", occurred_at, source_system: "LAS-Central",
 *     customer_id, agreement_id, version, reissue }
 *
 * Delivery is durable (the notice is kept in workspace/portal-agreement-store.mjs before it is sent) and retried:
 *   delivered   2xx (the portal answers accepted, or accepted + gated:false for a customer past onboarding)
 *   retried     409 customer_not_ready (the portal has not approved the customer yet: ordering), 401, 408, 429, 5xx,
 *               no answer; after 2^n seconds, at most 15 minutes, up to MAX_ATTEMPTS (20), then dead
 *   dead        404 customer_not_found, 422 invalid_event, any other 4xx: retrying cannot fix it (logged; the
 *               notice status says so and resendNotice sends it again)
 * The body is serialised once and the same bytes are sent each time, so the portal's digest never disagrees.
 * A notice being sent is leased (lockedUntil), so one that died mid-send is taken up again, not stranded.
 * Not connected (PORTAL_API_URL or LAS_CALLBACK_SECRET unset): the notice waits, nothing is lost.
 */
import { createHmac, randomUUID } from "node:crypto";
import { lasCallbackSecret, portalApiUrl } from "../config.mjs";
import { readStore, updateStore } from "../workspace/portal-agreement-store.mjs";

export const MAX_ATTEMPTS = 20;
const LEASE_MS = 60000;
const TIMEOUT_MS = 10000;
const KEEP_DAYS = 30;
export const backoffSeconds = (attempts) => Math.min(900, 2 ** Math.max(1, attempts));
const connected = () => !!(portalApiUrl && lasCallbackSecret);
export const sign = (body, secret = lasCallbackSecret) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

/* Queues the notice of `agreementId` (once: a live notice for it is the notice), and sends it now. */
export async function queueSentNotice({ customerId, agreementId, version, reissue = false }, { now = Date.now(), send = true, wait = false, fetchImpl } = {}) {
  const eventId = randomUUID();
  const body = JSON.stringify({
    contract_version: "1.0",
    event_id: eventId,
    event_type: "las.agreement.sent.v1",
    occurred_at: new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z"),
    source_system: "LAS-Central",
    customer_id: Number(customerId),
    agreement_id: agreementId,
    version: Number(version) || 1,
    reissue: !!reissue,
  });
  const notice = await updateStore((st) => {
    const live = st.notices.find((n) => n.agreementId === agreementId && n.state !== "dead");
    if (live) return live;
    const n = { eventId, agreementId, customerId: String(customerId), body, state: "pending", attempts: 0, nextAt: new Date(now).toISOString(), createdAt: new Date(now).toISOString(), lastError: "" };
    st.notices.push(n);
    return n;
  });
  // Sent in the background: the checker's Approve never waits on the portal. `wait` (tests) waits for it.
  if (send) {
    const sending = flushNotices({ now: () => now, ...(fetchImpl && { fetchImpl }) }).catch((e) => console.error(`PORTAL_AGREEMENT_NOTICE_FLUSH_FAILED ${e.message}`));
    if (wait) await sending;
  }
  return notice;
}

/* Is this answer worth another try? */
export function retryable(status, code) {
  if (!status) return true;
  if (status === 409) return code === "customer_not_ready";
  return status >= 500 || [401, 408, 429].includes(status);
}

async function post(notice, fetchImpl) {
  const r = await fetchImpl(`${portalApiUrl}/integrations/las/events`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-LAS-Signature": sign(notice.body), Accept: "application/json" },
    body: notice.body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const answer = await r.json().catch(() => ({}));
  return { status: r.status, code: answer?.code || answer?.error_code || "", message: String(answer?.error || "").slice(0, 200) };
}

let flushing = null;
/* Sends every notice due. { delivered, retrying, dead }. One flush at a time in this process; a lease covers the rest. */
export function flushNotices({ now = Date.now, fetchImpl = fetch } = {}) {
  if (!flushing)
    flushing = (async () => {
      if (!connected()) return { delivered: 0, retrying: 0, dead: 0, skipped: "not connected" };
      const t0 = now();
      // Take the due notices under a lease, in one write.
      const due = await updateStore((st) => {
        const mine = st.notices.filter(
          (n) => (n.state === "pending" || n.state === "sending") && Date.parse(n.nextAt) <= t0 && !(n.lockedUntil && Date.parse(n.lockedUntil) > t0),
        );
        for (const n of mine) {
          n.state = "sending";
          n.lockedUntil = new Date(t0 + LEASE_MS).toISOString();
        }
        return mine.map((n) => ({ ...n }));
      });
      const out = { delivered: 0, retrying: 0, dead: 0 };
      for (const n of due) {
        let res;
        try {
          res = await post(n, fetchImpl);
        } catch (e) {
          res = { status: 0, code: "", message: e.name === "TimeoutError" ? "no answer within 10 s" : e.message };
        }
        const ok = res.status >= 200 && res.status < 300;
        const attempts = n.attempts + 1;
        const retry = !ok && retryable(res.status, res.code) && attempts < MAX_ATTEMPTS;
        await updateStore((st) => {
          const m = st.notices.find((x) => x.eventId === n.eventId);
          if (!m) return;
          delete m.lockedUntil;
          m.attempts = attempts;
          m.lastError = ok ? "" : `HTTP ${res.status || "-"} ${res.code || res.message}`.trim();
          m.lastAt = new Date(now()).toISOString();
          if (ok) m.state = "delivered";
          else if (retry) {
            m.state = "pending";
            m.nextAt = new Date(now() + backoffSeconds(attempts) * 1000).toISOString();
          } else m.state = "dead";
        });
        if (ok) out.delivered++;
        else if (retry) out.retrying++;
        else {
          out.dead++;
          console.error(`PORTAL_AGREEMENT_NOTICE_DEAD ${n.agreementId} customer=${n.customerId} after ${attempts} attempt(s): HTTP ${res.status || "-"} ${res.code || res.message}`);
        }
      }
      return out;
    })().finally(() => (flushing = null));
  return flushing;
}

/* The notice of an agreement as the staff see it: { state: pending|sending|delivered|dead, attempts, lastError, at } | null. */
export function noticeStatus(agreementId, store = readStore()) {
  const n = [...store.notices].reverse().find((x) => x.agreementId === agreementId);
  return n ? { state: n.state, attempts: n.attempts, lastError: n.lastError || "", at: n.lastAt || n.createdAt } : null;
}

/* A dead notice sent again: a fresh notice for the same agreement. */
export async function resendNotice(agreementId, opts) {
  const dead = [...readStore().notices].reverse().find((n) => n.agreementId === agreementId && n.state === "dead");
  if (!dead) return null;
  const parsed = JSON.parse(dead.body);
  return queueSentNotice({ customerId: dead.customerId, agreementId, version: parsed.version, reissue: parsed.reissue }, opts);
}

/* The retry timer, from server start (index.mjs); also drops delivered notices after KEEP_DAYS. Returns its stop. */
export function startAgreementNotices({ log = console, env = process.env } = {}) {
  const every = Number(env.LAS_AGREEMENT_NOTICE_MS) > 0 ? Number(env.LAS_AGREEMENT_NOTICE_MS) : 30000;
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      const st = readStore();
      if (st.notices.some((n) => n.state !== "delivered" && n.state !== "dead")) {
        const r = await flushNotices();
        if (r.delivered || r.dead) log.log(`PORTAL_AGREEMENT_NOTICES delivered=${r.delivered} retrying=${r.retrying} dead=${r.dead}`);
      }
      const cutoff = Date.now() - KEEP_DAYS * 86400000;
      if (st.notices.some((n) => n.state === "delivered" && Date.parse(n.lastAt || n.createdAt) < cutoff))
        await updateStore((s) => {
          s.notices = s.notices.filter((n) => !(n.state === "delivered" && Date.parse(n.lastAt || n.createdAt) < cutoff));
        });
    } catch (e) {
      log.error(`PORTAL_AGREEMENT_NOTICES_FAILED ${e.message}`);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(tick, every);
  timer.unref();
  const first = setTimeout(tick, 5000);
  first.unref();
  return () => {
    clearInterval(timer);
    clearTimeout(first);
  };
}
