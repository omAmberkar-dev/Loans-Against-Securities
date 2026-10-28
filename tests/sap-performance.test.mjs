import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { sapRequest } from "../server/integrations/sap/client.mjs";
import { readDrawdowns } from "../server/integrations/sap/drawdown.mjs";

test("sequential SAP reads reuse a connection and still read each response", async () => {
  const sockets = new Set();
  let calls = 0;
  const server = createServer((req, res) => {
    sockets.add(req.socket.remotePort);
    calls++;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ value: [calls] }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const service = {
    key: "performance-connection",
    base: `http://127.0.0.1:${server.address().port}`,
    client: "100",
    timeoutMs: 500,
  };
  try {
    assert.deepEqual((await sapRequest(service, "GET", "Rows")).body.value, [
      1,
    ]);
    assert.deepEqual((await sapRequest(service, "GET", "Rows")).body.value, [
      2,
    ]);
    assert.equal(sockets.size, 1);
    assert.equal(calls, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("drawdown enrichment reuses the workspace's SAP rows and partner names", async () => {
  const state = {
    proposals: [],
    requests: [],
    sapRows: {
      drawdowns: [
        {
          CompanyCode: "1000",
          SrNo: "42",
          BusinessPartner: "0700000461",
          CreatedDate: "2026-10-28",
          DrawdownAmount: 1000,
        },
      ],
      partners: [{ partner: "700000461", name: "UTI Mutual Fund House" }],
    },
  };
  // No SanctionNo needs facility enrichment. No service is supplied: any duplicate
  // drawdown or partner read would fail instead of using the rows already available.
  const result = await readDrawdowns(state, {}, {});
  assert.equal(result.length, 1);
  assert.equal(result[0].srNo, "42");
  assert.equal(result[0].bpName, "UTI Mutual Fund House");
});
