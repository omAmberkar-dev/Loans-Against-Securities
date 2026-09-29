import {createServer} from 'node:http';

/**
 * Minimal stand-in for the SAP gateway: the CSRF handshake, a filterable A_BusinessPartner
 * collection, and a POST that can be told to fail in the specific ways DS4 actually failed.
 * Kept in tests/helpers/ so `node --test tests/*.test.mjs` does not treat it as a suite.
 *
 * LAS addition: `rawBody: { status, body }` writes `body` verbatim with a non-JSON content
 * type, on any request (GET or write) before any other handling. `failWith` always returns a
 * JSON 400, so it cannot produce the non-JSON response (e.g. an SAP logon page) that the
 * "non-JSON body" transport test needs — `rawBody` fills that gap. Every other option
 * (`existing`, `posts`, `failWith`, `hangPost`, `rejectFirstWrite`, `csrfFetches`, `token`)
 * behaves exactly as it did in the ported version.
 */
export async function startFakeSap(options={}){
  const state={token:'token-1',csrfFetches:0,posts:[],existing:[],failWith:null,hangPost:false,rejectFirstWrite:false,rawBody:null,writes:0,...options};
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url,'http://localhost');
    const json=(status,payload,headers={})=>{res.writeHead(status,{'Content-Type':'application/json',...headers});res.end(JSON.stringify(payload));};
    if(state.rawBody){
      const {status,body}=state.rawBody;
      res.writeHead(status,{'Content-Type':'text/html'});
      return res.end(body);
    }
    if(req.headers['x-csrf-token']==='Fetch'){
      state.csrfFetches++;
      res.writeHead(200,{'x-csrf-token':state.token,'Set-Cookie':'SAP_SESSIONID_DS4_100=abc; path=/'});
      return res.end('{}');
    }
    // `sets: { companyCodeSet: rows | { status, body } }` serves an entity set of the LAS
    // sanction service: an array as its d.results, an object verbatim with its status.
    const set=state.sets?.[url.pathname.split('/').pop()];
    if(req.method==='GET'&&set)return Array.isArray(set)?json(200,{d:{results:set}}):json(set.status,set.body);
    if(req.method==='GET'){
      const filter=url.searchParams.get('$filter')||'';
      // The literal may itself contain OData-escaped quotes ('' for a literal '), so capture
      // greedily up to the last quote in the filter rather than stopping at the first one.
      const match=filter.match(/BusinessPartnerIDByExtSystem eq '(.*)'/);
      const value=match?match[1].replace(/''/g,"'"):null;
      // A filter that is present but does not parse must find nothing, not everything — a
      // broken filter must never look like "no filter at all" to a caller depending on dedupe.
      const rows=filter?(match?state.existing.filter(r=>r.BusinessPartnerIDByExtSystem===value):[]):state.existing;
      return json(200,{d:{results:rows}});
    }
    let raw='';for await(const chunk of req)raw+=chunk;
    state.writes++;
    if(state.hangPost){
      // SAP commits, then the connection dies before the response arrives. This is the exact
      // uncertain outcome the external-id reconciliation exists for: the vendor DOES exist,
      // but the caller never learned its number. Never responds.
      state.existing.push({BusinessPartner:'300000777',BusinessPartnerIDByExtSystem:JSON.parse(raw).BusinessPartnerIDByExtSystem});
      return;
    }
    if(req.headers['x-csrf-token']!==state.token)return json(403,{error:{message:{value:'CSRF token validation failed'}}});
    if(state.rejectFirstWrite&&state.writes===1)return json(403,{error:{message:{value:'CSRF token validation failed'}}});
    // failWith may be a string (every write fails the same way) or an array consumed one
    // entry per write, so a test can script "fail on the bank, succeed on the retry".
    const failure=Array.isArray(state.failWith)?state.failWith.shift():state.failWith;
    if(failure)return json(400,{error:{message:{value:failure}}});
    const payload=JSON.parse(raw);
    state.posts.push(payload);
    const bp=String(300000000+state.posts.length);
    const created={...payload,BusinessPartner:bp};
    state.existing.push({BusinessPartner:bp,BusinessPartnerIDByExtSystem:payload.BusinessPartnerIDByExtSystem});
    return json(201,{d:created});
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`;
  return {state,base,service:{key:'bp-test',base,client:'100',authHeader:'Basic test',rejectUnauthorized:false,timeoutMs:300,unavailable:undefined},close:()=>new Promise(resolve=>server.close(resolve))};
}
