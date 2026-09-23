import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { seed } from "./seed.mjs";
import {
  command,
  snapshot,
  stressTest,
  migrate,
  audit,
  resetWorkspace,
  DomainError,
} from "./domain.mjs";
import {
  prepareCommand,
  effectiveSapMode,
  sapModeWarning,
} from "./customer-sap.mjs";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = process.env.LAS_DATA_DIR || path.join(root, "data");
mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(path.join(dataDir, "las.sqlite"));
db.exec(
  "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK(id=1), state TEXT NOT NULL); CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, username TEXT NOT NULL, expires INTEGER NOT NULL);",
);
if (!db.prepare("SELECT id FROM workspace WHERE id=1").get())
  db.prepare("INSERT INTO workspace VALUES(1,?)").run(JSON.stringify(seed()));
const read = () =>
  JSON.parse(db.prepare("SELECT state FROM workspace WHERE id=1").get().state);
/* A ROLLBACK can itself fail — SQLite auto-rolls back on SQLITE_FULL or SQLITE_BUSY, so
   the statement then finds no transaction open. That must never replace the error that
   caused the rollback, nor skip the orphan record that follows it. */
function rollbackQuietly() {
  try {
    db.exec("ROLLBACK");
  } catch (rollbackError) {
    console.error(
      "ROLLBACK failed (SQLite may have rolled back already):",
      rollbackError?.message || String(rollbackError),
    );
  }
}
/* One audit row, in its own short transaction, for events that happen outside command():
   a live SAP attempt that failed, and a SAP customer that exists while the local approval
   did not commit. The snapshot is deliberately NOT migrated — this path only appends a row
   and must not persist a migration (and its customer-code allocation) as a side effect. */
function recordAudit(u, action, entity, detail) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const s = read();
    audit(s, u, action, entity, detail);
    db.prepare("UPDATE workspace SET state=? WHERE id=1").run(
      JSON.stringify(s),
    );
    db.exec("COMMIT");
  } catch (writeError) {
    rollbackQuietly();
    throw writeError;
  }
}
const roles = ["maker", "checker", "operations", "auditor", "admin"];
const salt = randomBytes(16);
const passwordHash = scryptSync(
  process.env.LAS_DEMO_PASSWORD || "LasDemo!2026",
  salt,
  64,
);
const attempts = new Map();
function send(res, status, data, headers = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers,
  });
  res.end(JSON.stringify(data));
}
async function body(req) {
  let chunks = [],
    size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 3 * 1024 * 1024)
      throw new DomainError("Request exceeds 3 MB.", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString() || "{}");
  } catch {
    throw new DomainError("Invalid JSON.");
  }
}
function session(req) {
  const token = (req.headers.cookie || "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith("las_session="))
    ?.slice(12);
  if (!token) return null;
  const r = db
    .prepare("SELECT username FROM sessions WHERE token=? AND expires>?")
    .get(token, Date.now());
  return r ? { username: r.username, role: r.username, token } : null;
}
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://127.0.0.1");
    const route = url.pathname;
    if (
      req.method === "POST" &&
      req.headers.origin &&
      req.headers.origin !== `http://${req.headers.host}`
    )
      throw new DomainError("Cross-origin requests are not allowed.", 403);
    if (route === "/api/health")
      return send(res, 200, {
        status: "ok",
        mode: effectiveSapMode(),
        database: "sqlite",
      });
    if (route === "/api/login" && req.method === "POST") {
      const b = await body(req);
      const key = req.socket.remoteAddress;
      const recent = (attempts.get(key) || []).filter(
        (t) => t > Date.now() - 60000,
      );
      if (recent.length >= 10)
        throw new DomainError(
          "Too many sign-in attempts. Try again in one minute.",
          429,
        );
      recent.push(Date.now());
      attempts.set(key, recent);
      if (
        !roles.includes(b.username) ||
        typeof b.password !== "string" ||
        b.password.length > 200 ||
        !timingSafeEqual(passwordHash, scryptSync(b.password, salt, 64))
      )
        throw new DomainError("Incorrect username or password.", 401);
      const token = randomBytes(32).toString("hex");
      db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(
        token,
        b.username,
        Date.now() + 8 * 3600000,
      );
      return send(
        res,
        200,
        { user: { username: b.username, role: b.username } },
        {
          "Set-Cookie": `las_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800`,
        },
      );
    }
    if (route.startsWith("/api/")) {
      const u = session(req);
      if (!u) throw new DomainError("Please sign in.", 401);
      if (route === "/api/me")
        return send(res, 200, { user: { username: u.username, role: u.role } });
      if (route === "/api/logout" && req.method === "POST") {
        db.prepare("DELETE FROM sessions WHERE token=?").run(u.token);
        return send(
          res,
          200,
          { ok: true },
          {
            "Set-Cookie":
              "las_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0",
          },
        );
      }
      /* The SAP mode travels with the workspace so every screen can say the same thing
         about it. It is not part of the workspace state — it is how this server was
         started — so it is attached here rather than inside snapshot(). */
      if (route === "/api/state" && req.method === "GET")
        return send(res, 200, {
          ...snapshot(read()),
          mode: effectiveSapMode(),
        });
      /* Read-only what-if. A GET with no side effects, so it needs no transaction and
         no CSRF check; the shock is clamped rather than rejected so a slider can never
         produce an error the operator has to dismiss. */
      if (route === "/api/scenario" && req.method === "GET") {
        const raw = Number(url.searchParams.get("shock"));
        const shock = Number.isFinite(raw)
          ? Math.max(-90, Math.min(90, raw))
          : 0;
        return send(res, 200, stressTest(read(), shock));
      }
      if (route === "/api/command" && req.method === "POST") {
        const b = await body(req);
        /* The SAP call happens here, before the transaction opens: command() is
           synchronous and runs inside BEGIN IMMEDIATE, and holding a SQLite write
           transaction open across a network round trip would block every other writer.
           prepareCommand returns undefined for every action that does not talk to SAP,
           so this is a no-op for the request path other commands take. */
        /* The snapshot is migrated first. command() migrates inside the transaction, so an
           un-migrated read here would let prepareCommand judge a status the transaction is
           about to change — every pre-upgrade "Verified" customer would pass the check here,
           be created in SAP, then be promoted to "Ops approved" by migrate() and rejected.
           Migrating this throwaway parse has no persistence side effect: it is discarded. */
        let pre;
        try {
          pre = await prepareCommand(
            migrate(read()),
            u,
            b.action,
            b.payload || {},
          );
        } catch (e) {
          /* Every live attempt leaves an audit row, success or failure. prepareCommand runs
             outside any transaction and has no writer; this side owns the database. */
          if (
            b.action === "customerOpsApprove" &&
            effectiveSapMode() === "live"
          ) {
            try {
              recordAudit(
                u,
                "SAP_CUSTOMER_FAILED",
                b.payload?.id || "Workspace",
                e.message,
              );
            } catch (auditError) {
              console.error(
                "Could not record SAP_CUSTOMER_FAILED:",
                auditError?.message || String(auditError),
              );
            }
          }
          throw e;
        }
        db.exec("BEGIN IMMEDIATE");
        try {
          const s = read();
          const result = command(s, u, b.action, b.payload || {}, pre);
          db.prepare("UPDATE workspace SET state=? WHERE id=1").run(
            JSON.stringify(s),
          );
          db.exec("COMMIT");
          return send(res, 200, { ok: true, ...result });
        } catch (e) {
          /* SAP committed but the local transaction did not (another request moved the
             customer, or a later validation in command() failed). That SAP customer is
             real and permanent — SAP can block or archive a business partner but never
             delete one — so it must never be invisible to LAS. Per the controller ruling on
             this task, only the audit row is written; no field is added to the customer
             record, since that field appears nowhere in the design's data model and
             migrate() does not cover it.

             The number goes to the log FIRST, before the rollback and before any write:
             pre.sapCustomer exists only in this process's memory, and a disk-full database
             would otherwise lose the only record that a real business partner was made. */
          const detail = pre?.sapCustomer
            ? `SAP customer ${pre.sapCustomer} ${pre.adopted ? "already existed and was adopted" : "was created"} but the approval was not committed: ${e.message}`
            : "";
          if (pre?.sapCustomer)
            console.error(
              `SAP_CUSTOMER_ORPHANED customer=${b.payload?.id || "unknown"} businessPartner=${pre.sapCustomer}: ${detail}`,
            );
          rollbackQuietly();
          if (pre?.sapCustomer) {
            try {
              recordAudit(
                u,
                "SAP_CUSTOMER_ORPHANED",
                b.payload?.id || "Workspace",
                detail,
              );
            } catch (auditError) {
              // A failure recording the orphan must never mask the original error.
              console.error(
                "Could not record SAP_CUSTOMER_ORPHANED:",
                auditError?.message || String(auditError),
              );
            }
          }
          throw e;
        }
      }
      /*
       * Administrator reset. Not a command(): it is not part of any workflow, needs no
       * maker/checker separation, and deletes across every collection at once — routing it
       * through the workflow engine would only disguise what it is. The typed confirmation
       * is required server-side as well as in the dialog, so nothing can reset the
       * workspace by accident, including a stray request.
       */
      if (route === "/api/admin/reset" && req.method === "POST") {
        if (u.role !== "admin")
          throw new DomainError(
            "Only an administrator can reset the workspace.",
            403,
          );
        const b = await body(req);
        if (b.confirm !== "RESET")
          throw new DomainError("Type RESET to confirm the workspace reset.");
        db.exec("BEGIN IMMEDIATE");
        try {
          const s = migrate(read());
          const removed = resetWorkspace(s, u);
          db.prepare("UPDATE workspace SET state=? WHERE id=1").run(
            JSON.stringify(s),
          );
          db.exec("COMMIT");
          return send(res, 200, { ok: true, removed });
        } catch (e) {
          rollbackQuietly();
          throw e;
        }
      }
      if (route.startsWith("/api/documents/") && req.method === "GET") {
        const did = route.split("/").pop();
        const d = read()
          .customers.flatMap((c) => c.documents)
          .find((d) => d.id === did);
        if (!d) throw new DomainError("Document not found.", 404);
        res.writeHead(200, {
          "Content-Type": d.mime,
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(d.name)}`,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        });
        return res.end(Buffer.from(d.content, "base64"));
      }
      throw new DomainError("API route not found.", 404);
    }
    if (req.method !== "GET") throw new DomainError("Method not allowed.", 405);
    const dist = path.join(root, "dist");
    let f = path.resolve(dist, "." + decodeURIComponent(route));
    if (!f.startsWith(dist + path.sep) && f !== dist)
      throw new DomainError("Not found.", 404);
    if (!existsSync(f) || !path.extname(f)) f = path.join(dist, "index.html");
    if (!existsSync(f))
      return send(res, 503, {
        error: "Build the frontend with npm run build, or use npm run dev.",
      });
    const types = {
      ".html": "text/html",
      ".js": "text/javascript",
      ".css": "text/css",
      ".png": "image/png",
      ".svg": "image/svg+xml",
      ".woff2": "font/woff2",
    };
    res.writeHead(200, {
      "Content-Type": types[path.extname(f)] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'",
    });
    res.end(readFileSync(f));
  } catch (e) {
    if (!res.headersSent)
      send(res, e.status || 500, {
        error: e.status ? e.message : "The request could not be completed.",
      });
    if (!e.status) console.error(e);
  }
});
server.listen(Number(process.env.PORT || 3016), "127.0.0.1", () => {
  /* The banner names the mode the code will actually take, not the raw variable: SAP_MODE
     is matched exactly, so "Live" or "live " are simulation and must not read as live.
     A value that is neither is called out rather than silently downgraded. */
  const warning = sapModeWarning();
  if (warning) console.warn(`WARNING: ${warning}`);
  console.log(
    `LAS Central running at http://127.0.0.1:${process.env.PORT || 3016} · ${effectiveSapMode()}${
      effectiveSapMode() === "live"
        ? " · LIVE SAP: approvals create real, undeletable business partners"
        : ""
    }`,
  );
});
