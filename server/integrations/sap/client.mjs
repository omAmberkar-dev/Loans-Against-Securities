import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { request as httpsRequest, Agent as HttpsAgent } from 'node:https';
import { request as httpRequest, Agent as HttpAgent } from 'node:http';

// Keep connections between refreshes to avoid repeating TCP/TLS setup over the VPN.
// Limit parallel connections so simultaneous screens cannot flood SAP's gateway.
const poolOptions = { keepAlive: true, maxSockets: 16, maxFreeSockets: 8, timeout: 60000 };
const httpAgent = new HttpAgent(poolOptions);
const httpsAgent = new HttpsAgent(poolOptions);

class MissingSecretError extends Error {}

function authHeaderFor(name,auth){
  if(auth.kind!=='basic')throw new Error(`auth "${name}": only kind "basic" is supported.`);
  if(!auth.user||!auth.passwordEnv)throw new Error(`auth "${name}": kind "basic" needs both "user" and "passwordEnv".`);
  const password=process.env[auth.passwordEnv];
  if(!password)throw new MissingSecretError(`SAP password not set: environment variable ${auth.passwordEnv} is empty. Put the SAP password in .env (copy .env.example) and restart the LAS server; the password is never stored in config/.`);
  return 'Basic '+Buffer.from(`${auth.user}:${password}`).toString('base64');
}

/**
 * Reads config/sap-services.json. A malformed registry throws here, at startup: a typo must
 * not surface later as a confusing failure on a checker's first click. A service whose secret
 * is absent is kept but marked unavailable, so one missing password disables one backend
 * rather than stopping LAS from starting.
 */
/* Resolved against this module, not the process CWD: starting the server from another
   directory must not turn live mode into an opaque 500. SAP_SERVICES_CONFIG overrides it
   (tests point it at a fake gateway; an operator can point it at an alternative registry). */
const DEFAULT_SERVICES_CONFIG=fileURLToPath(new URL('../../../config/sap-services.json',import.meta.url));
export function loadServices(configPath=process.env.SAP_SERVICES_CONFIG||DEFAULT_SERVICES_CONFIG){
  const raw=JSON.parse(readFileSync(configPath,'utf8'));
  const authDefs=raw.auth??{},serviceDefs=raw.services??{},headers=new Map(),services=new Map();
  if(!Object.keys(serviceDefs).length)throw new Error(`${configPath} defines no services.`);
  for(const [key,def] of Object.entries(serviceDefs)){
    if(def.kind!=='odata')throw new Error(`service "${key}": kind must be "odata" (got "${def.kind}").`);
    if(!def.base||!/^https?:\/\//.test(def.base))throw new Error(`service "${key}": "base" must be an absolute http(s) URL.`);
    if(!def.client)throw new Error(`service "${key}": an SAP service needs "client" (the sap-client value).`);
    let authHeader,unavailable,user,passwordEnv;
    if(def.auth){
      const authDef=authDefs[def.auth];
      user=authDef?.user;passwordEnv=authDef?.passwordEnv;
      if(!authDef)throw new Error(`service "${key}": auth "${def.auth}" is not defined in the "auth" block.`);
      try{
        if(!headers.has(def.auth))headers.set(def.auth,authHeaderFor(def.auth,authDef));
        authHeader=headers.get(def.auth);
      }catch(error){
        if(!(error instanceof MissingSecretError))throw error;
        unavailable=error.message;
      }
    }
    // timeoutMs is configurable so tests can exercise the timeout path without waiting 30s.
    // logon: who LAS signs in as, for the message when SAP refuses it (never the password).
    const logon=def.auth?{user:authDefs[def.auth].user,passwordEnv:authDefs[def.auth].passwordEnv}:undefined;
    services.set(key,{key,base:def.base.replace(/\/+$/,''),client:def.client,authHeader,logon,rejectUnauthorized:def.tlsVerify!==false,timeoutMs:def.timeoutMs??30000,description:def.description,defaults:def.defaults,unavailable,user,passwordEnv});
  }
  return services;
}

const sessions=new Map();
const WRITE_METHODS=new Set(['POST','PATCH','PUT','DELETE']);

/** Browser-safe stand-ins for text that would otherwise carry the SAP hostname, IP, cookie or
 *  logon page into an HTTP response body (spec, Connection behaviour). The raw text is logged. */
export const UNREACHABLE_MESSAGE='The request to SAP did not complete (network, TLS or timeout). The connection detail is in the LAS server log.';
/* Why a request never completed, in words a user can act on: Node's own message names the
   SAP host or IP, so only its error code is read, and never passed on. A dropped VPN shows
   as a name that does not resolve or a connection that cannot be opened. */
export function unreachableReason(error){
  const code=error?.code||'';
  if(/timed out/.test(error?.message||''))return 'SAP did not answer in time: the VPN may have dropped, or SAP is busy. Check that FortiVPN is connected and try again.';
  if(['ENOTFOUND','EAI_AGAIN'].includes(code))return 'VPN not connected: the SAP server name could not be resolved. Connect FortiVPN and try again.';
  if(['ECONNREFUSED','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH','ENETDOWN'].includes(code))return 'VPN not connected: no connection to the SAP server could be opened. Connect FortiVPN and try again (if it is connected, SAP itself may be down).';
  if(['ECONNRESET','EPIPE','ECONNABORTED'].includes(code)||/socket hang up/.test(error?.message||''))return 'The connection to SAP was dropped mid-request (the VPN may have disconnected). Check FortiVPN and try again.';
  if(/CERT|TLS|SSL/.test(code))return 'The secure (TLS) connection to SAP could not be set up.';
  return '';
}
/* SAP's 401: the user/password LAS signs in to SAP with was refused. Named plainly, since
   every retry with the same password counts towards SAP locking the user. */
export const sapLoginMessage=(service)=>`SAP login failed: SAP rejected the password for SAP user ${service.user||'(see config/sap-services.json)'} (HTTP 401). Correct ${service.passwordEnv||'the SAP password'} in .env and restart the LAS server. Do not retry with the same password: SAP locks the user after repeated failures.`;
/* SAP's 403 that is not an expired CSRF token: the user signed in but lacks the authorisation. */
export const sapForbiddenMessage=(service)=>`SAP refused access (HTTP 403): SAP user ${service.user||''} is not authorised for this service (${service.key}). Ask the SAP basis team for the role, or check the SAP Gateway error log (/IWFND/ERROR_LOG).`;
export const NON_JSON_MESSAGE='SAP answered with a response LAS could not read. The response is in the LAS server log; check the SAP Gateway error log (/IWFND/ERROR_LOG).';
/* SAP's 401 is its logon page ("Anmeldung fehlgeschlagen"): the user or password LAS signs in
   with was refused, for every service on that logon (seen 2026-10-16 as "SAP refused the flow
   type list"). Said as such, with the user and the .env variable to correct, never the password. */
export function logonRefusedMessage(service){
  const who=service?.logon?.user?` as user ${service.logon.user}`:'';
  const where=service?.logon?.passwordEnv?` Check the password in ${service.logon.passwordEnv} (.env) and that the user is not locked or its password expired in SAP, then restart LAS.`:' Check the SAP user and password LAS signs in with.';
  return `SAP refused LAS's logon${who} (HTTP 401).${where}`;
}

/** The readable text of an OData error body: V4 error.message and error.details[], V2
 *  message.value and innererror.errordetails[], and the fixed sentences above for an outage
 *  or a non-JSON answer. Each distinct message once, in SAP's order. */
export function odataErrorMessage(body,fallback='SAP refused the request without a readable message. Check the SAP Gateway error log (/IWFND/ERROR_LOG).'){
  const error=body?.error,messages=[];
  const add=m=>{const text=typeof m==='string'?m.trim():typeof m?.value==='string'?m.value.trim():'';if(text&&!messages.includes(text))messages.push(text);};
  add(error?.message);
  for(const d of Array.isArray(error?.details)?error.details:[])add(d?.message);
  for(const d of Array.isArray(error?.innererror?.errordetails)?error.innererror.errordetails:[])add(d?.message);
  return messages.length?messages.join(' '):fallback;
}

/* SAP_TRACE=1 prints every SAP call to the server log: service, method, path and query,
   the JSON body sent, and SAP's status and reply. Never the authorization header, the
   cookies or the CSRF token. For checking what the screens send; leave it off otherwise,
   as bodies carry customer data. */
const trace=(...parts)=>{if(process.env.SAP_TRACE==='1')console.log('[SAP]',...parts);};
const clip=(v,n=4000)=>{const t=typeof v==='string'?v:JSON.stringify(v);return t.length>n?t.slice(0,n)+' …('+t.length+' chars)':t;};

function sessionFor(key){
  let session=sessions.get(key);
  if(!session){session={cookies:new Map(),token:undefined};sessions.set(key,session);}
  return session;
}
export function resetSession(key){sessions.delete(key);}

function serviceUrl(service,path,query){
  const trimmed=String(path||'').replace(/^\/+/,'');
  const qs=query?`${query}&sap-client=${service.client}`:`sap-client=${service.client}`;
  return `${service.base}${trimmed?'/'+trimmed:'/'}?${qs}`;
}
function storeCookies(session,setCookie){
  for(const cookie of setCookie||[]){
    const [pair]=cookie.split(';');const index=pair.indexOf('=');
    if(index>0)session.cookies.set(pair.slice(0,index).trim(),pair.slice(index+1).trim());
  }
}
const cookieHeader=session=>[...session.cookies].map(([k,v])=>`${k}=${v}`).join('; ');

// Resolves for any HTTP response; rejects only when the request never completed.
function send(url,{method,headers,body,rejectUnauthorized,timeoutMs=30000}){
  return new Promise((resolve,reject)=>{
    const target=new URL(url),secure=target.protocol==='https:';
    const options={method,headers,agent:secure?httpsAgent:httpAgent,...(secure?{rejectUnauthorized}:{})};
    const req=(secure?httpsRequest:httpRequest)(target,options,res=>{
      let raw='';res.setEncoding('utf8');
      res.on('data',chunk=>raw+=chunk);
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,raw}));
    });
    req.setTimeout(timeoutMs,()=>req.destroy(new Error(`SAP request timed out after ${timeoutMs}ms`)));
    req.on('error',reject);
    if(body!==undefined)req.write(body);
    req.end();
  });
}

async function fetchCsrfToken(service){
  const session=sessionFor(service.key);
  const headers={'x-csrf-token':'Fetch',accept:'application/json'};
  if(service.authHeader)headers.authorization=service.authHeader;
  const cookie=cookieHeader(session);if(cookie)headers.cookie=cookie;
  try{
    const res=await send(serviceUrl(service,'',''),{method:'GET',headers,rejectUnauthorized:service.rejectUnauthorized,timeoutMs:service.timeoutMs});
    storeCookies(session,res.headers['set-cookie']);
    session.token=Array.isArray(res.headers['x-csrf-token'])?res.headers['x-csrf-token'][0]:res.headers['x-csrf-token'];
  }catch{session.token=undefined;}
  return session.token;
}

/**
 * One call to SAP with credentials and CSRF token injected. Status contract: 502 means the
 * request never completed (network/TLS/timeout) and is the ONLY status meaning "disconnected".
 * Every other status, success or failure, means SAP answered — a 400 on a bad payload must
 * not be reported as an outage.
 */
/* `extraHeaders` adds request headers, e.g. If-Match for a V4 PATCH or DELETE that
   carries the entity's @odata.etag. They are not traced (an ETag is not sensitive, but
   the trace line stays one per call). */
export async function sapRequest(service,method,path,query='',body=undefined,extraHeaders={}){
  const session=sessionFor(service.key);
  const needsToken=WRITE_METHODS.has(method);
  if(needsToken&&!session.token)await fetchCsrfToken(service);
  const payload=body===undefined?undefined:JSON.stringify(body);
  const attempt=async()=>{
    const headers={accept:'application/json',...extraHeaders};
    if(service.authHeader)headers.authorization=service.authHeader;
    if(payload!==undefined){headers['content-type']='application/json';headers['content-length']=Buffer.byteLength(payload);}
    if(needsToken&&session.token)headers['x-csrf-token']=session.token;
    const cookie=cookieHeader(session);if(cookie)headers.cookie=cookie;
    trace(`→ ${service.key} ${method} /${String(path||'').replace(/^\/+/,'')}${query?'?'+decodeURIComponent(query):''}`,payload!==undefined?'\n  body: '+payload:'');
    const started=Date.now();
    const res=await send(serviceUrl(service,path,query),{method,headers,body:payload,rejectUnauthorized:service.rejectUnauthorized,timeoutMs:service.timeoutMs});
    trace(`← ${service.key} ${method} HTTP ${res.status} in ${Date.now()-started} ms`,res.raw?'\n  reply: '+clip(res.raw):'');
    storeCookies(session,res.headers['set-cookie']);
    let parsed={};
    // A non-JSON body is an SAP logon page or an ICM error page: it carries the hostname and
    // sometimes session detail, and it must never reach the browser. Log it here and hand the
    // caller a fixed sentence; the status is untouched, so the answered/unreachable contract holds.
    try{parsed=res.raw?JSON.parse(res.raw):{};}catch{console.error(`SAP service "${service.key}" returned a non-JSON ${res.status} body:`,res.raw.slice(0,500));parsed={error:{message:{value:res.status===401?logonRefusedMessage(service):NON_JSON_MESSAGE}}};}
    // A refused login, or a refused authorisation without SAP's own words: say which.
    if(res.status===401)parsed={error:{message:{value:sapLoginMessage(service)}}};
    else if(res.status===403&&parsed?.error?.message?.value===NON_JSON_MESSAGE)parsed={error:{message:{value:sapForbiddenMessage(service)}}};
    return {status:res.status,body:parsed};
  };
  try{
    const first=await attempt();
    // A 403 on a write is SAP saying the CSRF token expired. Refetch and retry exactly once;
    // a second 403 is a real authorisation failure and is returned as-is.
    if(needsToken&&first.status===403){await fetchCsrfToken(service);return await attempt();}
    /* A read SAP fails on its side (5xx) while LAS holds a session for the service: the
       session itself may be what is broken. A long-running LAS got "Text hidden for
       information disclosure" on every ProductType read while a fresh process read it fine
       (2026-10-07). A read changes nothing, so drop the session and read once more. */
    if(!needsToken&&first.status>=500&&session.cookies.size){
      console.error(`SAP service "${service.key}" ${method} ${path} answered ${first.status}; retrying once without its session.`);
      session.cookies.clear();session.token=undefined;
      return await attempt();
    }
    return first;
  }catch(error){
    // Node's transport errors quote the SAP hostname or IP ("getaddrinfo ENOTFOUND
    // vhnlqds4ap01...", "connect ETIMEDOUT <ip>:44300") and this message is surfaced to the
    // browser by app.mjs. Keep the detail in the server log and return a fixed sentence.
    console.error(`SAP service "${service.key}" ${method} ${path} did not complete:`,error?.message||String(error));
    const reason=unreachableReason(error);
    return {status:502,body:{error:{message:{value:reason||UNREACHABLE_MESSAGE}}}};
  }
}


/* A read whose answer is not JSON (a service's $metadata, XML): its status and raw text, for
   LAS's own use only; never pass `raw` to the browser, as an error page carries the host. A
   request that never completes is status 502 with no text, as sapRequest's is. */
export async function sapGetRaw(service,path,accept='application/xml'){
  const session=sessionFor(service.key);
  const headers={accept};
  if(service.authHeader)headers.authorization=service.authHeader;
  const cookie=cookieHeader(session);if(cookie)headers.cookie=cookie;
  try{
    const res=await send(serviceUrl(service,path,''),{method:'GET',headers,rejectUnauthorized:service.rejectUnauthorized,timeoutMs:service.timeoutMs});
    trace(`← ${service.key} GET /${path} HTTP ${res.status} (raw, ${res.raw.length} chars)`);
    storeCookies(session,res.headers['set-cookie']);
    return {status:res.status,raw:res.raw};
  }catch(error){
    console.error(`SAP service "${service.key}" GET ${path} did not complete:`,error?.message||String(error));
    return {status:502,raw:''};
  }
}
