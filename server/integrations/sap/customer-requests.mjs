/*
 * Request customer account, saved in SAP instead of LAS's own database (CUSTOMER_STORE=sap).
 *
 * The store is the OData V4 service ZFS_SD_LASWEB (registry key "lasWeb"), entity set LasWebTP,
 * key RequestID, read from its $metadata on 2026-10-14. Each customer request is one row of the
 * custom table behind it; nothing is copied anywhere in LAS. Every function takes the service
 * (config/sap-services.json) and answers only from what SAP says:
 *
 *   createRequest   POST a row, then read it back; an unconfirmed POST is settled by asking SAP
 *   getRequest      GET one row by its key
 *   listRequests    GET rows, newest first, with $filter / $top / $skip / $count
 *   markApproved    PATCH BusinessPartner onto the row (If-Match its ETag)
 *
 * What the table cannot hold (see docs/SAP-PERSISTENCE-REQUIREMENTS.md): a status, the checker's
 * remarks and rejection reason, the history, the attached document names, the CIN. So a request
 * here is Pending until a business partner number is on its row, and Approved after; return,
 * reject and resubmit are refused by name, never kept somewhere else.
 *
 * What is unconfirmed: whether SAP assigns RequestID itself (LAS supplies one that fits the 10
 * characters), the SAP codes for customer type and MSME status (config/sap-customer-fields.json,
 * "requestCodes", writes are refused until "confirmed" is true), and that the service accepts
 * POST and PATCH at all (its metadata declares no insert/update permissions).
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DomainError, localStamp } from "../../services/index.mjs";
import { joinPhone } from "../../services/vendor-request-rules.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { countryCode, countryName } from "./countries.mjs";

export const SET = "LasWebTP";

/* Property lengths from $metadata. A value longer than its property is refused by name: it is never cut. */
export const LIMITS = {
  RequestID: 10, BusinessPartner: 10, Gstin: 20, Pan: 10, Aadhar: 12, CustomerType: 2, YearEst: 4,
  MsmeStatus: 3, UdyamRegNo: 20, Rm: 10, ClientName: 200, ClientAddress: 200, Country: 3,
  PostalCode: 10, StateName: 20, City: 40, CompRegno: 20, MobileNo: 30, Email: 241, AcNo: 20,
  AcName: 20, BankName: 20, Branch: 20, Ifsc: 20, Currency: 3, CreatedBy: 12, ChangedBy: 12,
};
/* What each property is called on the form, for the messages. */
const LABELS = {
  Gstin: "GSTIN", Pan: "PAN", Aadhar: "Aadhaar number", CustomerType: "Customer type", YearEst: "Year established",
  MsmeStatus: "MSME status", UdyamRegNo: "Udyam number", Rm: "Relationship manager", ClientName: "Customer legal name",
  ClientAddress: "Address", Country: "Country", PostalCode: "Postal code", StateName: "State", City: "City",
  CompRegno: "Company registration number", MobileNo: "Phone number", Email: "Email address", AcNo: "Account number",
  AcName: "Account holder name", BankName: "Bank name", Branch: "Branch name", Ifsc: "IFSC code", Currency: "Currency",
};

let codes;
/* config/sap-customer-fields.json, or the file SAP_CUSTOMER_FIELDS_CONFIG names (an operator's alternative; the tests use it). */
function loadCodes() {
  const file = process.env.SAP_CUSTOMER_FIELDS_CONFIG || new URL("../../../config/sap-customer-fields.json", import.meta.url);
  return (codes ??= JSON.parse(readFileSync(file, "utf8")).requestCodes);
}
/** Test hook: use these codes (or, with nothing, read the file again). */
export const setCodes = (value) => {
  codes = value;
};

/* The id LAS gives a new request: "CR" and 8 hex digits, 10 characters, the length of RequestID. */
export const newRequestId = () => "CR" + randomBytes(4).toString("hex").toUpperCase();

const key = (id) => `${SET}('${String(id).replace(/'/g, "''")}')`;
const lit = (value) => `'${String(value).replace(/'/g, "''")}'`;
const str = (v) => String(v ?? "").trim();

/* ------------------------------------------------------------------ form <-> row */

/**
 * The row for a request's form values. Throws one DomainError naming every value SAP's table cannot
 * take (too long, no code, no country key) so the maker can fix them all at once.
 */
export function toRow(v, { createdBy, id }) {
  const c = loadCodes();
  if (c.confirmed !== true)
    throw new DomainError(
      "The SAP codes for customer type and MSME status are not confirmed yet, so LAS will not write a customer request to SAP. Check them with the SAP team, then set requestCodes.confirmed to true in config/sap-customer-fields.json.",
      501,
    );
  const problems = [];
  const code = (table, value, what) => {
    const found = c[table]?.[value];
    if (!found) problems.push(`${what} "${value}" has no SAP code (config/sap-customer-fields.json, requestCodes.${table}).`);
    return found || "";
  };
  const stamp = localStamp();
  const row = {
    RequestID: id,
    BusinessPartner: "",
    Gstin: str(v.gstin).toUpperCase(),
    Pan: str(v.pan).toUpperCase(),
    Aadhar: str(v.aadhaar).replace(/\s/g, ""),
    CustomerType: code("customerType", v.vendorType, "Customer type"),
    YearEst: str(v.yearEstablished),
    MsmeStatus: code("msmeStatus", v.msmeStatus, "MSME status"),
    UdyamRegNo: str(v.udyamNumber),
    // The relationship manager is a business partner number in SAP; a name with no number is left blank.
    Rm: v.assignedRm ? c.rm?.[v.assignedRm] || "" : "",
    ClientName: str(v.vendorLegalName),
    ClientAddress: str(v.registeredAddress1),
    Country: countryCode(v.registeredCountry || "India") || "",
    PostalCode: str(v.registeredPostalCode),
    StateName: str(v.registeredState),
    City: str(v.registeredCity),
    CompRegno: str(v.registrationNumber),
    MobileNo: joinPhone(v.vendorPhoneCode, str(v.vendorPhone)),
    Email: str(v.vendorEmail).toLowerCase(),
    AcNo: str(v.accountNumber),
    AcName: str(v.accountHolderName),
    BankName: str(v.bankName),
    Branch: str(v.branchName),
    Ifsc: str(v.ifsc).toUpperCase(),
    Currency: str(v.currency).toUpperCase(),
    CreatedBy: createdBy,
    CreatedDate: stamp.date,
    CreatedTime: stamp.time,
    ChangedBy: createdBy,
    ChangedDate: stamp.date,
    ChangedTime: stamp.time,
  };
  if (!row.Country) problems.push(`Country "${v.registeredCountry}" has no SAP country key.`);
  for (const [field, max] of Object.entries(LIMITS)) {
    const value = String(row[field] ?? "");
    if (value.length > max)
      problems.push(`${LABELS[field] || field} is ${value.length} characters; the SAP table holds ${max}.`);
  }
  if (problems.length)
    throw new DomainError(`SAP's customer request table cannot take this request as entered. ${problems.join(" ")}`);
  return row;
}

/** What a row is, as the screens know a request (the shape the queue and its popup read). */
export function rowToRequest(row) {
  const c = loadCodes();
  const reverse = (table, value) => Object.entries(c[table] || {}).find(([, code]) => code === value)?.[0] || value;
  const approved = Boolean(str(row.BusinessPartner));
  const at = (d, t) => [d, t].filter(Boolean).join(" ");
  return {
    id: row.RequestID,
    name: row.ClientName,
    type: reverse("customerType", row.CustomerType),
    pan: row.Pan,
    email: row.Email,
    phone: row.MobileNo,
    values: {
      vendorLegalName: row.ClientName,
      vendorType: reverse("customerType", row.CustomerType),
      // MobileNo holds the dialling code and the number in one string. Only +91 is split (the SAP customer
      // creation takes Indian numbers only); any other prefix is marked "+", which that creation refuses.
      vendorPhoneCode: String(row.MobileNo || "").startsWith("+91") ? "+91" : String(row.MobileNo || "").startsWith("+") ? "+" : "",
      vendorPhone: String(row.MobileNo || "").startsWith("+91") ? String(row.MobileNo).slice(3) : row.MobileNo,
      vendorEmail: row.Email,
      yearEstablished: row.YearEst,
      currency: row.Currency,
      registrationNumber: row.CompRegno,
      msmeStatus: reverse("msmeStatus", row.MsmeStatus),
      assignedRm: reverse("rm", row.Rm),
      udyamNumber: row.UdyamRegNo,
      registeredAddress1: row.ClientAddress,
      registeredCity: row.City,
      registeredState: row.StateName,
      registeredPostalCode: row.PostalCode,
      registeredCountry: countryName(row.Country),
      pan: row.Pan,
      gstin: row.Gstin,
      aadhaar: row.Aadhar,
      cin: "",
      accountHolderName: row.AcName,
      bankName: row.BankName,
      branchName: row.Branch,
      accountNumber: row.AcNo,
      ifsc: row.Ifsc,
    },
    documents: {},
    status: approved ? "Approved" : "Pending",
    createdBy: row.CreatedBy,
    createdAt: row.CreatedDate || "",
    approvedBy: approved ? row.ChangedBy : "",
    approvedAt: approved ? at(row.ChangedDate, String(row.ChangedTime || "").slice(0, 8)) : "",
    sapCustomer: approved ? row.BusinessPartner : "",
    sapStatus: approved ? "Created" : "",
    history: [],
    etag: row["@odata.etag"] || "",
  };
}

/* ------------------------------------------------------------------ SAP answers */

/* A readable failure for an answer that is not a success. `what` names the step ("create the request"). */
function refusal(res, what) {
  const detail = odataErrorMessage(res.body);
  if (res.status === 502) return new DomainError(`SAP could not be reached to ${what}. ${detail}`, 503);
  if (res.status === 401 || res.status === 403)
    return new DomainError(`SAP refused to ${what} (HTTP ${res.status}): the server's SAP login or CSRF token was not accepted. ${detail}`, 502);
  if (res.status === 404) return new DomainError(`SAP does not have the ${SET} resource to ${what}. ${detail}`, 502);
  if (res.status === 405)
    return new DomainError(
      `SAP does not allow this operation on ${SET} (HTTP method not allowed). It has to be enabled in the service's behavior definition before LAS can ${what}. ${detail}`,
      501,
    );
  if (res.status === 412) return new DomainError(`The request was changed in SAP meanwhile. Refresh and try again. ${detail}`, 409);
  if (res.status === 409) return new DomainError(`SAP reports a conflict while trying to ${what}. ${detail}`, 409);
  return new DomainError(`SAP could not ${what} (HTTP ${res.status}). ${detail}`, res.status >= 500 ? 502 : 400);
}

/** One row by its key, or null when SAP says it does not exist. Any other failure throws. */
export async function getRequest(service, id) {
  const res = await sapRequest(service, "GET", key(id), "$format=json");
  if (res.status === 200) return res.body;
  if (res.status === 404) return null;
  throw refusal(res, "read the request");
}

/**
 * Rows, newest first. `where` is a V4 $filter expression (see filterFor); `top` and `skip` page it;
 * the SAP count comes back too so a screen can say when it shows only part of the rows.
 */
export async function listRequests(service, { where = "", top = 500, skip = 0 } = {}) {
  const query = [
    where && `$filter=${encodeURIComponent(where)}`,
    `$orderby=${encodeURIComponent("CreatedDate desc,CreatedTime desc")}`,
    `$top=${Number(top)}`,
    `$skip=${Number(skip)}`,
    "$count=true",
    "$format=json",
  ]
    .filter(Boolean)
    .join("&");
  const res = await sapRequest(service, "GET", SET, query);
  if (res.status !== 200) throw refusal(res, "read the customer requests");
  const rows = Array.isArray(res.body?.value) ? res.body.value : null;
  if (!rows) throw new DomainError("SAP answered the customer request list in a shape LAS does not recognise.", 502);
  return { rows, count: Number(res.body["@odata.count"] ?? rows.length) };
}

/* A $filter from search terms. SAP stores these properties in upper case, so the text is matched as such. */
export function filterFor({ status, pan, city, type, search } = {}) {
  const parts = [];
  if (status === "Pending") parts.push("BusinessPartner eq ''");
  if (status === "Approved") parts.push("BusinessPartner ne ''");
  if (pan) parts.push(`Pan eq ${lit(String(pan).toUpperCase())}`);
  if (city) parts.push(`City eq ${lit(city)}`);
  if (type) parts.push(`CustomerType eq ${lit(type)}`);
  if (search) {
    const s = lit(String(search).toUpperCase());
    parts.push("(" + ["ClientName", "Pan", "Gstin", "Email", "MobileNo", "City"].map((f) => `contains(${f},${s})`).join(" or ") + ")");
  }
  return parts.join(" and ");
}

async function panTaken(service, pan) {
  // A failed check throws: "could not ask" must never read as "nobody has it".
  const { rows } = await listRequests(service, { where: filterFor({ pan }), top: 1 });
  return rows[0]?.RequestID || "";
}

/**
 * Creates a request row. Success only when SAP says so (HTTP 201) and the row reads back. If the
 * POST never completed, SAP is asked whether it committed the row rather than the POST being sent
 * again; a request SAP does not hold is reported as not saved.
 */
export async function createRequest(service, values, createdBy) {
  const taken = await panTaken(service, str(values.pan).toUpperCase());
  if (taken) throw new DomainError(`A customer request for this PAN already exists in SAP (${taken}).`);
  const id = newRequestId();
  const row = toRow(values, { createdBy, id });
  const res = await sapRequest(service, "POST", SET, "", row);
  if (res.status === 201 || res.status === 200) {
    const saved = await getRequest(service, id).catch(() => null);
    // SAP said 201: that is the answer. If the read-back fails the POST's own reply stands.
    return rowToRequest(saved || { ...row, ...(res.body && typeof res.body === "object" ? res.body : {}) });
  }
  if (res.status === 502) {
    let found = null;
    try {
      found = await getRequest(service, id);
    } catch {
      throw new DomainError(
        "SAP did not answer and LAS could not check whether it saved the request. Look for it in the queue before sending it again.",
        503,
      );
    }
    if (found) return rowToRequest(found);
    throw new DomainError("SAP did not answer, and the request is not in SAP. It was not saved: send it again.", 503);
  }
  throw refusal(res, "save the request");
}

/**
 * Writes the business partner number onto the row, which is what makes the request Approved. If
 * the PATCH is unconfirmed the row is read: a number already there is success; otherwise the error
 * names the partner SAP already has, because approving again will find it, never create another.
 */
export async function markApproved(service, id, { etag, businessPartner, approvedBy }) {
  if (String(businessPartner).length > LIMITS.BusinessPartner)
    throw new DomainError(`SAP returned business partner ${businessPartner}, longer than the ${LIMITS.BusinessPartner} characters the request table holds.`);
  const stamp = localStamp();
  const patch = { BusinessPartner: businessPartner, ChangedBy: approvedBy, ChangedDate: stamp.date, ChangedTime: stamp.time };
  const tell = (e) =>
    new DomainError(
      `SAP created customer ${businessPartner} but its number could not be saved on request ${id}: ${e.message} Approve again to retry; it will reuse ${businessPartner}.`,
      e.status || 502,
    );
  const res = await sapRequest(service, "PATCH", key(id), "", patch, { "if-match": etag || "*" });
  if (res.status >= 200 && res.status < 300) return rowToRequest((await getRequest(service, id).catch(() => null)) || { RequestID: id, ...patch });
  if (res.status === 502 || res.status === 412) {
    let now = null;
    try {
      now = await getRequest(service, id);
    } catch {
      throw tell(refusal(res, "update the request"));
    }
    if (now && str(now.BusinessPartner) === String(businessPartner)) return rowToRequest(now);
    throw tell(refusal(res, "update the request"));
  }
  throw tell(refusal(res, "update the request"));
}

/* What the server says about the store, for the screens. */
export const CAPABILITIES = {
  mode: "sap",
  canReject: false,
  canReturn: false,
  canResubmit: false,
  note: "SAP's customer request table has no status, remarks or history fields yet, so a request is Pending until SAP has its business partner, then Approved.",
};

export const UNSUPPORTED =
  "SAP's customer request table has no fields for a status, remarks or history yet, so LAS cannot reject, return or resubmit a request while it is the store. Ask the SAP team to add them (docs/SAP-PERSISTENCE-REQUIREMENTS.md).";
