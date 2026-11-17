import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM, VirtualConsole } from "jsdom";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot } from "../server/services/index.mjs";
import { topPortfolioExposures } from "../src/state/portfolioExposure.js";

test("portfolio exposure shows the five largest active facilities without reordering the book", () => {
  const proposals = Array.from({ length: 8 }, (_, i) => ({
    id: `P${i}`,
    stage: i === 7 ? 30 : 80,
  }));
  const valuations = Object.fromEntries(
    proposals.map((p, i) => [p.id, { outstanding: i * 100 }]),
  );
  const original = proposals.map((p) => p.id);
  assert.deepEqual(
    topPortfolioExposures(proposals, valuations).map(
      ({ proposal }) => proposal.id,
    ),
    ["P6", "P5", "P4", "P3", "P2"],
  );
  assert.deepEqual(
    proposals.map((p) => p.id),
    original,
  );
  assert.deepEqual(topPortfolioExposures([], {}), []);
});

test("lifecycle filters current phases, restores the full register and opens a work queue", async () => {
  const { outputFiles } = await build({
    entryPoints: ["src/main.jsx"],
    bundle: true,
    write: false,
    format: "iife",
    loader: { ".png": "dataurl", ".svg": "dataurl" },
    logLevel: "silent",
    plugins: [
      {
        name: "omit-styles",
        setup(b) {
          b.onLoad({ filter: /\.css$/ }, () => ({
            contents: "",
            loader: "js",
          }));
        },
      },
    ],
    define: { "process.env.NODE_ENV": '"test"' },
  });
  const errors = [];
  const console = new VirtualConsole();
  console.on("jsdomError", (error) => errors.push(error.message));
  const dom = new JSDOM('<div id="root"></div>', {
    url: "http://localhost/#lifecycle",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: console,
  });
  try {
    const data = snapshot(seed());
    dom.window.fetch = async (url) => ({
      ok: true,
      json: async () =>
        url === "/api/me"
          ? { user: { username: "auditor", role: "auditor" } }
          : url === "/api/state"
            ? data
            : { records: [] },
    });
    dom.window.eval(outputFiles[0].text);
    const doc = dom.window.document;
    const until = async (fn) => {
      for (let i = 0; i < 100; i++) {
        if (fn()) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.fail("UI did not reach the expected state");
    };
    await until(() => doc.querySelector(".lifecycle-phase-select"));
    assert.equal(doc.querySelectorAll(".lifecycle-phase-select").length, 4);
    const count = () =>
      doc.querySelector(".lifecycle .table-count").textContent;
    assert.equal(count(), `${data.proposals.length} Records`);
    const active = [...doc.querySelectorAll(".lifecycle-phase-select")].find(
      (button) => button.textContent.includes("Servicing & closure"),
    );
    active.click();
    await until(() => active.getAttribute("aria-pressed") === "true");
    assert.equal(
      count(),
      `${data.proposals.filter((p) => [80, 90].includes(p.stage)).length} Records`,
    );
    assert.equal(doc.querySelectorAll(".lifecycle td small").length, 0);
    [...doc.querySelectorAll(".lifecycle button")]
      .find((button) => button.textContent.trim().startsWith("All applications"))
      .click();
    await until(() => count() === `${data.proposals.length} Records`);
    [...doc.querySelectorAll(".lifecycle-open")]
      .find((button) => button.getAttribute("aria-label") === "Open origination")
      .click();
    await until(() => dom.window.location.hash === "#proposals");
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
});
