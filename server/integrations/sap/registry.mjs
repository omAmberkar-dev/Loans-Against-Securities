/*
 * The SAP service registry (config/sap-services.json) as data: each service's address, sap-client
 * and Basic-auth header. Backend only (docs/SAP-CONNECTION-MODES.md): the browser never sees this
 * registry or its logins.
 */
import { BasicEnvCredentials, MissingCredentialError } from "./connectors/sap-credentials.mjs";

/* The SAP login of each "auth" block is the credentials object's (connectors/sap-credentials.mjs; the
   connector in use passes its own): the user from config/sap-services.json, the password from the
   environment only. A block whose password is missing marks its services unavailable, never fatal. */

/* CLOSURE_SIMULATION (dev only, closure-sim.mjs): "on" simulates the loan closure service only while no real one is
   defined; "force" simulates it even when one is (a real service SAP does not yet answer). Anything else: off. */
export const closureSimulationMode=(v)=>{const m=String(v||'').trim().toLowerCase();return m==='force'?'force':m==='on'?'on':'';};
export function checkedServices(raw,configPath,{simulateClosure='',credentials=new BasicEnvCredentials()}={}){
  const authDefs=raw.auth??{},serviceDefs=raw.services??{},headers=new Map(),services=new Map();
  if(!Object.keys(serviceDefs).length)throw new Error(`${configPath} defines no services.`);
  for(const [key,def] of Object.entries(serviceDefs)){
    if(def.kind!=='odata')throw new Error(`service "${key}": kind must be "odata" (got "${def.kind}").`);
    // The address lives in SAP's URL master (url-config.mjs); a file entry may leave "base" out. One written must be an absolute http(s) URL.
    if(def.base&&!/^https?:\/\//.test(def.base))throw new Error(`service "${key}": "base" must be an absolute http(s) URL.`);
    if(!def.client)throw new Error(`service "${key}": an SAP service needs "client" (the sap-client value).`);
    let authHeader,unavailable,user,passwordEnv;
    if(def.auth){
      const authDef=authDefs[def.auth];
      user=authDef?.user;passwordEnv=authDef?.passwordEnv;
      if(!authDef)throw new Error(`service "${key}": auth "${def.auth}" is not defined in the "auth" block.`);
      try{
        if(!headers.has(def.auth))headers.set(def.auth,credentials.headerFor(def.auth,authDef));
        authHeader=headers.get(def.auth);
      }catch(error){
        if(!(error instanceof MissingCredentialError))throw error;
unavailable=error.message;
      }
    }
    // timeoutMs is configurable so tests can exercise the timeout path without waiting 30s.
    // logon: who LAS signs in as, for the message when SAP refuses it (never the password).
    const logon=def.auth?{user:authDefs[def.auth].user,passwordEnv:authDefs[def.auth].passwordEnv}:undefined;
    services.set(key,{key,base:(def.base||'').replace(/\/+$/,''),client:def.client,authHeader,logon,rejectUnauthorized:def.tlsVerify!==false,timeoutMs:def.timeoutMs??30000,description:def.description,defaults:def.defaults,unavailable,user,passwordEnv});
  }
  /* DEV ONLY (closure-sim.mjs): while CLOSURE_SIMULATION is on and no real "lasClosure" is defined, the loan closure service is simulated. */
  if(simulateClosure&&(simulateClosure==='force'||!services.has('lasClosure')))services.set('lasClosure',{key:'lasClosure',base:'simulated://lasClosure',client:'',simulated:true,timeoutMs:30000,description:'Simulated loan closure service (dev only): nothing is stored in SAP'});
  return services;
}

