import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

/*
 * Portal drawdowns in LAS's screens (human, 2026-11-16): the maker's List of Drawdowns marks a
 * portal request with the Portal badge and its stage; the stage labels and the checker's hold come
 * from one list (src/utils/portalDrawdowns.js). Rendered to markup only; not a visual check.
 */
const ENTRY = `
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { drawdownTableCols } from "./src/pages/loans/DrawdownList.jsx";
import { portalStageLabel } from "./src/pages/loans/PortalDrawdown.jsx";
export { portalDrawdownHold } from "./src/utils/portalDrawdowns.js";
export { portalStageLabel };
export function sourceCell(row) {
  const col = drawdownTableCols({ onOpen() {}, onDeal() {} }).find((c) => c.key === "requestSource");
  return { html: renderToStaticMarkup(React.createElement(React.Fragment, null, col.render(row))), text: col.export(row) };
}
`;
const load = async () => {
  const out = await build({
    stdin: { contents: ENTRY, resolveDir: process.cwd(), loader: "jsx" },
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    loader: { ".png": "dataurl" },
    plugins: [{ name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) }],
    logLevel: "silent",
  });
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-portal-dd-ui-")), "bundle.cjs");
  writeFileSync(file, out.outputFiles[0].text);
  return createRequire(import.meta.url)(file);
};

test("the List of Drawdowns: a portal request shows the Portal badge and its stage; an LAS one is unchanged", async () => {
  const m = await load();
  const portal = m.sourceCell({ drawdownNo: "00000002", status: "Pending", portal: { stage: "maker", round: 1 } });
  assert.match(portal.html, />Portal</);
  assert.match(portal.html, /With maker/);
  assert.equal(portal.text, "SAP · Portal · With maker");
  assert.equal(m.sourceCell({ drawdownNo: "00000002", status: "Reversed", portal: { stage: "returned" } }).text, "SAP · Portal · Returned to customer");
  assert.equal(m.sourceCell({ drawdownNo: "00000002", status: "Pending", portal: { stage: "checker" } }).text, "SAP · Portal · With checker");
  assert.equal(m.sourceCell({ drawdownNo: "00000002", status: "Approved", portal: { stage: "checker" } }).text, "SAP · Portal");
  const las = m.sourceCell({ drawdownNo: "00000900", status: "Pending" });
  assert.equal(las.text, "SAP");
  assert.doesNotMatch(las.html, /Portal/);
  // The checker is held at the maker's and the customer's stages only.
  assert.match(m.portalDrawdownHold({ stage: "maker" }, "requestDecide"), /still with the maker/);
  assert.match(m.portalDrawdownHold({ stage: "returned" }, "requestDecide"), /returned to the customer/);
  assert.equal(m.portalDrawdownHold({ stage: "checker" }, "requestDecide"), "");
  assert.equal(m.portalDrawdownHold(undefined, "requestDecide"), "");
});
