/*
 * The SAP service registry (config/sap-services.json) as data: each service's address, sap-client
 * and Basic-auth header. Pure, so the same rules serve the LAS server (client.mjs, which reads the
 * file) and the browser (src/local-api/browser/sap-client.js, which has it bundled): human,
 * 2026-11-13, "FE is the only thing that should ever call SAP, only via 3001".
 */
class MissingSecretError extends Error {}

/* The SAP login of every SAP API request (human, 2026-11-13: "Username is in config file. Password
   is pulled from ENV, use that for all basic auth for all sap API requests"): the user from
   config/sap-services.json, the password from the environment (.env, or the host's app settings).
   The built-in value is the fallback when the environment does not set it. It is in the frontend's
   bundle too (human, 2026-11-13, chosen over the relay adding the login: the browser calls the
   relay itself and sends this header), so it is readable by anyone who opens the deployed site. */
   // NIIF password
const BUILT_IN_PASSWORDS={SAP_DS4_100_NIIF_PASSWORD:'Nov@@1234567890'};
// 
function authHeaderFor(name,auth){
  if(auth.kind!=='basic')throw new Error(`auth "${name}": only kind "basic" is supported.`);
  if(!auth.user||!auth.passwordEnv)throw new Error(`auth "${name}": kind "basic" needs both "user" and "passwordEnv".`);
  const password=envValue(auth.passwordEnv)||BUILT_IN_PASSWORDS[auth.passwordEnv];
  if(!password)throw new MissingSecretError(`SAP password not set: environment variable ${auth.passwordEnv} is empty. Put the SAP password in .env (copy .env.example) and restart the LAS server; the password is never stored in config/.`);
  return 'Basic '+base64(`${auth.user}:${password}`);
}

const envValue=(name)=>(typeof process!=='undefined'&&process.env?process.env[name]:undefined);
const base64=(text)=>(typeof Buffer!=='undefined'?Buffer.from(text).toString('base64'):btoa(String.fromCharCode(...new TextEncoder().encode(text))));

/* CLOSURE_SIMULATION (dev only, closure-sim.mjs): "on" simulates the loan closure service only while no real one is
   defined; "force" simulates it even when one is (a real service SAP does not yet answer). Anything else: off. */
export const closureSimulationMode=(v)=>{const m=String(v||'').trim().toLowerCase();return m==='force'?'force':m==='on'?'on':'';};
export function checkedServices(raw,configPath,{simulateClosure=''}={}){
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
  /* DEV ONLY (closure-sim.mjs): while CLOSURE_SIMULATION is on and no real "lasClosure" is defined, the loan closure service is simulated. */
  if(simulateClosure&&(simulateClosure==='force'||!services.has('lasClosure')))services.set('lasClosure',{key:'lasClosure',base:'simulated://lasClosure',client:'',simulated:true,timeoutMs:30000,description:'Simulated loan closure service (dev only): nothing is stored in SAP'});
  return services;
}

