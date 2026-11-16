import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { request as httpsRequest, Agent as HttpsAgent } from 'node:https';
import { request as httpRequest, Agent as HttpAgent } from 'node:http';
import { createSapClient } from './sap-core.mjs';
import { DomainError } from '../../services/errors.mjs';
import { tabClient, currentTab } from './tunnel.mjs';
import { checkedServices } from './registry.mjs';

// Keep connections between refreshes to avoid repeating TCP/TLS setup over the VPN.
// Limit parallel connections so simultaneous screens cannot flood SAP's gateway.
const poolOptions = { keepAlive: true, maxSockets: 16, maxFreeSockets: 8, timeout: 60000 };
const httpAgent = new HttpAgent(poolOptions);
const httpsAgent = new HttpsAgent(poolOptions);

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
/* A registry that cannot be read or is not valid is said as such (503), never as an unexpected
   failure: hosted (human, 2026-11-12, Azure) the file must be deployed with the server. */
export function loadServices(configPath=process.env.SAP_SERVICES_CONFIG||DEFAULT_SERVICES_CONFIG){
  let raw;
  try{raw=JSON.parse(readFileSync(configPath,'utf8'));}
  catch(e){
    const why=e?.code==='ENOENT'?`the file is missing (${process.env.SAP_SERVICES_CONFIG?'SAP_SERVICES_CONFIG points to a file that does not exist':'config/sap-services.json was not deployed with the server'})`:e?.code?`it cannot be read (${e.code})`:'it is not valid JSON';
    throw new DomainError(`The SAP service registry could not be loaded: ${why}. Deploy config/sap-services.json with the LAS server.`,503);
  }
  try{return checkedServices(raw,configPath);}
  catch(e){
    if(e instanceof DomainError)throw e;
    throw new DomainError(`The SAP service registry (config/sap-services.json) is not valid: ${e.message}`,503);
  }
}
/* The logic (sessions, CSRF, OData errors, the messages users see) is sap-core.mjs's, shared with
   the browser's relay transport (src/sap/, human 2026-11-12); this file keeps what only Node has:
   the registry with its secrets (above) and the https transport (below). Every export is as before. */
export {
  NON_JSON_MESSAGE,
  UNREACHABLE_MESSAGE,
  logonRefusedMessage,
  odataErrorMessage,
  sapForbiddenMessage,
  sapLoginMessage,
  unreachableReason,
} from './sap-core.mjs';

// Resolves for any HTTP response; rejects only when the request never completed.
function send(url,{method,headers,body,rejectUnauthorized,timeoutMs=30000}){
  return new Promise((resolve,reject)=>{
    const target=new URL(url),secure=target.protocol==='https:';
    const all=body===undefined?headers:{...headers,'content-length':Buffer.byteLength(body)};
    const options={method,headers:all,agent:secure?httpsAgent:httpAgent,...(secure?{rejectUnauthorized}:{})};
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

/* SAP_TRANSPORT=relay (human, 2026-11-12: "totally dependent on the relay"): this server never
   reaches SAP itself. An API request's SAP calls go through the browser tab that made it
   (tunnel.mjs); a call with no tab (the scheduled jobs, the portal's server-to-server routes) goes
   through the job runner's own relay, SAP_JOB_RELAY_URL (e.g. http://localhost:3001 on the
   always-on VPN machine), as the technical user, and is refused in words when none is set.
   Unset (or "server"): straight to SAP as before (the tests, a server on the VPN). */
export const relayMode=()=>String(process.env.SAP_TRANSPORT||'').trim().toLowerCase()==='relay';
export const jobRelayUrl=()=>{
  const u=String(process.env.SAP_JOB_RELAY_URL||'').trim().replace(/\/+$/,'');
  return /^https?:\/\/[^/\s]+$/.test(u)?u:'';
};
export const NO_JOB_RELAY="This runs without a user (a scheduled job or the portal), and in relay mode it reaches SAP only through the job runner's relay: set SAP_JOB_RELAY_URL (e.g. http://localhost:3001 on the always-on VPN machine) and the technical user's password, then restart.";
export const relayUrlForMessages=()=>String(process.env.SAP_RELAY_URL||'http://localhost:3001').trim().replace(/\/+$/,'');

const direct=createSapClient({ send });
/* The job runner's client: the same https/http transport, to the relay's address instead of SAP's
   (the relay forwards the same path). A 401 stops it until restart: the technical user must never
   be locked by a job retrying a wrong password every few minutes. */
let jobBlocked='';
const jobClient=createSapClient({
  async send(url,init){
    const relay=jobRelayUrl();
    if(!relay)throw Object.assign(new Error('no job relay'),{code:'NO_JOB_RELAY'});
    const u=new URL(url);
    return send(relay+u.pathname+u.search,init);
  },
},{
  blocked:()=>jobBlocked,
  onStatus:(service,status)=>{if(status===401&&!jobBlocked){jobBlocked=`SAP refused the technical user ${service.user||''} for the scheduled jobs (HTTP 401). The jobs stop calling SAP until the password in ${service.passwordEnv||'.env'} is corrected and LAS restarts.`;console.error(`SAP_JOB_LOGIN_REFUSED ${jobBlocked}`);}},
  unreachable:(e)=>e?.code==='NO_JOB_RELAY'?NO_JOB_RELAY:(unreachableReasonFor(e)),
});
function unreachableReasonFor(e){
  const code=e?.code||'';
  if(['ECONNREFUSED','ECONNRESET','EHOSTUNREACH'].includes(code))return `The job runner's SAP local relay is not answering at ${jobRelayUrl()}: start sap-relay.exe on that machine (with the VPN connected).`;
  return 'The job runner could not reach SAP through its relay (network, VPN or timeout).';
}

/* In relay mode the server never calls SAP itself (human, 2026-11-13: "All SAP calls through the
   FE only ... all SAP calls via the relay running at 3001"): a call with no browser tab behind it
   is refused in words, never sent from the server. The scheduled jobs are carried by a signed-in
   tab instead (POST /api/jobs/catch-up, controllers/jobs.controller.mjs). */
export const NO_TAB="SAP is reached only through a signed-in browser tab and its SAP local relay (localhost:3001), and this call had none. Open LAS in the browser and try again.";
const noTab=createSapClient({async send(){throw Object.assign(new Error('no tab'),{code:'NO_TAB'});}},{unreachable:()=>NO_TAB});
/* The client for the call being made: the tab's (relay mode), or SAP straight. */
function clientNow(){
  if(!relayMode())return direct;
  return tabClient(relayUrlForMessages())||noTab;
}
/* Whether calls without a user can reach SAP: only outside relay mode (server/index.mjs starts the
   schedulers then); in relay mode the tabs carry the jobs. */
export const jobsCanReachSap=()=>!relayMode();
export const inUserTab=()=>!!currentTab();

/**
 * One call to SAP with credentials and CSRF token injected. Status contract: 502 means the
 * request never completed (network/TLS/timeout) and is the ONLY status meaning "disconnected".
 * Every other status, success or failure, means SAP answered.
 */
export const sapRequest=(...args)=>clientNow().sapRequest(...args);
export const sapGetRaw=(...args)=>clientNow().sapGetRaw(...args);
export const resetSession=(key)=>{direct.resetSession(key);jobClient.resetSession(key);};
