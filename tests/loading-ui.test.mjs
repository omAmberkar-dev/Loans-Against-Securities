import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM, VirtualConsole } from "jsdom";
import { seed } from "./helpers/sample-workspace.mjs";
import { readSanctions } from "./helpers/sample-sanctions.mjs";
import { snapshot } from "../server/services/index.mjs";

test("navigation reuses workspace sanctions and hidden tabs pause SAP polling", async () => {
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
    url: "http://localhost/#overview",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: console,
  });
  try {
    const state = seed(),
      data = { ...snapshot(state), sanctions: readSanctions(state) };
    const calls = [];
    let now = Date.now(),
      visibility = "visible",
      poll;
    dom.window.Date.now = () => now;
    Object.defineProperty(dom.window.document, "visibilityState", {
      get: () => visibility,
    });
    const interval = dom.window.setInterval.bind(dom.window);
    dom.window.setInterval = (callback, delay) =>
      delay === 60000 ? ((poll = callback), 42) : interval(callback, delay);
    dom.window.fetch = async (url) => {
      calls.push(url);
      return {
        ok: true,
        json: async () =>
          url === "/api/me"
            ? { user: { username: "admin", role: "admin" } }
            : url === "/api/state"
              ? data
              : { records: [] },
      };
    };
    dom.window.eval(outputFiles[0].text);
    const doc = dom.window.document;
    const until = async (fn) => {
      for (let i = 0; i < 100; i++) {
        if (fn()) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.fail("UI did not reach expected state");
    };
    const clickNav = (name) =>
      [...doc.querySelectorAll(".sidebar nav button")]
        .find((button) => button.textContent === name)
        .click();
    await until(() => doc.querySelector(".sidebar") && poll);
    assert.equal(doc.querySelector(".sidebar-toggle"), null);
    now += 6000;
    clickNav("Application lifecycle");
    await until(() => doc.querySelector(".lifecycle"));
    clickNav("Applications & sanctions");
    await until(() => doc.querySelector(".tabs"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(calls.filter((url) => url === "/api/state").length, 1);
    assert.equal(calls.filter((url) => url === "/api/sanctions").length, 0);
    visibility = "hidden";
    now += 60000;
    poll();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(calls.filter((url) => url === "/api/state").length, 1);
    visibility = "visible";
    doc.dispatchEvent(new dom.window.Event("visibilitychange"));
    await until(() => calls.filter((url) => url === "/api/state").length === 2);
    assert.equal(calls.filter((url) => url === "/api/sanctions").length, 0);
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
});
