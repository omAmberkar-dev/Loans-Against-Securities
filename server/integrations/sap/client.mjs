import { readFileSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import { request as httpsRequest, Agent as HttpsAgent } from 'node:https';
import { request as httpRequest, Agent as HttpAgent } from 'node:http';
import { createSapClient } from './sap-core.mjs';
import { DomainError } from '../../services/errors.mjs';
import { checkedServices, closureSimulationMode } from './registry.mjs';
import { simulatedRequest } from './closure-sim.mjs';
import { invalidateWorkspace } from '../../workspace/workspace-cache.mjs';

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
  try{return checkedServices(raw,configPath,{simulateClosure:closureSimulationMode(process.env.CLOSURE_SIMULATION)});}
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
   reaches SAP itself. The screens' SAP calls are the frontend's own (src/local-api/); what is left
   here (the scheduled jobs, the portal's server-to-server routes) goes through the job runner's own
   relay, SAP_JOB_RELAY_URL (e.g. http://localhost:3001 on the always-on VPN machine), as the
   technical user, and is refused in words when none is set. No browser tab carries a call for this
   server (human, 2026-11-16: the SAP tunnel removed).
   Unset (or "server"): straight to SAP as before (the tests, a server on the VPN). */
export const relayMode=()=>String(process.env.SAP_TRANSPORT||'').trim().toLowerCase()==='relay';
export const jobRelayUrl=()=>{
  const u=String(process.env.SAP_JOB_RELAY_URL||'').trim().replace(/\/+$/,'');
  return /^https?:\/\/[^/\s]+$/.test(u)?u:'';
};
export const NO_JOB_RELAY="This runs without a user (a scheduled job or the portal), and in relay mode it reaches SAP only through the job runner's relay: set SAP_JOB_RELAY_URL (e.g. http://localhost:3001 on the always-on VPN machine) and the technical user's password, then restart.";
export const relayUrlForMessages=()=>String(process.env.SAP_RELAY_URL||'http://localhost:3001').trim().replace(/\/+$/,'');

const direct=createSapClient({ send },{ simulate:simulatedRequest });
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
  simulate:simulatedRequest,
  blocked:()=>jobBlocked,
  onStatus:(service,status)=>{if(status===401&&!jobBlocked){jobBlocked=`SAP refused the technical user ${service.user||''} for the calls without a user (the portal's reads through the job relay) (HTTP 401). They stop calling SAP until the password in ${service.passwordEnv||'.env'} is corrected and LAS restarts.`;console.error(`SAP_JOB_LOGIN_REFUSED ${jobBlocked}`);}},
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
/* The customer portal's server-to-server reads (human, 2026-11-16, option A: app.mjs runs the
   /api/customer-portal/* GETs in runPortalRead): with no tab, in relay mode, they go through the job
   runner's relay as the technical user (jobClient, its 401 guard included). Read only: a write in
   this scope is refused here, before anything (a CSRF fetch included) is sent. Every other call
   without a tab is refused as before (noTab); outside relay mode nothing changes (direct).
   portalReadFailure() names, for the server log, why a portal read failed: JOB_USER_REFUSED,
   NO_JOB_RELAY, JOB_RELAY_UNREACHABLE or PORTAL_READ_ONLY ('' when none of these). */
export const PORTAL_READ_ONLY="The customer portal's SAP access is read only: a write was refused and nothing was sent to SAP.";
const portalReads=new AsyncLocalStorage();
export const runPortalRead=(fn)=>portalReads.run({failure:''},fn);
/* The portal's loan application (human, 2026-11-16: "pass the application from the portal to the
   LAS maker as it is, with status 01-Pending"): the same scope, plus POST/PATCH (with the CSRF fetch
   they make) to the loan application's own rows only, ZFS_LAS_WEB_T001 (LasSanction) and its
   collateral lines T003 (LasSanctionCollateral, or LasSanction(...)/_Collateral), on the lasSanction
   service. Any other write (another entity set or service, a DELETE, a PUT) is refused, not sent.
   PORTAL_WRITE_REFUSED is the failure it notes. */
export const PORTAL_WRITE_REFUSED="The customer portal may write only its customer's loan application rows to SAP: this write was refused and nothing was sent to SAP.";
export const runPortalLoanWrite=(fn)=>portalReads.run({failure:'',loanWrite:true},fn);
const LOAN_WRITE_PATHS=[/^LasSanction$/,/^LasSanction\([^()/]*\)$/,/^LasSanction\([^()/]*\)\/_Collateral$/,/^LasSanctionCollateral\([^()/]*\)$/];
/* And the customer's drawdown request (human, 2026-11-16; integrations/portal-drawdowns.mjs): its own
   LasDrawdown row (ZFS_SD_LASDRAWDOWN, service lasDrawdown), POST to create it, PATCH to resubmit it. */
const DRAWDOWN_WRITE_PATHS=[/^LasDrawdown$/,/^LasDrawdown\([^()/]*\)$/];
/* LAS's own New loan application and New drawdown forms from the portal (human, 2026-11-16;
   integrations/portal-las-forms.mjs). No Fee/Charge (T005) is ever written from the portal: fees are the LAS
   maker's ("don't show fees and charges for the customer"). When a save fails part-way, LAS's own undo deletes
   the row it has just created (customer.mjs prepareCommand / loan-sanction.mjs): a DELETE allowed only for the
   very row a POST created earlier in the SAME portal request (noted in the scope's `created`), never another. */
const UNDO_SETS={lasSanction:'LasSanction',lasDrawdown:'LasDrawdown'};
/* A keyed row's identity: "<set>|<CompanyCode>|<SrNo>" (SrNo without its leading zeros), or ''. */
const rowIdOf=(set,companyCode,srNo)=>set&&companyCode&&srNo?`${set}|${String(companyCode).trim()}|${String(srNo).trim().replace(/^0+(?=\d)/,'')}`:'';
const rowIdOfPath=(p)=>{
  const m=/^([A-Za-z]+)\(([^()/]*)\)$/.exec(p);
  if(!m)return '';
  const key=(name)=>(new RegExp(`${name}='([^']*)'`).exec(m[2])||[])[1];
  return rowIdOf(m[1],key('CompanyCode'),key('SrNo'));
};
const loanWriteAllowed=(service,method,path)=>{
  const p=String(path||'').replace(/^\/+/,'').split('?')[0];
  if(method==='DELETE'){
    const id=UNDO_SETS[service?.key]&&p.startsWith(`${UNDO_SETS[service.key]}(`)?rowIdOfPath(p):'';
    return !!id&&!!portalReads.getStore()?.created?.has(id);
  }
  return ['POST','PATCH'].includes(method)&&(
    (service?.key==='lasSanction'&&LOAN_WRITE_PATHS.some((re)=>re.test(p)))||
    (service?.key==='lasDrawdown'&&DRAWDOWN_WRITE_PATHS.some((re)=>re.test(p))));
};
/* The customer's loan agreement signed or declined on the portal (human, 2026-11-17; integrations/
   portal-agreements.mjs): the same read scope, plus the agreement's own writes only: PATCH of a
   LasSanction row (T001: its SancStage and dates, or Status 03 on a decline), POST of a
   LasSanctionDocument row (T015, lasSanctionDoc), the DMS Upload of the signed PDF (lasDms), and the
   DMS deletion flag that undoes an upload whose T015 row SAP refused. Nothing else is sent. */
export const runPortalAgreementWrite=(fn)=>portalReads.run({failure:'',agreementWrite:true},fn);
const agreementWriteAllowed=(service,method,path)=>{
  const p=String(path||'').replace(/^\/+/,'').split('?')[0];
  if(service?.key==='lasSanction')return method==='PATCH'&&/^LasSanction\([^()/]*\)$/.test(p);
  if(service?.key==='lasSanctionDoc')return method==='POST'&&p==='LasSanctionDocument';
  if(service?.key==='lasDms')return method==='POST'&&(p==='Document/SAP__self.Upload'||/^Document\([^()/]*\)\/SAP__self\.SetDeletionFlag$/.test(p));
  return false;
};
export const portalReadFailure=()=>portalReads.getStore()?.failure||'';
const noteFailure=(reason)=>{const s=portalReads.getStore();if(s&&!s.failure)s.failure=reason;};
function noteAnswer(status){
  if(status===401&&jobBlocked)noteFailure('JOB_USER_REFUSED');
  else if(status===502)noteFailure(jobRelayUrl()?'JOB_RELAY_UNREACHABLE':'NO_JOB_RELAY');
}
const portalReadClient={
  async sapRequest(service,method,...rest){
    const verb=String(method||'').toUpperCase();
    const scope=portalReads.getStore();
    const writing=scope?.loanWrite||scope?.agreementWrite;
    const allowed=(scope?.loanWrite&&loanWriteAllowed(service,verb,rest[0]))||(scope?.agreementWrite&&agreementWriteAllowed(service,verb,rest[0]));
    if(verb!=='GET'&&!allowed){
      const code=writing?'PORTAL_WRITE_REFUSED':'PORTAL_READ_ONLY';
      noteFailure(code);
      console.error(`CUSTOMER_PORTAL_WRITE_REFUSED ${method} on ${service?.key||'?'}${writing?` ${String(rest[0]||'').split('(')[0]}`:''}: not sent to SAP.`);
      throw Object.assign(new Error(writing?PORTAL_WRITE_REFUSED:PORTAL_READ_ONLY),{code});
    }
    const r=await jobClient.sapRequest(service,method,...rest);
    noteAnswer(r.status);
    // A row this request created (LasSanction / LasDrawdown): the only one its undo may delete.
    const store=portalReads.getStore();
    if(writing&&verb==='POST'&&r.status>=200&&r.status<300&&UNDO_SETS[service?.key]===String(rest[0]||'').replace(/^\/+/,'').split('?')[0]){
      const d=r.body?.d||r.body||{};
      // SAP may leave CompanyCode out of its answer: the one the POST sent, as createLasSanction does.
      const id=rowIdOf(UNDO_SETS[service.key],d.CompanyCode||rest[2]?.CompanyCode,d.SrNo);
      if(id)(store.created??=new Set()).add(id);
    }
    return r;
  },
  async sapGetRaw(...args){
    const r=await jobClient.sapGetRaw(...args);
    noteAnswer(r.status);
    return r;
  },
};
/* The client for the call being made. Relay mode: no browser tab carries a call for this server (the SAP
   tunnel was removed, 2026-11-17), so everything without a user goes through the job runner's relay, and a
   portal call does so through its read-only / own-rows guard (portalReadClient). Otherwise SAP straight. */
function clientNow(){
  if(!relayMode())return direct;
  return portalReads.getStore()?portalReadClient:jobClient;
}
/* Whether calls without a user can reach SAP (server/index.mjs starts the schedulers then): straight
   outside relay mode; in relay mode only with a job runner's relay. */
export const jobsCanReachSap=()=>!relayMode()||!!jobRelayUrl();
/* No browser tab carries a call for this server. */
export const inUserTab=()=>false;
/* Why every SAP call of this server is stopped (a refused login), or "". */
export const sapLoginRefused=()=>jobBlocked;

/**
 * One call to SAP with credentials and CSRF token injected. Status contract: 502 means the
 * request never completed (network/TLS/timeout) and is the ONLY status meaning "disconnected".
 * Every other status, success or failure, means SAP answered.
 */
/* A write (anything but GET) drops the kept workspace read before and after it (workspace-cache.mjs), so the
   next screen shows what was just saved; reads go through the workspace's short cache, not here. */
export const sapRequest=(...args)=>{
  const method=String(args[1]||'GET').toUpperCase();
  if(method==='GET')return clientNow().sapRequest(...args);
  invalidateWorkspace();
  return Promise.resolve(clientNow().sapRequest(...args)).finally(invalidateWorkspace);
};
export const sapGetRaw=(...args)=>clientNow().sapGetRaw(...args);
export const resetSession=(key)=>{direct.resetSession(key);jobClient.resetSession(key);};
