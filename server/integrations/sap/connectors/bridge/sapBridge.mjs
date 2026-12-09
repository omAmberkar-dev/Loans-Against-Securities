// VENDORED: do not edit here. See VENDORED.md (source, version, how to re-copy).
// Types stripped by Node's stripTypeScriptTypes (whitespace keeps the original columns).
/**
 * SAP Bridge relay for Node: route this server's SAP calls through a teammate's machine.
 *
 * A cloud-hosted copy of this server cannot reach SAP (VPN / hosts file). The SAP Bridge desktop app on a
 * teammate's machine, which can, keeps an outbound WebSocket open to /bridge/connect. While a request carries
 * that teammate's email in the X-Bridge-User header, this server's SAP calls for that request are sent down
 * that socket and performed on their machine. Requests without the header call SAP directly.
 *
 * Protocol (v1): see docs/PROTOCOL.md in the sap-bridge repo. This file is a port of relay/sap_bridge_relay.
 * The only dependency is `ws` (pin an exact version).
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
                                                                         
import { WebSocket, WebSocketServer } from 'ws';

export const PROTOCOL_VERSION = 1;
export const MAX_FRAME_BYTES = 64 * 1024 * 1024; // the protocol's cap for one message
export const REPLACED_CLOSE_CODE = 4000; // sent to a connection that a newer one for the same email replaced
export const USER_HEADER = 'x-bridge-user';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const PING_INTERVAL_MS = 20_000;
const HELLO_TIMEOUT_MS = 15_000;
const TIMEOUT_GRACE_MS = 5_000; // the machine enforces the call's timeout itself; this covers the round trip
const DEFAULT_TIMEOUT_MS = 120_000;

export function normalizeEmail(email         )         {
  return typeof email === 'string' ? email.trim().toLowerCase() : '';
}

// ---- errors --------------------------------------------------------------------------------------------
// `status` / `code` say how this server should answer its own caller (see bridgeErrorHandler).

export class BridgeError extends Error {
  status = 502;
  code = 'bridge_error';
  constructor(message        ) {
    super(message);
    this.name = new.target.name;
  }
}

export class BridgeNotConnected extends BridgeError {
           status = 503;
           code = 'bridge_not_connected';
  constructor() {
    super('Connect your machine in SAP Bridge to use SAP from this app.');
  }
}

export class BridgeDisconnected extends BridgeError {
           status = 502;
           code = 'bridge_disconnected';
}

export class BridgeTimeout extends BridgeError {
           status = 504;
           code = 'bridge_timeout';
}

/** The desktop app could not perform the call (host_not_allowed, sap_unreachable, timeout, ...). */
export class BridgeRemoteError extends BridgeError {
  constructor(code        , message        ) {
    super(message);
    this.code = code;
    if (code === 'timeout') this.status = 504;
  }
}

// ---- the registry: one live connection per email ----------------------------------------------------------

                                 
                 
                                                                                
                                  
               
 

                                
                 
                                                  
              
                                   
                             
                     
                       
 

                   
                                          
                             
 

                      
                
                
                 
                        
                                
                          
 

function failAll(conn            , error       )       {
  const waiting = [...conn.pending.values()];
  conn.pending.clear();
  for (const call of waiting) call.reject(error);
}

                                        
                          
                          
                          
                                                                                                  
                         
 

export class BridgeRegistry {
                   connections = new Map                    ();
                   pingIntervalMs        ;
                   helloTimeoutMs        ;
                   timeoutGraceMs        ;
                   wss                 ;

  constructor(options                        = {}) {
    this.pingIntervalMs = options.pingIntervalMs ?? PING_INTERVAL_MS;
    this.helloTimeoutMs = options.helloTimeoutMs ?? HELLO_TIMEOUT_MS;
    this.timeoutGraceMs = options.timeoutGraceMs ?? TIMEOUT_GRACE_MS;
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: options.maxFrameBytes ?? MAX_FRAME_BYTES, // a bigger message makes ws close the socket (1009)
      perMessageDeflate: false,
      clientTracking: false,
    });
  }

  isConnected(email        )          {
    return this.connections.has(normalizeEmail(email));
  }

  connectedEmails()           {
    return [...this.connections.keys()].sort();
  }

  /**
   * Accepts the desktop app's WebSocket on `path`. Call once with the app's underlying http.Server
   * (`app.listen(...)` returns it for Express; `fastify.server`, `app.getHttpServer()` for Nest, ...).
   * Upgrades for other paths are left to your other 'upgrade' listeners (socket.io, a dev server, ...); if this
   * is the only listener, they are closed, which is what Node does by itself when nobody listens.
   */
  attach(server        , path = '/bridge/connect')       {
    server.on('upgrade', (req, socket, head) => {
      if (new URL(req.url ?? '/', 'http://localhost').pathname !== path) {
        if (server.listenerCount('upgrade') === 1) socket.destroy();
        return;
      }
      this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws));
    });
  }

  /** `GET /bridge/status?email=...` -> `{"connected": boolean}`. Works as an Express handler or in raw http. */
  statusHandler = (req                 , res                )       => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const header = req.headers[USER_HEADER];
    const email = url.searchParams.get('email') || (Array.isArray(header) ? header[0] : header) || '';
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ connected: this.isConnected(email) }));
  };

  // ---- the socket ----------------------------------------------------------------------------------------

          onConnection(ws           )       {
    ws.on('error', () => {}); // a 'close' always follows; an unhandled 'error' would crash the process

    let conn                    = null;
    let refused = false;

    const reject = (code        , message        )       => {
      refused = true;
      clearTimeout(helloTimer);
      try {
        ws.send(JSON.stringify({ type: 'reject', code, message }), () => ws.close(1008));
      } catch {
        ws.terminate();
      }
    };

    const helloTimer = setTimeout(() => reject('bad_hello', 'Expected a hello frame.'), this.helloTimeoutMs);

    ws.on('message', (data, isBinary) => {
      if (refused) return;
      if (conn) {
        if (!isBinary) this.dispatch(conn, data.toString());
        return;
      }

      clearTimeout(helloTimer);
      const hello = isBinary ? null : parseHello(data.toString());
      if (!hello) return reject('bad_hello', 'Expected a hello frame with a valid email.');

      const accepted             = { ...hello, ws, pending: new Map() };
      conn = accepted;

      const previous = this.connections.get(accepted.email);
      this.connections.set(accepted.email, accepted);
      if (previous) {
        failAll(previous, new BridgeDisconnected('Replaced by a newer connection.'));
        previous.ws.close(REPLACED_CLOSE_CODE, 'replaced');
      }

      ws.send(JSON.stringify({ type: 'welcome', v: PROTOCOL_VERSION, email: accepted.email }));
      accepted.pinger = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping', t: Date.now() }));
      }, this.pingIntervalMs);
      accepted.pinger.unref();
    });

    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (!conn) return;
      clearInterval(conn.pinger);
      if (this.connections.get(conn.email) === conn) this.connections.delete(conn.email);
      failAll(conn, new BridgeDisconnected('The SAP Bridge connection closed.'));
    });
  }

          dispatch(conn            , raw        )       {
    let frame                         ;
    try {
      const parsed          = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return;
      frame = parsed                           ;
    } catch {
      return;
    }

    const call = conn.pending.get(String(frame.id ?? ''));
    if (!call) return; // a pong, or a late answer to a call we already gave up on

    if (frame.type === 'response') {
      const headers                         = {};
      if (typeof frame.headers === 'object' && frame.headers !== null) {
        for (const [name, value] of Object.entries(frame.headers)) headers[name] = String(value);
      }
      const status = Number(frame.status);
      call.resolve({
        status: Number.isInteger(status) ? status : 502,
        headers,
        body: Buffer.from(typeof frame.bodyB64 === 'string' ? frame.bodyB64 : '', 'base64'),
      });
    } else if (frame.type === 'error') {
      call.reject(new BridgeRemoteError(String(frame.code ?? 'internal'), String(frame.message ?? '')));
    }
  }

  // ---- sending SAP calls --------------------------------------------------------------------------------

  /** Performs an HTTP call from the machine connected as `email`. */
  request(email        , req               )                          {
    const conn = this.connections.get(normalizeEmail(email));
    if (!conn) return Promise.reject(new BridgeNotConnected());
    if (req.signal?.aborted) return Promise.reject(req.signal.reason);

    const id = randomUUID();
    const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    return new Promise                ((resolve, reject) => {
      const cleanup = ()       => {
        clearTimeout(timer);
        req.signal?.removeEventListener('abort', onAbort);
        conn.pending.delete(id);
      };
      const settle =    (fn                    ) => (value   )       => {
        cleanup();
        fn(value);
      };
      const onAbort = ()       => settle(reject)(req.signal .reason);
      const timer = setTimeout(
        () => settle(reject)(new BridgeTimeout('The machine did not answer in time.')),
        timeoutMs + this.timeoutGraceMs,
      );

      conn.pending.set(id, { resolve: settle(resolve), reject: settle(reject) });
      req.signal?.addEventListener('abort', onAbort, { once: true });

      const frame = JSON.stringify({
        type: 'request',
        id,
        method: req.method.toUpperCase(),
        url: req.url,
        headers: req.headers ?? {},
        bodyB64: Buffer.from(req.body ?? new Uint8Array()).toString('base64'),
        timeoutMs,
      });
      try {
        conn.ws.send(frame, (error) => {
          if (error) settle(reject)(new BridgeDisconnected('The SAP Bridge connection closed.'));
        });
      } catch {
        settle(reject)(new BridgeDisconnected('The SAP Bridge connection closed.'));
      }
    });
  }
}

function parseHello(raw        )                                                                  {
  try {
    const hello          = JSON.parse(raw);
    if (typeof hello !== 'object' || hello === null) return null;
    const frame = hello                           ;
    const email = normalizeEmail(frame.email);
    if (frame.type !== 'hello' || !EMAIL_RE.test(email)) return null;
    return { email, client: String(frame.client ?? ''), sapReachable: Boolean(frame.sapReachable) };
  } catch {
    return null;
  }
}

// ---- who is this request for? --------------------------------------------------------------------------------
// The Node counterpart of the Python relay's ContextVar: an AsyncLocalStorage follows the request through
// await / promises / timers, so `sapFetch` can find the user without every function passing it along.

const bridgeUser = new AsyncLocalStorage               ();

/** The email of the request being served, or null (no X-Bridge-User header, or outside a request). */
export function currentBridgeUser()                {
  return bridgeUser.getStore() ?? null;
}

/** Runs `fn` (and everything it awaits) as `email`, or as nobody (direct SAP calls) when null. */
export function runAsBridgeUser   (email               , fn         )    {
  return bridgeUser.run(normalizeEmail(email) || null, fn);
}

/** Runs `fn` as the user named by the request's X-Bridge-User header, if any. */
export function runWithBridgeUser   (req                 , fn         )    {
  const raw = req.headers[USER_HEADER];
  return runAsBridgeUser(Array.isArray(raw) ? (raw[0] ?? null) : (raw ?? null), fn);
}

/** Express / Connect style middleware. Mount it AFTER body parsers and before the routes (see the guide). */
export function bridgeUserMiddleware(req                 , _res                , next            )       {
  runWithBridgeUser(req, next);
}

// ---- the fetch to use for SAP --------------------------------------------------------------------------------

const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);

                                     
                                                                                                          
                          
                                                               
                     
 

/**
 * A drop-in `fetch`: a call made while serving a request that carries X-Bridge-User goes through that user's
 * machine; any other call goes to `fallback` (direct). Redirects are not followed (the 3xx comes back as-is),
 * and a tunnel problem throws a BridgeError instead of fetch's TypeError('fetch failed').
 */
export function createBridgeFetch(registry                , options                     = {})               {
  const direct = options.fallback ?? fetch;

  return async (input, init) => {
    const email = currentBridgeUser();
    if (!email) return direct(input, init);

    const request = new Request(input, init);
    const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
    const result = await registry.request(email, {
      method: request.method,
      url: request.url,
      headers: Object.fromEntries(request.headers),
      body,
      timeoutMs: options.timeoutMs,
      signal: request.signal,
    });
    return toResponse(result, request);
  };
}

function toResponse(result                , request         )           {
  if (result.status < 200 || result.status > 599) {
    throw new BridgeRemoteError('bad_response', `SAP answered with unusable status ${result.status}.`);
  }
  const headers = new Headers();
  for (const [name, value] of Object.entries(result.headers)) {
    try {
      if (name.toLowerCase() === 'set-cookie') {
        for (const cookie of value.split('\n')) if (cookie) headers.append(name, cookie);
      } else {
        headers.append(name, value);
      }
    } catch {
      // a header value fetch's Headers refuses (control characters): drop it rather than fail the whole call
    }
  }
  const empty = NULL_BODY_STATUSES.has(result.status) || request.method === 'HEAD';
  const { buffer, byteOffset, byteLength } = result.body;
  const bytes = new Uint8Array(buffer               , byteOffset, byteLength); // a view, not a copy
  const response = new Response(empty ? null : bytes, { status: result.status, headers });
  Object.defineProperty(response, 'url', { value: request.url }); // a synthesised Response has an empty url
  return response;
}

// ---- answering your own caller when the bridge fails -----------------------------------------------------------

/**
 * The BridgeError behind `error`, or null. HTTP clients wrap what a fetch throws (axios turns it into an
 * AxiosError and keeps the original on `.cause`), so this looks through `.cause` too.
 */
export function asBridgeError(error         )                     {
  for (let e          = error, depth = 0; e instanceof Error && depth < 5; e = e.cause, depth++) {
    if (e instanceof BridgeError) return e;
  }
  return null;
}

/** Writes `{"error": code, "message": ...}` with the error's HTTP status (503 when nobody is connected). */
export function sendBridgeError(res                , error             )       {
  res.writeHead(error.status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: error.code, message: error.message }));
}

/** Express error middleware: bridge failures become JSON responses, everything else goes on to your handler. */
export function bridgeErrorHandler(
  error         ,
  _req                 ,
  res                ,
  next                           ,
)       {
  const bridgeError = asBridgeError(error);
  if (bridgeError && !res.headersSent) sendBridgeError(res, bridgeError);
  else next(error);
}
