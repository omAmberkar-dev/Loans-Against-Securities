import { createServer } from "node:http";

/*
 * A stand-in for the four SAP services behind a customer request's documents, on one port, told
 * apart by the first path segment of each service's base:
 *   /types   ZFS_SD_DMSCATEGORY, DmsDocType filtered by Category (C67's six types)
 *   /dms     ZFS_SB_ALMDMSDOC_O4_API: Upload, CreateNewVersion, GetOriginal(), SetDeletionFlag
 *   /links   ZAPI_FS_LAS_WEB_T017_O4, LasCustomerDocument (key RequestID + DocNumber, ETag, If-Match)
 *   /lasweb  ZFS_SD_LASWEB, LasWebTP('<id>') read only (the request's status)
 * The CSRF handshake answers a token and a session cookie. `fail` makes one kind of call fail:
 * { upload, link, patch, flag, remove } → SAP's 400 with a message. State lives in this object only.
 */
export const C67 = [
  ["D01", "PAN card", "X"],
  ["D02", "Aadhaar card", ""],
  ["D03", "GST registration certificate", ""],
  ["D04", "Bank account proof", ""],
  ["D05", "CIN / certificate of incorporation", ""],
  ["D06", "Other supporting documents", ""],
].map(([DocType, Description, IsRequired]) => ({ Category: "C67", DocType, Description, ShortDescription: "", DmsDocumentType: "TRM", IsRequired }));

export async function startFakeCustomerDocs(options = {}) {
  const state = { types: [...C67], dms: new Map(), links: new Map(), requests: {}, calls: [], fail: {}, next: 10000004000, version: 0, ...options };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const json = (status, body, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(body === undefined ? "" : JSON.stringify(body));
    };
    const error = (status, message) => json(status, { error: { code: "X", message } });
    if (req.headers["x-csrf-token"] === "Fetch") {
      res.writeHead(200, { "x-csrf-token": "tok", "Set-Cookie": "SAP_SESSIONID=s1; path=/" });
      return res.end("{}");
    }
    let raw = "";
    for await (const c of req) raw += c;
    const body = raw ? JSON.parse(raw) : undefined;
    const path = decodeURIComponent(url.pathname);
    const [, service, ...rest] = path.split("/");
    const tail = rest.join("/");
    state.calls.push(`${req.method} /${service}/${tail}`);
    const failing = (kind) => state.fail[kind] && error(400, state.fail[kind]);

    if (service === "types" && req.method === "GET" && tail === "DmsDocType") {
      const category = (url.searchParams.get("$filter") || "").match(/Category eq '(.*)'/)?.[1];
      return json(200, { value: state.types.filter((t) => t.Category === category) });
    }
    if (service === "lasweb") {
      const id = tail.match(/^LasWebTP\('(.*)'\)$/)?.[1];
      const row = id && state.requests[id];
      return row ? json(200, { RequestID: id, BusinessPartner: "", "@odata.etag": 'W/"r1"', ...row }) : error(404, "Resource not found");
    }
    if (service === "dms") {
      const key = tail.match(/^Document\(DocumentNumber='(\d{25})',DocumentVersion='(\d\d)'\)\/SAP__self\.(\w+)/);
      if (req.method === "POST" && tail === "Document/SAP__self.Upload") {
        if (state.fail.upload) return failing("upload");
        const number = String(state.next++);
        state.dms.set(number, { versions: [{ FileName: body.FileName.toUpperCase(), MimeType: body.MimeType, Content: body.Content, Description: body.Description }], flags: new Set() });
        return json(200, { DocumentNumber: number, DocumentVersion: "00", FileName: body.FileName.toUpperCase() });
      }
      if (!key) return error(404, "Not found");
      const doc = state.dms.get(key[1].replace(/^0+/, ""));
      if (!doc || !doc.versions[Number(key[2])]) return error(404, "Document not found");
      if (key[3] === "CreateNewVersion" && req.method === "POST") {
        doc.versions.push({ FileName: body.FileName, MimeType: body.MimeType, Content: body.Content });
        return json(200, { DocumentNumber: key[1], DocumentVersion: String(doc.versions.length - 1).padStart(2, "0") });
      }
      if (key[3] === "GetOriginal" && req.method === "GET") return json(200, doc.versions[Number(key[2])]);
      if (key[3] === "SetDeletionFlag" && req.method === "POST") {
        if (state.fail.flag) return failing("flag");
        doc.flags.add(key[2]);
        return json(200, { DeletionFlag: true });
      }
      return error(405, "Method not allowed");
    }
    if (service === "links") {
      const etag = (row) => `W/"${row.__v}"`;
      const out = (row) => {
        const { __v, ...rest } = row;
        return { ...rest, "@odata.etag": etag(row) };
      };
      if (tail === "LasCustomerDocument") {
        if (req.method === "GET") {
          const id = (url.searchParams.get("$filter") || "").match(/RequestID eq '(.*)'/)?.[1];
          const rows = [...state.links.values()].filter((r) => r.RequestID === id);
          return json(200, { value: rows.sort((a, b) => (a.DocType + a.DocNumber).localeCompare(b.DocType + b.DocNumber)).map(out) });
        }
        if (req.method === "POST") {
          if (state.fail.link) return failing("link");
          const k = `${body.RequestID}|${body.DocNumber}`;
          if (state.links.has(k)) return error(400, "Entry already exists");
          const row = { ...body, __v: ++state.version };
          state.links.set(k, row);
          return json(201, out(row));
        }
      }
      const key = tail.match(/^LasCustomerDocument\(RequestID='(.*)',DocNumber='(\d+)'\)$/);
      if (!key) return error(404, "Not found");
      const k = `${key[1]}|${key[2]}`;
      const row = state.links.get(k);
      if (!row) return error(404, "Resource not found");
      if (req.method === "GET") return json(200, out(row));
      if (req.headers["if-match"] !== etag(row) && req.headers["if-match"] !== "*") return error(412, "Precondition failed");
      if (req.method === "PATCH") {
        if (state.fail.patch) return failing("patch");
        Object.assign(row, body, { __v: ++state.version });
        return json(204);
      }
      if (req.method === "DELETE") {
        if (state.fail.remove) return failing("remove");
        state.links.delete(k);
        return json(204);
      }
    }
    return error(404, "Not found");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const service = (path) => ({ key: `${path}-${Math.random()}`, base: `${base}/${path}`, client: "100", authHeader: "Basic test", rejectUnauthorized: false, timeoutMs: 2000 });
  return {
    state,
    base,
    services: () => ({
      documents: service("links"),
      dms: service("dms"),
      docTypes: { ...service("types"), defaults: { CustomerCategory: "C67" } },
      requests: service("lasweb"),
    }),
    close: () => new Promise((r) => server.close(r)),
  };
}
