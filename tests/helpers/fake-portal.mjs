import { createServer } from "node:http";

/*
 * A stand-in for the Customer Onboarding portal's LAS API (supplier-portal-backend /las/...): a real
 * HTTP server that refuses a request without the key in X-LAS-Key (401, as the portal does) and
 * records every call it gets, key included. `answer(req, url, body)` gives [status, data] for a
 * request, "hang" to never answer it, or nothing for a 404; `calls` is what LAS sent. Never the
 * real portal.
 */
export async function startFakePortal({ key, answer }) {
  const state = { calls: [], answer };
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : undefined;
      const url = new URL(req.url, "http://portal");
      state.calls.push({ method: req.method, path: url.pathname, query: url.searchParams.toString(), key: req.headers["x-las-key"], body });
      // [status, data] answers JSON; [status, text, contentType] answers that text as it is (e.g. a crash page).
      const send = (status, data, contentType) => {
        res.writeHead(status, { "Content-Type": contentType || "application/json" });
        res.end(contentType ? data : JSON.stringify(data));
      };
      if (req.headers["x-las-key"] !== key) return send(401, { error: "Invalid or missing X-LAS-Key." });
      const out = state.answer?.(req, url, body);
      if (out === "hang") return; // a portal that never answers
      if (out) return send(...out);
      send(404, { error: "Not found." });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    state,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => (server.closeAllConnections?.(), server.close(r))),
  };
}

/* The server's response object, as the controllers use it; json() parses what was sent. */
export function recorder() {
  const out = { status: 0, headers: {}, chunks: [] };
  return Object.assign(out, {
    writeHead(status, headers) {
      out.status = status;
      out.headers = headers;
    },
    setHeader() {},
    end(data) {
      if (data) out.chunks.push(Buffer.from(data));
    },
    json() {
      return JSON.parse(Buffer.concat(out.chunks).toString());
    },
  });
}
