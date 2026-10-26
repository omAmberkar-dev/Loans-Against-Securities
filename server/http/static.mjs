/*
 * Serves the built frontend from dist/. Any path without a file extension, or that does
 * not exist, gets index.html so the single-page app handles it.
 */
import { readFileSync, existsSync } from "node:fs";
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
    // frame-src blob: lets the app show a PDF it made itself (the Sanction Memo viewer) in a
    // frame; the PDF never leaves the browser. Nothing from another site may be framed, and
    // no site may frame LAS (frame-ancestors).
    "Content-Security-Policy":
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-src 'self' blob:; frame-ancestors 'none'",
  });
  res.end(readFileSync(f));
}
