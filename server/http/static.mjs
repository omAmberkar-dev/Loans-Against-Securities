/*
 * Serves the built frontend from dist/. Any path without a file extension, or that does
 * not exist, gets index.html so the single-page app handles it.
 */
import { readFileSync, existsSync } from "node:fs";
import { HOSTED_API } from "../../src/api/base.js";
import path from "node:path";
import { distDir } from "../config.mjs";
import { DomainError } from "../services/index.mjs";
import { sendJson } from "./response.mjs";

const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

/*
 * The page's Content-Security-Policy. connect-src is LAS itself, the hosted backend the frontend
 * calls (src/api/base.js HOSTED_API, human 2026-11-13), and in relay mode also the SAP local
 * relay on the user's laptop (human, 2026-11-12: the tab carries LAS's SAP calls to it; without this
 * the browser refuses every one, "Failed to fetch"). Only that address: no other site may be called.
 * frame-src blob: lets the app show a PDF it made itself (the Sanction Memo viewer) in a frame; the
 * PDF never leaves the browser. Nothing from another site may be framed, and no site may frame LAS.
 */
export function contentSecurityPolicy(env = process.env) {
  const relay = [];
  if (String(env.SAP_TRANSPORT || "").trim().toLowerCase() === "relay") {
    const raw = String(env.SAP_RELAY_URL || "").trim().replace(/\/+$/, "");
    const url = /^https?:\/\/[^/\s'";]+$/.test(raw) ? new URL(raw) : new URL("http://localhost:3001");
    relay.push(url.origin);
    // The same relay as the browser may name it: localhost and 127.0.0.1 are the same machine.
    if (url.hostname === "localhost") relay.push(`${url.protocol}//127.0.0.1${url.port ? ":" + url.port : ""}`);
    if (url.hostname === "127.0.0.1") relay.push(`${url.protocol}//localhost${url.port ? ":" + url.port : ""}`);
  }
  return `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src ${["'self'", new URL(HOSTED_API).origin, ...relay].join(" ")}; frame-src 'self' blob:; frame-ancestors 'none'`;
}

export function serveFrontend(req, res, route) {
  if (req.method !== "GET") throw new DomainError("Method not allowed.", 405);
  let f = path.resolve(distDir, "." + decodeURIComponent(route));
  if (!f.startsWith(distDir + path.sep) && f !== distDir)
    throw new DomainError("Not found.", 404);
  if (!existsSync(f) || !path.extname(f)) f = path.join(distDir, "index.html");
  if (!existsSync(f))
    return sendJson(res, 503, {
      error: "Build the frontend with npm run build, or use npm run dev.",
    });
  res.writeHead(200, {
    "Content-Type": types[path.extname(f)] || "application/octet-stream",
    // The page names the current hashed bundle, so it is never reused without asking: a rebuilt app shows on the next load.
    ...(path.extname(f) === ".html" && { "Cache-Control": "no-cache" }),
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": contentSecurityPolicy(),
  });
  res.end(readFileSync(f));
}
