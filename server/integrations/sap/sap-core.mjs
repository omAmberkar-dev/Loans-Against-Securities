/*
 * The SAP OData client's logic, without its transport. The transport is the connector chosen by
 * SAP_CONNECTION_MODE (connectors/, docs/SAP-CONNECTION-MODES.md): direct, bridge or relay; the tests
 * pass bare fakes. Nothing here imports node:* or reads process.env without checking it exists.
 *
 *   createSapClient(transport, options) → { sapRequest, sapGetRaw, resetSession }
 *
 *   transport  { send(url, { method, headers, body, rejectUnauthorized, timeoutMs }) → Promise<
 *                { status, headers, raw }> } where headers are lower-case, `set-cookie` an array;
 *              it resolves for every HTTP answer and rejects only when the request never completed.
 *              `cookies: false`: the transport cannot send or read cookies, so none are kept here.
 *              `authorize(service, headers)`: puts the SAP login on a request (the connector's
 *              credentials); without it the service's own authHeader is used.
 *              `missingTokenMessage()`: why a CSRF token could not be read, or "" (a relay that
 *              does not expose x-csrf-token): a save is then refused with it, never sent blind.
 *   options    loginMessage(service), unreachable(error) → text, blocked() → text | "" (a refused
 *              login: no further call reaches SAP until the user signs in again), onStatus(service,
 *              status) (to notice a 401), log(...) for the server log.
 *
 * Status contract (unchanged): 502 means the request never completed and is the only status
 * meaning "disconnected"; every other status is SAP's own answer.
 */

/** Browser-safe stand-ins for text that would otherwise carry the SAP hostname, IP, cookie or
 *  logon page into an HTTP response body. The raw text is logged. */
export const UNREACHABLE_MESSAGE = "The request to SAP did not complete (network, TLS or timeout). The connection detail is in the LAS server log.";
/* Why a request never completed, in words a user can act on: Node's own message names the
   SAP host or IP, so only its error code is read, and never passed on. A dropped VPN shows
   as a name that does not resolve or a connection that cannot be opened. */
export function unreachableReason(error) {
  const code = error?.code || "";
  if (/timed out/.test(error?.message || "")) return "SAP did not answer in time: the VPN may have dropped, or SAP is busy. Check that FortiVPN is connected and try again.";
  if (["ENOTFOUND", "EAI_AGAIN"].includes(code)) return "VPN not connected: the SAP server name could not be resolved. Connect FortiVPN and try again.";
  if (["ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH", "ENETDOWN"].includes(code))
    return "VPN not connected: no connection to the SAP server could be opened. Connect FortiVPN and try again (if it is connected, SAP itself may be down).";
  if (["ECONNRESET", "EPIPE", "ECONNABORTED"].includes(code) || /socket hang up/.test(error?.message || ""))
    return "The connection to SAP was dropped mid-request (the VPN may have disconnected). Check FortiVPN and try again.";
  if (/CERT|TLS|SSL/.test(code)) return "The secure (TLS) connection to SAP could not be set up.";
  return "";
}
/* SAP's 401: the user/password LAS signs in to SAP with was refused. Named plainly, since
   every retry with the same password counts towards SAP locking the user. */
export const sapLoginMessage = (service) =>
  `SAP login failed: SAP rejected the password for SAP user ${service.user || "(see config/sap-services.json)"} (HTTP 401). Correct ${service.passwordEnv || "the SAP password"} in .env and restart the LAS server. Do not retry with the same password: SAP locks the user after repeated failures.`;
/* SAP's 403 that is not an expired CSRF token: the user signed in but lacks the authorisation. */
export const sapForbiddenMessage = (service) =>
  `SAP refused access (HTTP 403): SAP user ${service.user || ""} is not authorised for this service (${service.key}). Ask the SAP basis team for the role, or check the SAP Gateway error log (/IWFND/ERROR_LOG).`;
export const NON_JSON_MESSAGE = "SAP answered with a response LAS could not read. The response is in the LAS server log; check the SAP Gateway error log (/IWFND/ERROR_LOG).";
/* SAP's 401 is its logon page ("Anmeldung fehlgeschlagen"): the user or password LAS signs in
   with was refused, for every service on that logon. Said as such, with the user and the .env
   variable to correct, never the password. */
export function logonRefusedMessage(service) {
  const who = service?.logon?.user ? ` as user ${service.logon.user}` : "";
  const where = service?.logon?.passwordEnv
    ? ` Check the password in ${service.logon.passwordEnv} (.env) and that the user is not locked or its password expired in SAP, then restart LAS.`
    : " Check the SAP user and password LAS signs in with.";
  return `SAP refused LAS's logon${who} (HTTP 401).${where}`;
}

/** The readable text of an OData error body: V4 error.message and error.details[], V2
 *  message.value and innererror.errordetails[]. Each distinct message once, in SAP's order. */
export function odataErrorMessage(body, fallback = "SAP refused the request without a readable message. Check the SAP Gateway error log (/IWFND/ERROR_LOG).") {
  const error = body?.error,
    messages = [];
  const add = (m) => {
    const text = typeof m === "string" ? m.trim() : typeof m?.value === "string" ? m.value.trim() : "";
    if (text && !messages.includes(text)) messages.push(text);
  };
  add(error?.message);
  for (const d of Array.isArray(error?.details) ? error.details : []) add(d?.message);
  for (const d of Array.isArray(error?.innererror?.errordetails) ? error.innererror.errordetails : []) add(d?.message);
  /* SAP often gives a message twice, once with its variables and once without ("No payment details
     entered for transaction 100111 9990" and "No payment details entered for transaction"):
     one whose text another already holds is said once (human, 2026-11-13: "dont show it twice"). */
  const norm = (t) => t.replace(/[.s]+$/, "").toLowerCase();
  const kept = messages.filter((m, i) => !messages.some((o, j) => j !== i && norm(o) !== norm(m) && norm(o).includes(norm(m))));
  return kept.length ? kept.join(" ") : fallback;
}

/* The service URL: its base, the path, the query and sap-client. */
export function serviceUrl(service, path, query) {
  const trimmed = String(path || "").replace(/^\/+/, "");
  const qs = query ? `${query}&sap-client=${service.client}` : `sap-client=${service.client}`;
  return `${service.base}${trimmed ? "/" + trimmed : "/"}?${qs}`;
}

const WRITE_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);
const env = (name) => (typeof process !== "undefined" && process.env ? process.env[name] : undefined);
/* SAP_TRACE=1 (Node only) prints every SAP call: service, method, path and query, the JSON body
   sent, and SAP's status and reply. Never the authorization header, cookies or the CSRF token. */
const trace = (...parts) => {
  if (env("SAP_TRACE") === "1") console.log("[SAP]", ...parts);
};
const clip = (v, n = 4000) => {
  const t = typeof v === "string" ? v : JSON.stringify(v);
  return t.length > n ? t.slice(0, n) + " …(" + t.length + " chars)" : t;
};
const header = (headers, name) => {
  const v = headers?.[name];
  return Array.isArray(v) ? v[0] : v;
};

export function createSapClient(transport, options = {}) {
  const {
    loginMessage = sapLoginMessage,
    // The connector's own words when it has them (connectors/*: relay not running, nobody in SAP Bridge, ...).
    unreachable = (error) => transport.unreachable?.(error) || unreachableReason(error) || UNREACHABLE_MESSAGE,
    blocked = () => "",
    onStatus = () => {},
    log = (...a) => console.error(...a),
    simulate,
  } = options;
  /* The connector's credentials put the login on each request (connectors/sap-credentials.mjs); a bare
     transport (the tests' fakes) falls back to the service's own authHeader. */
  const authorize = transport.authorize
    ? (service, headers) => transport.authorize(service, headers)
    : (service, headers) => {
        if (service.authHeader) headers.authorization = service.authHeader;
        return headers;
      };
  const keepsCookies = transport.cookies !== false;
  const sessions = new Map();
  const sessionFor = (key) => {
    let session = sessions.get(key);
    if (!session) sessions.set(key, (session = { cookies: new Map(), token: undefined }));
    return session;
  };
  const resetSession = (key) => (key === undefined ? sessions.clear() : sessions.delete(key));
  const storeCookies = (session, setCookie) => {
    if (!keepsCookies) return;
    for (const cookie of setCookie || []) {
      const [pair] = cookie.split(";");
      const index = pair.indexOf("=");
      if (index > 0) session.cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
    }
  };
  const withSession = (headers, session) => {
    if (!keepsCookies) return headers;
    const cookie = [...session.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (cookie) headers.cookie = cookie;
    return headers;
  };
  const refused = (message, status = 401) => ({ status, body: { error: { message: { value: message } } } });

  async function fetchCsrfToken(service) {
    const session = sessionFor(service.key);
    const headers = { "x-csrf-token": "Fetch", accept: "application/json" };
    authorize(service, headers);
    try {
      const res = await transport.send(serviceUrl(service, "", ""), { method: "GET", headers: withSession(headers, session), rejectUnauthorized: service.rejectUnauthorized, timeoutMs: service.timeoutMs });
      onStatus(service, res.status);
      storeCookies(session, res.headers["set-cookie"]);
      session.token = header(res.headers, "x-csrf-token");
    } catch {
      session.token = undefined;
    }
    return session.token;
  }

  /**
   * One call to SAP with credentials and CSRF token injected. `extraHeaders` adds request headers,
   * e.g. If-Match for a V4 PATCH or DELETE that carries the entity's @odata.etag.
   */
  async function sapRequest(service, method, path, query = "", body = undefined, extraHeaders = {}) {
    // A simulated service (closure-sim.mjs, dev only) never reaches SAP.
    if (service.simulated) return simulate ? simulate(service, method, path, query, body, extraHeaders) : refused("This service is simulated and no simulation is available here.", 503);
    const stop = blocked();
    if (stop) return refused(stop);
    const session = sessionFor(service.key);
    const needsToken = WRITE_METHODS.has(method);
    if (needsToken && !session.token) await fetchCsrfToken(service);
    if (needsToken && !session.token) {
      const why = transport.missingTokenMessage?.() || "";
      if (why) return refused(why, 503);
    }
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const attempt = async () => {
      const headers = { accept: "application/json", ...extraHeaders };
      authorize(service, headers);
      if (payload !== undefined) headers["content-type"] = "application/json";
      if (needsToken && session.token) headers["x-csrf-token"] = session.token;
      trace(`→ ${service.key} ${method} /${String(path || "").replace(/^\/+/, "")}${query ? "?" + decodeURIComponent(query) : ""}`, payload !== undefined ? "\n  body: " + payload : "");
      const started = Date.now();
      const res = await transport.send(serviceUrl(service, path, query), { method, headers: withSession(headers, session), body: payload, rejectUnauthorized: service.rejectUnauthorized, timeoutMs: service.timeoutMs });
      trace(`← ${service.key} ${method} HTTP ${res.status} in ${Date.now() - started} ms`, res.raw ? "\n  reply: " + clip(res.raw) : "");
      onStatus(service, res.status);
      storeCookies(session, res.headers["set-cookie"]);
      let parsed = {};
      // A non-JSON body is an SAP logon page or an ICM error page: it carries the hostname and
      // sometimes session detail, and must never reach a screen. Logged; a fixed sentence instead.
      try {
        parsed = res.raw ? JSON.parse(res.raw) : {};
      } catch {
        log(`SAP service "${service.key}" returned a non-JSON ${res.status} body:`, String(res.raw).slice(0, 500));
        parsed = { error: { message: { value: res.status === 401 ? logonRefusedMessage(service) : NON_JSON_MESSAGE } } };
      }
      if (res.status === 401) parsed = { error: { message: { value: loginMessage(service) } } };
      else if (res.status === 403 && parsed?.error?.message?.value === NON_JSON_MESSAGE) parsed = { error: { message: { value: sapForbiddenMessage(service) } } };
      return { status: res.status, body: parsed };
    };
    try {
      const first = await attempt();
      // A 403 on a write is SAP saying the CSRF token expired: refetch and retry exactly once.
      if (needsToken && first.status === 403) {
        await fetchCsrfToken(service);
        return await attempt();
      }
      /* A read SAP fails on its side (5xx) while a session is held: the session itself may be what
         is broken. A read changes nothing, so drop the session and read once more. */
      if (!needsToken && first.status >= 500 && keepsCookies && session.cookies.size) {
        log(`SAP service "${service.key}" ${method} ${path} answered ${first.status}; retrying once without its session.`);
        session.cookies.clear();
        session.token = undefined;
        return await attempt();
      }
      return first;
    } catch (error) {
      // The transport's own error may quote the SAP host or IP: logged, never passed on.
      log(`SAP service "${service.key}" ${method} ${path} did not complete:`, error?.message || String(error));
      return { status: 502, body: { error: { message: { value: unreachable(error) } } } };
    }
  }

  /* A read whose answer is not JSON (a service's $metadata, XML): its status and raw text, for
     LAS's own use only. A request that never completes is status 502 with no text. */
  async function sapGetRaw(service, path, accept = "application/xml") {
    if (blocked()) return { status: 401, raw: "" };
    const session = sessionFor(service.key);
    const headers = { accept };
    authorize(service, headers);
    try {
      const res = await transport.send(serviceUrl(service, path, ""), { method: "GET", headers: withSession(headers, session), rejectUnauthorized: service.rejectUnauthorized, timeoutMs: service.timeoutMs });
      trace(`← ${service.key} GET /${path} HTTP ${res.status} (raw, ${String(res.raw).length} chars)`);
      onStatus(service, res.status);
      storeCookies(session, res.headers["set-cookie"]);
      return { status: res.status, raw: res.raw };
    } catch (error) {
      log(`SAP service "${service.key}" GET ${path} did not complete:`, error?.message || String(error));
      return { status: 502, raw: "" };
    }
  }

  return { sapRequest, sapGetRaw, resetSession };
}
