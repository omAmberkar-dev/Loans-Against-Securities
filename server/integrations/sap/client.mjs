import { readFileSync } from 'node:fs';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import { createSapClient } from './sap-core.mjs';
import { bridgeHub, connector } from './connectors/index.mjs';
import { DomainError } from '../../services/errors.mjs';
import { checkedServices, closureSimulationMode } from './registry.mjs';
import { simulatedRequest } from './closure-sim.mjs';
import { invalidateWorkspace } from '../../workspace/workspace-cache.mjs';
import { BOOTSTRAP_SERVICES, missingUrlMessage, urlConfigOn, urlRow } from '../url-config.mjs';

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
  let services;
  try{services=checkedServices(raw,configPath,{simulateClosure:closureSimulationMode(process.env.CLOSURE_SIMULATION),credentials:connector().credentials});}
  catch(e){
    if(e instanceof DomainError)throw e;
    throw new DomainError(`The SAP service registry (config/sap-services.json) is not valid: ${e.message}`,503);
  }
  return withSapAddresses(services);
}
/* SAP only (human, 2026-12-10; integrations/url-config.mjs): once the server reads its addresses from SAP, each
   service's address, client, TLS check and timeout are its row of group SAP in ZFS_LAS_WEB_URLM; a service
   without a row is unavailable, said with its key. The file's "base" is no longer used then, except for
   the bootstrap services (lasUrlConfig, lasExtApi). Off (tests, scripts): the file as it is. */
function withSapAddresses(services){
  if(!urlConfigOn()){
    for(const s of services.values())if(!s.base&&!s.simulated&&!s.unavailable)s.unavailable=`The address of service "${s.key}" is held in SAP's URL master, which is not on (URL_CONFIG_FROM_SAP).`;
    return services;
  }
  for(const [key,s] of services){
    if(BOOTSTRAP_SERVICES.has(key)||s.simulated)continue;
    const row=urlRow('SAP',key);
    if(!row||!/^https?:\/\//i.test(row.url)){s.unavailable=missingUrlMessage('SAP',key);continue;}
    s.base=row.url;
    if(row.sapClient)s.client=row.sapClient;
    s.rejectUnauthorized=row.tlsVerify;
    if(row.timeoutMs)s.timeoutMs=row.timeoutMs;
  }
  return services;
}
/* The logic (sessions, CSRF, OData errors, the messages users see) is sap-core.mjs's; the road to SAP
   is the connector SAP_CONNECTION_MODE names (connectors/, docs/SAP-CONNECTION-MODES.md). This file
   keeps the registry (above), one client per connector, and the customer portal's guards (below). */
export {
  NON_JSON_MESSAGE,
  UNREACHABLE_MESSAGE,
  logonRefusedMessage,
  odataErrorMessage,
  sapForbiddenMessage,
  sapLoginMessage,
  unreachableReason,
} from './sap-core.mjs';

/* One sap-core client per connector. A connector whose middleware is shared by every request (the
   relay) stops every call after SAP refuses the login (HTTP 401) until restart: the technical user
   must never be locked by retries with a wrong password. */
let loginRefused='';
const clients=new WeakMap();
function clientFor(c){
  let client=clients.get(c);
  if(!client)clients.set(c,client=createSapClient(c,{
    simulate:simulatedRequest,
    blocked:()=>loginRefused,
    onStatus:(service,status)=>{
      if(status===401&&c.stopsOnRefusedLogin&&!loginRefused){
        loginRefused=`SAP refused the technical user ${service.user||''} through the ${c.mode} connection (HTTP 401). Every SAP call is stopped until the password in ${service.passwordEnv||'.env'} is corrected and LAS restarts.`;
        console.error(`SAP_LOGIN_REFUSED ${loginRefused}`);
      }
    },
    unreachable:(e)=>c.unreachable(e),
  }));
  return client;
}
/* The connector in use, its mode and what Settings may show of it. */
export const sapConnector=()=>connector();
export const connectionMode=()=>connector().mode;
/* Why every SAP call is stopped (a refused login), or "". */
export const sapLoginRefused=()=>loginRefused;

/* The customer portal's server-to-server reads (human, 2026-11-16, option A: app.mjs runs the
   /api/customer-portal/* GETs in runPortalRead): read only, in every connection mode. A write in this
   scope is refused here, before anything (a CSRF fetch included) is sent.
   portalReadFailure() names, for the server log, why a portal read failed: SAP_LOGIN_REFUSED,
   SAP_UNREACHABLE, PORTAL_READ_ONLY or PORTAL_WRITE_REFUSED ('' when none of these). */
export const PORTAL_READ_ONLY="The customer portal's SAP access is read only: a write was refused and nothing was sent to SAP.";
const portalReads=new AsyncLocalStorage();
// The portal's calls have no LAS user: with SAP Bridge they ride on the longest-connected bridge (bridge-hub.mjs).
export const runPortalRead=(fn)=>portalReads.run({failure:''},()=>bridgeHub.runWithoutUser(fn));
/* The portal's loan application (human, 2026-11-16: "pass the application from the portal to the
   LAS maker as it is, with status 01-Pending"): the same scope, plus POST/PATCH (with the CSRF fetch
   they make) to the loan application's own rows only, ZFS_LAS_WEB_T001 (LasSanction) and its
   collateral lines T003 (LasSanctionCollateral, or LasSanction(...)/_Collateral), on the lasSanction
   service. Any other write (another entity set or service, a DELETE, a PUT) is refused, not sent.
   PORTAL_WRITE_REFUSED is the failure it notes. */
export const PORTAL_WRITE_REFUSED="The customer portal may write only its customer's loan application rows to SAP: this write was refused and nothing was sent to SAP.";
export const runPortalLoanWrite=(fn)=>portalReads.run({failure:'',loanWrite:true},()=>bridgeHub.runWithoutUser(fn));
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
export const runPortalAgreementWrite=(fn)=>portalReads.run({failure:'',agreementWrite:true},()=>bridgeHub.runWithoutUser(fn));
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
  if(status===401&&loginRefused)noteFailure('SAP_LOGIN_REFUSED');
  else if(status===502)noteFailure('SAP_UNREACHABLE');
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
    const r=await clientFor(connector()).sapRequest(service,method,...rest);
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
    const r=await clientFor(connector()).sapGetRaw(...args);
    noteAnswer(r.status);
    return r;
  },
};
/* The client for the call being made: the portal's guarded one inside a portal scope (app.mjs),
   otherwise the connector's own. */
function clientNow(){
  return portalReads.getStore()?portalReadClient:clientFor(connector());
}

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
export const resetSession=(key)=>clientFor(connector()).resetSession(key);
