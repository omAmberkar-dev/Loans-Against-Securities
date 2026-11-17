import test from "node:test";
import assert from "node:assert/strict";
import { overviewPortfolio } from "../src/state/portfolioExposure.js";

test("overview uses the sanction drawing power after reservations, not the empty holdings balance", () => {
  const data = {
    proposals: [{ id: "P1", stage: 80 }, { id: "P2", stage: 80 }],
    collateral: [],
    sanctions: { source: "sap" },
    drawingPower: { P1: 552.5, P2: 100000 },
    valuations: { P1: { available: 0, shortfall: 100000 }, P2: { available: 0, shortfall: 200000 } },
  };
  const result = overviewPortfolio(data);
  assert.equal(result.available, 100552.5);
  assert.equal(result.shortfalls, 0);
  assert.equal(result.shortfall, 0);
  assert.deepEqual([...result.unvalued], ["P1", "P2"]);
});

test("confirmed holdings retain their measured shortfall while missing SAP valuations stay unknown", () => {
  const data = {
    proposals: [{ id: "P1", stage: 80 }, { id: "P2", stage: 80 }, { id: "P3", stage: 10 }],
    collateral: [{ proposalId: "P1", status: "Pledged" }, { proposalId: "P2", status: "Pending" }],
    sanctions: { source: "sap" },
    drawingPower: {},
    valuations: { P1: { shortfall: 500 }, P2: { shortfall: 1000 }, P3: { shortfall: 0 } },
  };
  const result = overviewPortfolio(data);
  assert.equal(result.shortfalls, 1);
  assert.equal(result.shortfall, 500);
  assert.deepEqual([...result.unvalued], ["P2"]);
});

test("a local valuation and an empty book retain valid totals", () => {
  const data = { proposals: [{ id: "P1", stage: 80 }], collateral: [], valuations: { P1: { available: 800, shortfall: 200 } } };
  const result = overviewPortfolio(data);
  assert.equal(result.available, 800);
  assert.equal(result.shortfalls, 1);
  assert.equal(result.unvalued.size, 0);
  assert.equal(overviewPortfolio({ proposals: [], collateral: [], valuations: {}, drawingPower: {} }).available, 0);
});
