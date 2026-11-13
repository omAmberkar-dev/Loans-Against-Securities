import test from "node:test";
import assert from "node:assert/strict";
import { deleteSession, findSessionUsername, issueSession, resetSessionSecret } from "../server/workspace/sessions.mjs";

/* Signed sessions (human, 2026-11-13: the hosted backend restarts and scales, and asked users to
   sign in again while sessions were kept in memory only). */
test("a session survives a restart: another process with the same secret accepts it", () => {
  resetSessionSecret({ SESSION_SECRET: "s3cret" });
  const token = issueSession("maker", Date.now() + 60000);
  resetSessionSecret({ SESSION_SECRET: "s3cret" }); // "restarted"
  assert.equal(findSessionUsername(token), "maker");
});

test("a forged, altered, expired or signed-out token is refused", () => {
  resetSessionSecret({ SESSION_SECRET: "s3cret" });
  const token = issueSession("maker", Date.now() + 60000);
  const [v, , sig] = token.split(".");
  const other = Buffer.from(JSON.stringify({ u: "admin", e: Date.now() + 60000 })).toString("base64url");
  assert.equal(findSessionUsername(`${v}.${other}.${sig}`), undefined, "altered username");
  resetSessionSecret({ SESSION_SECRET: "another" });
  assert.equal(findSessionUsername(token), undefined, "another secret");
  resetSessionSecret({ SESSION_SECRET: "s3cret" });
  assert.equal(findSessionUsername(issueSession("maker", Date.now() - 1)), undefined, "expired");
  assert.equal(findSessionUsername("random-old-token"), undefined);
  deleteSession(token);
  assert.equal(findSessionUsername(token), undefined, "signed out");
});

test("without SESSION_SECRET the secret comes from LAS_DEMO_PASSWORD, the same on every instance", () => {
  resetSessionSecret({ LAS_DEMO_PASSWORD: "pw" });
  const token = issueSession("checker", Date.now() + 60000);
  resetSessionSecret({ LAS_DEMO_PASSWORD: "pw" });
  assert.equal(findSessionUsername(token), "checker");
});
