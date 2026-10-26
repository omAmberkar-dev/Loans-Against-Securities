import { createServer } from "node:http";

/*
 * A stand-in for the SAP service ZFS_SD_LASWEB (entity set LasWebTP), as read from its $metadata:
 * key RequestID, every property NOT NULL except CreatedDate, ChangedDate and LocalLastChangedAt, each
 * with its MaxLength, the CSRF handshake, an ETag per row and If-Match on PATCH. It can be told to
 * misbehave the way the real one can: a method it does not allow, a POST that commits and then goes
 * silent, a refusal, or an outage. The rows live only in this object; it is a test double, not a store.
 */
export const LIMITS = {
  RequestID: 10, BusinessPartner: 10, Gstin: 20, Pan: 10, Aadhar: 12, CustomerType: 2, YearEst: 4,
  MsmeStatus: 3, UdyamRegNo: 20, Rm: 10, ClientName: 200, ClientAddress: 200, Country: 3,
  PostalCode: 10, StateName: 20, City: 40, CompRegno: 21, MobileNo: 30, Email: 241, AcNo: 20,
  AcName: 200, BankName: 20, Branch: 20, Ifsc: 20, Currency: 3, CreatedBy: 12, CreatedTime: 8,
  ChangedBy: 12, ChangedTime: 8, status: 2, Remark: 255, demat_id: 16, dp_id: 8, bo_id: 16, depository: 4, status: 2,
};
const OPTIONAL = new Set(["CreatedDate", "ChangedDate", "LocalLastChangedAt"]);
/* The service's $metadata, as SAP writes it, from the lengths this fake enforces (the times are
   Edm.TimeOfDay in SAP, so they carry no MaxLength there). */
const metadataOf = (limits) =>
  `<?xml version="1.0" encoding="utf-8"?><edmx:Edmx Version="4.0"><edmx:DataServices><Schema Namespace="com.sap.gateway.srvd_a2x.zfs_sd_lasweb.v0001">` +
  `<EntityType Name="LasWebTPType"><Key><PropertyRef Name="RequestID"/></Key>` +
  Object.entries(limits)
    .map(([name, max]) => (/Time$/.test(name) ? `<Property Name="${name}" Type="Edm.TimeOfDay"/>` : `<Property Name="${name}" Type="Edm.String" MaxLength="${max}"/>`))
    .join("") +
  `</EntityType><EntityContainer Name="Container"><EntitySet Name="LasWebTP" EntityType="com.sap.gateway.srvd_a2x.zfs_sd_lasweb.v0001.LasWebTPType"/></EntityContainer></Schema></edmx:DataServices></edmx:Edmx>`;

export async function startFakeLasWeb(options = {}) {
  const state = {
    rows: [],
    token: "tok-1",
    posts: [],
    patches: [],
    reads: 0,
    csrfFetches: 0,
    noInsert: false, // POST answers 405, as a read-only entity does
    noUpdate: false,
    hangPost: false, // commits the row, then never answers
    hangPatch: false, // commits the change, then never answers
    failPost: null, // a message: POST answers 400 with it
    failReads: false, // GET answers 500
    limits: { ...LIMITS }, // what POST and PATCH enforce and $metadata declares: widen one as SAP would
    metadataReads: 0,
    ...options,
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const json = (status, body, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    const error = (status, message) => json(status, { error: { code: "X", message } });
    if (req.headers["x-csrf-token"] === "Fetch") {
      state.csrfFetches++;
      res.writeHead(200, { "x-csrf-token": state.token, "Set-Cookie": "SAP_SESSIONID_DS4_100=abc; path=/" });
      return res.end("{}");
    }
    const path = decodeURIComponent(url.pathname);
    const keyed = path.match(/\/LasWebTP\('(.*)'\)$/);
    const isSet = /\/LasWebTP$/.test(path);
    if (req.method === "GET" && path.endsWith("/$metadata")) {
      state.metadataReads++;
      res.writeHead(200, { "Content-Type": "application/xml" });
      return res.end(metadataOf(state.limits));
    }
    if (req.method === "GET") {
      state.reads++;
      if (state.failReads) return error(500, "Unspecified provider error occurred.");
      if (keyed) {
        const row = state.rows.find((r) => r.RequestID === keyed[1].replace(/''/g, "'"));
        return row ? json(200, { "@odata.etag": `W/"${row.__v}"`, ...strip(row) }) : error(404, "Resource not found for entity 'ZFS_C_LASWEBTP'");
      }
      if (!isSet) return error(404, "Not found");
      let rows = state.rows;
      const filter = url.searchParams.get("$filter") || "";
      for (const part of filter ? filter.split(" and ") : []) rows = rows.filter((r) => matches(r, part));
      const count = rows.length;
      const top = Number(url.searchParams.get("$top") ?? 1000);
      const skip = Number(url.searchParams.get("$skip") ?? 0);
      rows = [...rows].reverse().slice(skip, skip + top);
      return json(200, {
        ...(url.searchParams.get("$count") === "true" && { "@odata.count": count }),
        value: rows.map((r) => ({ "@odata.etag": `W/"${r.__v}"`, ...strip(r) })),
      });
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (req.headers["x-csrf-token"] !== state.token) return error(403, "CSRF token validation failed");
    if (req.method === "POST") {
      if (!isSet) return error(405, "The specified HTTP method is not allowed for the resource identified by the Data Service Request URI");
      if (state.noInsert) return error(405, "The specified HTTP method is not allowed for the resource identified by the Data Service Request URI");
      if (state.failPost) return error(400, state.failPost);
      const row = JSON.parse(raw);
      for (const [field, max] of Object.entries(state.limits)) {
        if (row[field] === undefined) return error(400, `Property '${field}' is missing`);
        if (String(row[field]).length > max) return error(400, `Property '${field}' has invalid value '${row[field]}'`);
      }
      for (const field of Object.keys(LIMITS)) if (OPTIONAL.has(field)) continue;
      if (state.rows.some((r) => r.RequestID === row.RequestID)) return error(400, `Entity with key ${row.RequestID} already exists`);
      state.rows.push({ ...row, __v: 1 });
      state.posts.push(row);
      if (state.hangPost) return;
      return json(201, { "@odata.etag": 'W/"1"', ...row });
    }
    if (req.method === "PATCH" && keyed) {
      if (state.noUpdate) return error(405, "The specified HTTP method is not allowed for the resource identified by the Data Service Request URI");
      const row = state.rows.find((r) => r.RequestID === keyed[1]);
      if (!row) return error(404, "Resource not found for entity 'ZFS_C_LASWEBTP'");
      const ifMatch = req.headers["if-match"];
      if (ifMatch !== "*" && ifMatch !== `W/"${row.__v}"`) return error(412, "ETag precondition failed");
      const patch = JSON.parse(raw);
      for (const [field, value] of Object.entries(patch)) {
        if (!(field in state.limits) && !OPTIONAL.has(field)) return error(400, `Property '${field}' does not exist`);
        if (state.limits[field] && String(value).length > state.limits[field]) return error(400, `Property '${field}' has invalid value '${value}'`);
      }
      Object.assign(row, patch);
      row.__v += 1;
      state.patches.push({ id: keyed[1], patch, ifMatch });
      if (state.hangPatch) return;
      res.writeHead(204);
      return res.end();
    }
    return error(405, "The specified HTTP method is not allowed for the resource identified by the Data Service Request URI");
  });
  const strip = ({ __v, ...row }) => row;
  const matches = (row, part) => {
    if (!part.includes("contains(") && part.includes(" or ")) return part.replace(/^\(|\)$/g, "").split(" or ").some((p) => matches(row, p));
    const eq = part.match(/^\(?(\w+) (eq|ne) '(.*?)'\)?$/);
    if (eq) return eq[2] === "eq" ? String(row[eq[1]]) === eq[3] : String(row[eq[1]]) !== eq[3];
    const any = part.match(/contains\((\w+),'(.*?)'\)/g);
    if (any) return any.some((c) => { const m = c.match(/contains\((\w+),'(.*?)'\)/); return String(row[m[1]]).includes(m[2]); });
    return true;
  };
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    state,
    base,
    service: { key: "lasWeb-test", base, client: "100", authHeader: "Basic test", rejectUnauthorized: false, timeoutMs: 400, unavailable: undefined },
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(resolve); }),
  };
}
