/*
 * One HTTP(S) request from Node, shared by the connectors that speak plain HTTP (direct to SAP, or to
 * the SAP local relay). Keep-alive pools avoid repeating TCP/TLS setup over the VPN; maxSockets
 * keeps many open screens from flooding SAP's gateway.
 *
 *   httpSend(url, { method, headers, body, rejectUnauthorized, timeoutMs }) → { status, headers, raw }
 *
 * Resolves for any HTTP answer; rejects only when the request never completed (the error keeps
 * Node's `code`, e.g. ECONNREFUSED, which the connector turns into words).
 */
import { request as httpsRequest, Agent as HttpsAgent } from "node:https";
import { request as httpRequest, Agent as HttpAgent } from "node:http";

const poolOptions = { keepAlive: true, maxSockets: 16, maxFreeSockets: 8, timeout: 60000 };
const httpAgent = new HttpAgent(poolOptions);
const httpsAgent = new HttpsAgent(poolOptions);

export function httpSend(url, { method, headers, body, rejectUnauthorized, timeoutMs = 30000 }) {
  return new Promise((resolve, reject) => {
    const target = new URL(url),
      secure = target.protocol === "https:";
    const all = body === undefined ? headers : { ...headers, "content-length": Buffer.byteLength(body) };
    const options = { method, headers: all, agent: secure ? httpsAgent : httpAgent, ...(secure ? { rejectUnauthorized } : {}) };
    const req = (secure ? httpsRequest : httpRequest)(target, options, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (raw += chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, raw }));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`SAP request timed out after ${timeoutMs}ms`)));
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}
