// Checks sign-in against the SAP users table through the real login handler, without starting the server.
// Usage: node --env-file=<.env> scripts/check-login.mjs <userId> <password>   (one SAP request per run)
import { Readable } from "node:stream";
import { login } from "../server/controllers/auth.controller.mjs";
import { findSession } from "../server/workspace/sessions.mjs";

const [userId, password] = process.argv.slice(2);
const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ username: userId, password }))]), {
  headers: { "content-type": "application/json", host: "localhost" },
  socket: { remoteAddress: "127.0.0.1" },
});
let status = 0, body = "";
const res = {
  writeHead(s) { status = s; return this; },
  setHeader() {},
  end(b) { body = String(b ?? ""); },
};
try {
  await login({ req, res });
  const { user, token } = JSON.parse(body);
  console.log(`${status} signed in:`, user, "token role:", findSession(token).role);
} catch (e) {
  console.log(`${e.status ?? "?"} refused: ${e.message}`);
}
