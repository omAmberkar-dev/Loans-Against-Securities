import test, { after } from "node:test";
import assert from "node:assert/strict";
import { retryDelayMs, loadUrlConfig, urlConfigStatus, resetUrlConfigForTests, RETRY_MAX_MS } from "../server/integrations/url-config.mjs";

/* URL master retry: 5 s, 10, 20 ... never more than 5 min; a successful read resets the count. */

after(() => resetUrlConfigForTests());

test("retry waits double from 5 s and stop at 5 min", () => {
  const waits = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => retryDelayMs(n) / 1000);
  assert.deepEqual(waits, [5, 10, 20, 40, 80, 160, 300, 300]);
  assert.equal(RETRY_MAX_MS, 300000);
});

test("a failed read counts an attempt; the next successful read resets it", async () => {
  resetUrlConfigForTests();
  const errLog = console.error;
  console.error = () => {};
  try {
    await loadUrlConfig(async () => {
      throw new Error("SAP unreachable");
    });
    const failed = urlConfigStatus();
    assert.equal(failed.attempts, 1);
    assert.equal(failed.loaded, false);
    assert.match(failed.error, /SAP unreachable/);

    await loadUrlConfig(async () => [{ grp: "lasweb", svc_key: "lasWeb", url: "https://example.invalid/", active: true }]);
    const ok = urlConfigStatus();
    assert.equal(ok.attempts, 0);
    assert.equal(ok.error, "");
    assert.equal(ok.loaded, true);
    assert.equal(ok.retryInSeconds, 0);
  } finally {
    console.error = errLog;
  }
});
