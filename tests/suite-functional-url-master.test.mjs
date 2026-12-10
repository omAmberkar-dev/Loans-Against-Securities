import test, { after } from "node:test";
import assert from "node:assert/strict";
import { loadUrlConfig, urlOf, urlRow, urlConfigStatus, resetUrlConfigForTests } from "../server/integrations/url-config.mjs";

/* URL master loader (functional): SAP's active rows become the addresses the app uses; an
   inactive row gives none; a failed read keeps the rows already read and says why. */

after(() => resetUrlConfigForTests());

const rows = [
  { grp: "lasweb", svc_key: "lasWeb", url: "https://las.example.invalid/", active: true, sap_client: "100", tls_verify: true, timeout_ms: 30000, descr: "LAS web" },
  { grp: "link", svc_key: "app_url", url: "https://app.example.invalid", active: false, descr: "retired" },
];

test("active rows become addresses (trailing slash removed); inactive rows give none", async () => {
  resetUrlConfigForTests();
  const status = await loadUrlConfig(async () => rows);
  assert.equal(status.loaded, true);
  assert.equal(status.count, 1);
  assert.equal(urlOf("LASWEB", "lasWeb"), "https://las.example.invalid");
  assert.equal(urlRow("LINK", "app_url"), null);
  assert.throws(() => urlOf("LINK", "app_url"), /No address for LINK app_url in SAP's URL master/);
});

test("a failed re-read keeps the rows already loaded and reports the error", async () => {
  const errLog = console.error;
  console.error = () => {};
  try {
    await loadUrlConfig(async () => {
      throw new Error("timeout");
    });
    assert.equal(urlOf("LASWEB", "lasWeb"), "https://las.example.invalid");
    const status = urlConfigStatus();
    assert.equal(status.loaded, false);
    assert.equal(status.error, "timeout");
  } finally {
    console.error = errLog;
  }
});
