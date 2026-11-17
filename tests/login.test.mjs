import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM, VirtualConsole } from "jsdom";

test("DSA-style login preserves role selection, password toggle and sign-in behavior", async () => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push(e.message));
  vc.on("error", (e) => errors.push(String(e)));
  const dom = new JSDOM('<div id="root"></div>', {
    url: "http://localhost",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: vc,
  });
  let request = null;
  dom.window.fetch = async (url, init) => {
    if (url === "/api/health")
      return { ok: true, json: async () => ({ status: "ok" }) };
    request = JSON.parse(init.body);
    return {
      ok: true,
      json: async () => ({
        user: { username: request.username, role: request.username },
      }),
    };
  };
  const result = await build({
    stdin: {
      contents:
        "import React from 'react';import {createRoot} from 'react-dom/client';import {LoginPage} from './src/pages/LoginPage.jsx';createRoot(document.getElementById('root')).render(<LoginPage onLogin={u=>window.signedIn=u}/>);",
      resolveDir: process.cwd(),
      loader: "jsx",
    },
    bundle: true,
    write: false,
    format: "iife",
    loader: { ".png": "dataurl", ".svg": "dataurl" },
    define: { "process.env.NODE_ENV": '"test"' },
    logLevel: "silent",
  });
  try {
    dom.window.eval(result.outputFiles[0].text);
    const doc = dom.window.document;
    const pause = () => new Promise((r) => setTimeout(r, 25));
    const until = async (fn) => {
      for (let i = 0; i < 60; i++) {
        if (fn()) return;
        await pause();
      }
      throw new Error("Login state not reached");
    };
    await until(() =>
      // LAS always works against SAP: the note says so, with no simulation to mention.
      doc.querySelector(".login-note")?.textContent.includes("SAP live"),
    );
    assert.equal(doc.querySelectorAll(".login-flow li").length, 4);
    assert.equal(doc.querySelectorAll(".login-capabilities>div").length, 3);
    [...doc.querySelectorAll(".demo-login button")]
      .find((b) => b.textContent === "checker")
      .click();
    await pause();
    assert.equal(
      doc.querySelector("input[autocomplete=username]").value,
      "checker",
    );
    assert.equal(
      doc.querySelector("input[autocomplete=current-password]").value,
      "LasDemo!2026",
    );
    doc.querySelector('button[aria-label="Show password"]').click();
    await pause();
    assert.equal(
      doc.querySelector("input[autocomplete=current-password]").type,
      "text",
    );
    const submit = () =>
      doc
        .querySelector("form")
        .dispatchEvent(
          new dom.window.Event("submit", { bubbles: true, cancelable: true }),
        );
    submit();
    await until(() => doc.querySelector("[role=alert]"));
    assert.equal(request, null);
    // Unit-test the locally authored visual demo challenge; no external CAPTCHA service is involved.
    const shown = () => [...doc.querySelectorAll(".captcha-art text")].map((t) => t.textContent).join("");
    const input = doc.querySelector('input[aria-label="Captcha code"]');
    const type = (v) => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(input, v);
      input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    };
    // Case-sensitive (human, 2026-11-05): the code in the other case is refused, nothing sent.
    for (let tries = 0; tries < 20 && !/[a-z]/i.test(shown()); tries++) doc.querySelector(".captcha-refresh").click(), await pause();
    const first = shown();
    type(first.replace(/[a-z]/gi, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())));
    await pause();
    submit();
    await until(() => /does not match/.test(doc.querySelector("[role=alert]")?.textContent || ""));
    assert.equal(request, null);
    type(shown());
    await pause();
    submit();
    await until(() => dom.window.signedIn);
    assert.equal(dom.window.signedIn.role, "checker");
    assert.deepEqual(request, {
      username: "checker",
      password: "LasDemo!2026",
    });
    assert.deepEqual(errors, []);
  } finally {
    dom.window.close();
  }
});
