/*
 * Request customer account, saved in SAP instead of LAS's own database (CUSTOMER_STORE=sap).
 *
 * The store is the OData V4 service ZFS_SD_LASWEB (registry key "lasWeb"), entity set LasWebTP,
 * key RequestID, read from its $metadata on 2026-10-14. Each customer request is one row of the
 * custom table behind it, ZFS_LAS_WEB_T009 (human, 2026-10-28); nothing is copied anywhere in LAS. Every function takes the service
 * (config/sap-services.json) and answers only from what SAP says:
 *
 *   createRequest   POST a row, then read it back; an unconfirmed POST is settled by asking SAP
 *   getRequest      GET one row by its key
 *   listRequests    GET rows, newest first, with $filter / $top / $skip / $count
 *   markApproved    PATCH BusinessPartner onto the row (If-Match its ETag)
 *
 * The request's status is the row's `status` code (STATUSES): Pending on create, then Approved
 * (with the business partner number), Rejected, or Reversed (an approval undone) by the checker
 * (setStatus). What the table cannot hold (see docs/SAP-PERSISTENCE-REQUIREMENTS.md): the
 * checker's remarks and rejection reason, the history, the CIN. The supporting documents are not
 * on the row either: they are SAP DMS files linked to the request by ZFS_LAS_WEB_T017
 * (customer-documents.mjs), read by the screens on their own. So
 * return for correction and resubmit are refused by name, never kept somewhere else; a rejection
 * reason is emailed, not stored. The Demat Account Details are columns of the row since 2026-10-19
 * (DEMAT_COLUMNS).
 *
 * What is unconfirmed: whether SAP assigns RequestID itself (LAS supplies one that fits the 10
 * characters), the SAP codes for customer type and MSME status (config/sap-customer-fields.json,
 * "requestCodes", writes are refused until "confirmed" is true), and that the service accepts
 * POST and PATCH at all (its metadata declares no insert/update permissions).
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DomainError, localStamp } from "../../services/index.mjs";
import { dematText, joinPhone, legalEntityTypeOf, udyamApplies } from "../../services/vendor-request-rules.mjs";
import { odataErrorMessage, sapGetRaw, sapRequest } from "./client.mjs";
import { countryCode, countryName } from "./countries.mjs";
import { LAS_STATUS } from "../../../src/utils/lasStatus.js";

/* Whose turn a portal-tracked request is, from T009's PortalStatus (Customer Central's core/auth.py): 00 draft, 01 and 06
   the LAS maker, 05 the LAS checker, 04 the customer (returned for correction). Anything else: none. */
const STAGE_OF = { "00": "draft", "01": "maker", "06": "maker", "05": "checker", "04": "customer" };
export const stageOf = (portalStatus) => STAGE_OF[String(portalStatus ?? "").trim()] || null;

export const SET = "LasWebTP";

/* Property lengths from $metadata. A value longer than its property is refused by name: it is
   never cut. What SAP's $metadata says now is what counts (readLimits): these are the lengths
   read on 2026-10-16 (CompRegno 21 and AcName 200 since the SAP team widened them), used only
   when the metadata cannot be read. */
export const LIMITS = {
  RequestID: 10, BusinessPartner: 10, Gstin: 20, Pan: 10, Aadhar: 12, CustomerType: 2, YearEst: 4,
  MsmeStatus: 3, UdyamRegNo: 20, Rm: 10, ClientName: 200, ClientAddress: 200, Country: 3,
  PostalCode: 10, StateName: 20, City: 40, CompRegno: 21, MobileNo: 30, Email: 241, AcNo: 20,
  AcName: 200, BankName: 20, Branch: 20, Ifsc: 20, Currency: 3, CreatedBy: 12, ChangedBy: 12,
  demat_id: 16, dp_id: 8, bo_id: 16, depository: 4, status: 2, LegalEntityType: 30,
};

/* The MaxLength of every string property of the entity type behind `set`, from a service's
   $metadata (OData V4 CSDL XML): { Property: length }, or null when the set is not found. */
export function limitsFromMetadata(xml, set = SET) {
  const typeName = String(xml).match(new RegExp(`<EntitySet Name="${set}" EntityType="(?:[^"]*\\.)?([^".]+)"`))?.[1];
  const type = typeName && String(xml).match(new RegExp(`<EntityType Name="${typeName}"[\\s\\S]*?</EntityType>`))?.[0];
  if (!type) return null;
  return Object.fromEntries([...type.matchAll(/<Property Name="([^"]+)"[^>]*?MaxLength="(\d+)"/g)].map(([, name, max]) => [name, Number(max)]));
}

/*
 * The lengths LasWebTP has now (human, 2026-10-16: a column widened in SAP must apply in LAS
 * without a code change). Read from $metadata at most every LIMITS_TTL_MS, so a change in SAP
 * applies within minutes and a burst of submissions costs one read. Metadata that cannot be
 * read (SAP down, the set renamed) leaves the last lengths read, or LIMITS: the POST itself
 * still goes to SAP, which refuses what does not fit.
 */
const LIMITS_TTL_MS = 5 * 60 * 1000;
const liveLimits = new Map(); // service base → { at, limits }
export async function readLimits(service, now = Date.now()) {
  const last = liveLimits.get(service.base);
  if (last && now - last.at < LIMITS_TTL_MS) return last.limits;
  const res = await sapGetRaw(service, "$metadata");
  const limits = res.status === 200 ? limitsFromMetadata(res.raw) : null;
  if (!limits) {
    console.error(`SAP's ${SET} $metadata could not be read (HTTP ${res.status}); checking lengths against the ${last ? "last ones read" : "built-in ones"}.`);
    return last?.limits || LIMITS;
  }
  liveLimits.set(service.base, { at: now, limits });
  return limits;
}
/** Test hook: forget the lengths read. */
export const resetLimits = () => liveLimits.clear();
/* What each property is called on the form, for the messages. */
const LABELS = {
  Gstin: "GSTIN", Pan: "PAN", Aadhar: "Aadhaar number", CustomerType: "Customer type", YearEst: "Year established",
  MsmeStatus: "MSME status", UdyamRegNo: "Udyam number", Rm: "Relationship manager", ClientName: "Customer legal name",
  ClientAddress: "Address", Country: "Country", PostalCode: "Postal code", StateName: "State", City: "City",
  CompRegno: "Company registration number", MobileNo: "Phone number", Email: "Email address", AcNo: "Account number",
  AcName: "Account holder name", BankName: "Bank name", Branch: "Branch name", Ifsc: "IFSC code", Currency: "Currency",
  demat_id: "Demat ID", dp_id: "DP ID", bo_id: "BO ID", depository: "Depository", status: "Status", LegalEntityType: "Legal entity type",
};

/*
 * The Demat Account Details (human, 2026-10-16): form field → LasWebTP property and its length, as
 * $metadata declares them since 2026-10-19 (the SAP team kept the table's column names). All four are
 * optional: a blank is sent as an empty string, like the other optional fields.
 */
export const DEMAT_COLUMNS = { dematId: "demat_id", dpId: "dp_id", boId: "bo_id", depository: "depository" };
export const DEMAT_LIMITS = { demat_id: 16, dp_id: 8, bo_id: 16, depository: 4 };

let codes, fields;
/* config/sap-customer-fields.json, or the file SAP_CUSTOMER_FIELDS_CONFIG names (an operator's alternative; the tests use it). */
const configFile = () => JSON.parse(readFileSync(process.env.SAP_CUSTOMER_FIELDS_CONFIG || new URL("../../../config/sap-customer-fields.json", import.meta.url), "utf8"));
function loadCodes() {
  return (codes ??= configFile().requestCodes);
}
/*
 * The row's status and remark properties (requestFields, human 2026-10-19: LasWebTP got
 * `status` (ZDE_LAS_STATUS: 01 pending, 02 approved, 03 rejected, 04 reversed, i.e. returned
 * to the maker) and `remark` (255), lower-case as SAP exposes them).
 */
function loadFields() {
  fields ??= { status: "status", remark: "Remark", ...(configFile().requestFields || {}) };
  return fields;
}
/** Test hook: use these codes (or, with nothing, read the file again). */
export const setCodes = (value) => {
  codes = value;
  fields = undefined;
};
export const REMARK_MAX = 255;
/*
 * The application status (`status`, CHAR 2, "LAS Web: Application Status"): a request's status → its
 * SAP code, from requestCodes.status in config/sap-customer-fields.json (human, 2026-10-19: 01 Pending,
 * 02 Approved, 03 Rejected, 04 Reversed). Rows written before the column existed have it blank, so on
 * reading a blank (or unknown) code the status is told by the business partner number. Pending and
 * Approved with no code are written blank, which reads back the same; Rejected and Reversed are not
 * written without their code, since a blank would read back as Pending or Approved.
 */
export const STATUSES = ["Pending", "Approved", "Rejected", "Reversed"];
const statusCode = (name) => loadCodes().status?.[name] || "";
function requiredCode(name) {
  const code = statusCode(name);
  if (!code) throw new DomainError(`The SAP status code for "${name}" is not set (config/sap-customer-fields.json, requestCodes.status).`, 501);
  return code;
}
const statusOf = (row) => {
  const mapped = Object.entries(loadCodes().status || {}).find(
    ([name, code]) => STATUSES.includes(name) && code && code === str(row.status),
  )?.[0];
  if (mapped === "Rejected" || mapped === "Reversed") return mapped;
  return str(row.BusinessPartner) ? "Approved" : mapped || "Pending";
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
/* The form field each SAP column comes from, for taking the user to the one that is too long. */
const FORM_FIELD = {
  Gstin: "gstin", Pan: "pan", Aadhar: "aadhaar", YearEst: "yearEstablished", UdyamRegNo: "udyamNumber",
  ClientName: "vendorLegalName", ClientAddress: "registeredAddress1", PostalCode: "registeredPostalCode",
  StateName: "registeredState", City: "registeredCity", CompRegno: "registrationNumber", MobileNo: "vendorPhone",
  Email: "vendorEmail", AcNo: "accountNumber", AcName: "accountHolderName", BankName: "bankName", Branch: "branchName",
  Ifsc: "ifsc", Currency: "currency", LegalEntityType: "legalEntityType",
};
/* `limits`: the lengths SAP's $metadata gives now (readLimits); LIMITS when not given. */
export function toRow(v, { createdBy, id, limits = LIMITS }) {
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
    // An Individual has no year of establishment; a value left from before the type changed is not sent.
    YearEst: v.vendorType === "Individual" ? "" : str(v.yearEstablished),
    MsmeStatus: code("msmeStatus", v.msmeStatus, "MSME status"),
    // Only a registered MSME gives its Udyam number (2026-11-16); one left from another status is not sent.
    UdyamRegNo: udyamApplies(v.msmeStatus) ? str(v.udyamNumber) : "",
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
    // The legal entity type of an Organization (SAP's LegalEntityType, CHAR 30, since 2026-11-24); an Individual has none.
    LegalEntityType: v.vendorType === "Individual" ? "" : legalEntityTypeOf(v.legalEntityType),
    // A new request is pending, with no checker remark yet.
    [loadFields().status]: LAS_STATUS.pending,
    [loadFields().remark]: "",
    ...Object.fromEntries(Object.entries(DEMAT_COLUMNS).map(([field, column]) => [column, dematText(v[field])])),
    status: statusCode("Pending"),
    CreatedBy: createdBy,
    CreatedDate: stamp.date,
    CreatedTime: stamp.time,
    ChangedBy: createdBy,
    ChangedDate: stamp.date,
    ChangedTime: stamp.time,
  };
  if (!row.Country) problems.push(`Country "${v.registeredCountry}" has no SAP country key.`);
  let first = "";
  for (const [field, max] of Object.entries({ ...LIMITS, ...limits })) {
    const value = String(row[field] ?? "");
    if (value.length > max) {
      problems.push(`${LABELS[field] || field} is ${value.length} characters; the SAP table holds ${max}.`);
      first ||= FORM_FIELD[field] || "";
    }
  }
  if (!row.Country) first ||= "registeredCountry";
  if (problems.length)
    throw new DomainError(`SAP's customer request table cannot take this request as entered. ${problems.join(" ")}`, 400, { field: first });
  return row;
}

/** What a row is, as the screens know a request (the shape the queue and its popup read). */
export function rowToRequest(row) {
  const c = loadCodes();
  const reverse = (table, value) => Object.entries(c[table] || {}).find(([, code]) => code === value)?.[0] || value;
  const f = loadFields();
  // A request the customer sent through Customer Central moves on its PortalStatus (onboarding-pushback.mjs): whose turn it is
  // (stage), a draft the customer has not submitted, one with the customer for correction (Returned), one the portal rejected.
  const stage = !str(row.BusinessPartner) && statusOf(row) === "Pending" ? stageOf(row.PortalStatus) : null;
  const status =
    stage === "draft" ? "Draft" : stage === "customer" ? "Returned" : str(row.PortalStatus) === "03" && !str(row.BusinessPartner) ? "Rejected" : statusOf(row);
  const approved = status === "Approved";
  const returnedForCorrection = status === "Reversed" && !str(row.BusinessPartner);
  const remark = str(row[f.remark]);
  const at = (d, t) => [d, t].filter(Boolean).join(" ");
  const decidedAt = at(row.ChangedDate, String(row.ChangedTime || "").slice(0, 8));
  const changed = at(row.ChangedDate, String(row.ChangedTime || "").slice(0, 8));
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
      legalEntityType: str(row.LegalEntityType),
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
      ...Object.fromEntries(Object.entries(DEMAT_COLUMNS).map(([field, column]) => [field, str(row[column])])),
    },
    // The documents are read from ZFS_LAS_WEB_T017 when a screen shows them (GET /api/customer-documents).
    documents: {},
    status,
    // The checker's remark: a rejection's reason, or what a return asks the maker to correct.
    ...(status === "Rejected" && { rejectionReason: remark, rejectedBy: row.ChangedBy, rejectedAt: decidedAt }),
    ...(returnedForCorrection && { returnRemarks: remark, returnItems: [], returnedBy: row.ChangedBy, returnedAt: decidedAt }),
    // The LAS user who sent it. SAP upper-cases it (MAKER); LAS user names are lower case, so it
    // is read back as LAS knows it: the maker's Edit & Reapply and the four-eyes checks compare it.
    createdBy: String(row.CreatedBy ?? "").toLowerCase(),
    // Who last wrote the row (lower case, as createdBy): on a Pending request, its maker or the maker
    // who edited it since (2026-11-17), whom the checker's four-eyes checks compare too.
    changedBy: String(row.ChangedBy ?? "").toLowerCase(),
    createdAt: row.CreatedDate || "",
    // The row keeps only its last change: who made it and when is the approval, rejection or reversal.
    approvedBy: approved ? row.ChangedBy : "",
    approvedAt: approved ? changed : "",
    rejectedBy: status === "Rejected" ? row.ChangedBy : "",
    rejectedAt: status === "Rejected" ? changed : "",
    reversedBy: status === "Reversed" ? row.ChangedBy : "",
    reversedAt: status === "Reversed" ? changed : "",
    // A reversed request keeps the business partner SAP created for it.
    sapCustomer: str(row.BusinessPartner),
    sapStatus: str(row.BusinessPartner) ? "Created" : "",
    // The portal's own status of the row (PortalStatus: 01 maker review, 05 checker review, 02 approved),
    // and whether the customer sent the request through Customer Central (Source SELF_SERVICE).
    portalStatus: str(row.PortalStatus),
    selfService: str(row.Source) === "SELF_SERVICE",
    // Whose turn a portal-tracked request is: "maker", "checker", "customer", "draft"; null for a request LAS's maker sent.
    stage,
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
export function filterFor({ status, pan, email, city, type, search, open } = {}) {
  const parts = [];
  // A blank code (a row from before the status column) is Pending or Approved by its business partner.
  const code = status && statusCode(status);
  if (status === "Pending") parts.push(`BusinessPartner eq '' and (${code ? `status eq ${lit(code)} or ` : ""}status eq '')`);
  else if (status === "Approved") parts.push(`(${code ? `status eq ${lit(code)} or ` : ""}(status eq '' and BusinessPartner ne ''))`);
  else if (status) parts.push(`status eq ${lit(requiredCode(status))}`);
  // open: leaves out the rejected and reversed requests, which no longer hold their PAN.
  if (open) for (const name of ["Rejected", "Reversed"]) if (statusCode(name)) parts.push(`status ne ${lit(statusCode(name))}`);
  if (pan) parts.push(`Pan eq ${lit(String(pan).toUpperCase())}`);
  // Email is the one property LAS writes in lower case (toRow), so it is matched as such.
  if (email) parts.push(`Email eq ${lit(String(email).trim().toLowerCase())}`);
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
  // A rejected or reversed request does not hold its PAN: the customer may send a fresh request.
  const { rows } = await listRequests(service, { where: filterFor({ pan, open: true }), top: 1 });
  return rows[0]?.RequestID || "";
}

/**
 * Creates a request row. Success only when SAP says so (HTTP 201) and the row reads back. If the
 * POST never completed, SAP is asked whether it committed the row rather than the POST being sent
 * again; a request SAP does not hold is reported as not saved.
 */
export async function createRequest(service, values, createdBy) {
  /* The two reads in front of the POST do not depend on each other, so they go to SAP together. */
  const reads = [panTaken(service, str(values.pan).toUpperCase()), readLimits(service)];
  for (const r of reads) r.catch(() => {}); // each awaited below; never an unhandled rejection
  const taken = await reads[0];
  if (taken) throw new DomainError(`A customer request for this PAN already exists in SAP (${taken}).`);
  const id = newRequestId();
  const row = toRow(values, { createdBy, id, limits: await reads[1] });
  const res = await sapRequest(service, "POST", SET, "", row);
  if (res.status === 201 || res.status === 200) {
    // SAP numbers the row itself (seen live 2026-10-19: 1000000009 for LAS's CR… id): read it by SAP's.
    const saved = await getRequest(service, str(res.body?.RequestID) || id).catch(() => null);
    // SAP said 201: that is the answer. If the read-back fails the POST's own reply stands.
    return rowToRequest(saved || { ...row, ...(res.body && typeof res.body === "object" ? res.body : {}) });
  }
  if (res.status === 502) {
    let found = null;
    try {
      // By LAS's id, or, since SAP may have numbered it, by its PAN (no other request holds it).
      found = await getRequest(service, id);
      const sapId = found ? "" : await panTaken(service, str(values.pan).toUpperCase());
      if (sapId) found = await getRequest(service, sapId);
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
  const f = loadFields();
  const patch = { BusinessPartner: businessPartner, status: statusCode("Approved"), [f.status]: LAS_STATUS.approved, [f.remark]: "", ChangedBy: approvedBy, ChangedDate: stamp.date, ChangedTime: stamp.time };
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

/* The portal's status of an approved request: Customer Central opens the customer's dashboard on 02. */
export const PORTAL_APPROVED = "02";

/*
 * Moves a self-service request's PortalStatus to 02 after markApproved has approved it. Only that
 * column is written, so BusinessPartner, status and remark stay as markApproved left them. SAP
 * enforces the transition itself (a refused move throws with SAP's own text). If the PATCH is
 * unconfirmed the row is read: already 02 is success. Temporary: replace this PATCH with the
 * checkerApprove action once SAP publishes it (see docs/SAP-PERSISTENCE-REQUIREMENTS.md).
 */
export async function markPortalApproved(service, id, { etag, portalStatus }) {
  if (str(portalStatus) === PORTAL_APPROVED) return;
  const res = await sapRequest(service, "PATCH", key(id), "", { PortalStatus: PORTAL_APPROVED }, { "if-match": etag || "*" });
  if (res.status >= 200 && res.status < 300) return;
  if (res.status === 502 || res.status === 412) {
    const now = await getRequest(service, id).catch(() => null);
    if (now && str(now.PortalStatus) === PORTAL_APPROVED) return;
  }
  throw refusal(res, "set the request's portal status");
}

/*
 * Fill only missing Demat Account Details on an existing customer row; never replace SAP's values,
 * and a blank never empties one. A value the row already holds that differs from the portal's (told
 * apart as the form keeps them: no spaces, capitals) is another demat account: then nothing is
 * filled, so no DP ID, BO ID or depository of one account is joined to another's, and the differing
 * columns come back in `conflicts` for the caller to report. { row, filled, conflicts }.
 */
export async function fillMissingDematDetails(service, row, values, changedBy) {
  const offered = Object.entries(DEMAT_COLUMNS).map(([field, column]) => [column, dematText(values[field])]);
  const conflicts = offered.filter(([column, value]) => value && str(row[column]) && dematText(row[column]) !== value).map(([column]) => column);
  if (conflicts.length) return { row, filled: [], conflicts };
  const patch = Object.fromEntries(offered.filter(([column, value]) => value && !str(row[column])));
  if (!Object.keys(patch).length) return { row, filled: [], conflicts };

  for (const [column, value] of Object.entries(patch))
    if (value.length > DEMAT_LIMITS[column])
      throw new DomainError(`SAP's ${column} column holds ${DEMAT_LIMITS[column]} characters; the Demat Account Details from the portal have ${value.length}.`);

  const stamp = localStamp();
  const write = {
    ...patch,
    ChangedBy: changedBy,
    ChangedDate: stamp.date,
    ChangedTime: stamp.time,
  };
  const matches = (saved) => saved && Object.entries(patch).every(([column, value]) => str(saved[column]) === value);
  const done = (saved) => ({ row: saved, filled: Object.keys(patch), conflicts });
  const res = await sapRequest(service, "PATCH", key(row.RequestID), "", write, { "if-match": row["@odata.etag"] || "*" });
  if (res.status >= 200 && res.status < 300) {
    const saved = await getRequest(service, row.RequestID);
    if (matches(saved)) return done(saved);
    throw new DomainError(`SAP accepted the Demat Account Details update for request ${row.RequestID}, but the values could not be confirmed by reading the row.`);
  }
  if (res.status === 502 || res.status === 412) {
    const saved = await getRequest(service, row.RequestID).catch(() => null);
    if (matches(saved)) return done(saved);
  }
  throw refusal(res, `save the Demat Account Details on request ${row.RequestID}`);
}

/**
 * The customer's missing Demat / Bank details written to its T009 row (human, 2026-11-20): `patch` is { column: value },
 * only for columns the row holds empty (a value already there is never replaced). PATCH with If-Match the row's ETag, then
 * the row is read back, and the values must be there. Every value fits its column (LIMITS). { row, filled }.
 */
export async function fillMissingColumns(service, row, patch, changedBy) {
  const empty = Object.fromEntries(Object.entries(patch).filter(([column, value]) => str(value) && !str(row[column])));
  if (!Object.keys(empty).length) return { row, filled: [] };
  const limits = await readLimits(service);
  for (const [column, value] of Object.entries(empty))
    if (limits[column] && String(value).length > limits[column])
      throw new DomainError(`SAP's ${column} column holds ${limits[column]} characters; the value entered has ${String(value).length}.`);
  const stamp = localStamp();
  const write = { ...empty, ChangedBy: str(changedBy).slice(0, 12), ChangedDate: stamp.date, ChangedTime: stamp.time };
  const matches = (saved) => saved && Object.entries(empty).every(([column, value]) => str(saved[column]) === value);
  const res = await sapRequest(service, "PATCH", key(row.RequestID), "", write, { "if-match": row["@odata.etag"] || "*" });
  if (res.status >= 200 && res.status < 300) {
    const saved = await getRequest(service, row.RequestID);
    if (matches(saved)) return { row: saved, filled: Object.keys(empty) };
    throw new DomainError(`SAP accepted the update of request ${row.RequestID}, but the values could not be confirmed by reading the row.`, 502);
  }
  if (res.status === 502 || res.status === 412) {
    const saved = await getRequest(service, row.RequestID).catch(() => null);
    if (matches(saved)) return { row: saved, filled: Object.keys(empty) };
  }
  throw refusal(res, `save the details on request ${row.RequestID}`);
}

/*
 * An approved change request's values written over the customer's T009 row (change-requests.mjs approve, 2026-12-07):
 * `patch` is { column: value }, every value replacing the one there (unlike fillMissingColumns). PATCH with If-Match the
 * row's ETag, then read back: the values must be there. Writing the same values again is harmless, so a retry is safe.
 */
export async function overwriteColumns(service, row, patch, changedBy) {
  const write = Object.fromEntries(Object.entries(patch).map(([c, v]) => [c, str(v)]));
  if (!Object.keys(write).length) return { row, written: [] };
  const limits = await readLimits(service);
  for (const [column, value] of Object.entries(write))
    if (limits[column] && value.length > limits[column]) throw new DomainError(`SAP's ${column} column holds ${limits[column]} characters; the new value has ${value.length}.`, 400);
  const stamp = localStamp();
  const matches = (saved) => saved && Object.entries(write).every(([column, value]) => str(saved[column]) === value);
  const res = await sapRequest(service, "PATCH", key(row.RequestID), "", { ...write, ChangedBy: str(changedBy).slice(0, 12), ChangedDate: stamp.date, ChangedTime: stamp.time }, { "if-match": row["@odata.etag"] || "*" });
  const saved = ok2(res) || res.status === 502 || res.status === 412 ? await getRequest(service, row.RequestID).catch(() => null) : null;
  if (matches(saved)) return { row: saved, written: Object.keys(write) };
  if (ok2(res)) {
    // Which columns did not read back as sent. Lengths only, never the values (bank account numbers).
    const differs = Object.entries(write)
      .filter(([column, value]) => !saved || str(saved[column]) !== value)
      .map(([column, value]) => `${column} (sent ${value.length} characters, SAP holds ${saved ? str(saved[column]).length : "no row"})`);
    console.error(`CHANGE_REQUEST_READBACK_MISMATCH ${row.RequestID}: ${differs.join("; ") || "row could not be read"}`);
    throw new DomainError(`SAP accepted the update of request ${row.RequestID}, but the new values could not be confirmed by reading the row: ${differs.join("; ") || "the row could not be read back"}.`, 502);
  }
  throw refusal(res, `save the approved change on request ${row.RequestID}`);
}
const ok2 = (res) => res.status >= 200 && res.status < 300;

/**
 * The checker's Reject ("Rejected") or Reverse ("Reversed"): the row's status code, with who changed
 * it and when (If-Match its ETag). If the PATCH is unconfirmed the row is read: the status already
 * there is success; anything else is reported, and nothing is assumed.
 */
export async function setStatus(service, id, { etag, status, changedBy }) {
  if (!["Rejected", "Reversed"].includes(status)) throw new DomainError(`A request cannot be set to "${status}" this way.`);
  const stamp = localStamp();
  const patch = { status: requiredCode(status), ChangedBy: changedBy, ChangedDate: stamp.date, ChangedTime: stamp.time };
  const what = status === "Rejected" ? "reject the request" : "reverse the request";
  const res = await sapRequest(service, "PATCH", key(id), "", patch, { "if-match": etag || "*" });
  if (res.status >= 200 && res.status < 300) return rowToRequest((await getRequest(service, id).catch(() => null)) || { RequestID: id, ...patch });
  if (res.status === 502) {
    const now = await getRequest(service, id).catch(() => null);
    if (now && statusOf(now) === status) return rowToRequest(now);
  }
  throw refusal(res, what);
}

/*
 * The checker's Reject (03) or Return (04), or the maker's Resubmit (01, the corrected values
 * with it): the row's status and remark, and who changed it, PATCHed with the row's ETag. An
 * unconfirmed PATCH is settled by reading the row: the status already there is success.
 */
export async function decideRequest(service, id, { etag, code, remark = "", by, values }) {
  const f = loadFields();
  const text = str(remark);
  if (text.length > REMARK_MAX) throw new DomainError(`The remark is ${text.length} characters; SAP's request table holds ${REMARK_MAX}.`);
  const stamp = localStamp();
  // A resubmission carries the maker's corrected values; the request keeps its id, maker and creation.
  const corrected = values ? toRow(values, { createdBy: by, id }) : {};
  for (const k of ["RequestID", "BusinessPartner", "CreatedBy", "CreatedDate", "CreatedTime"]) delete corrected[k];
  const patch = { ...corrected, [f.status]: code, [f.remark]: text, ChangedBy: by, ChangedDate: stamp.date, ChangedTime: stamp.time };
  const res = await sapRequest(service, "PATCH", key(id), "", patch, { "if-match": etag || "*" });
  if (res.status >= 200 && res.status < 300) return rowToRequest((await getRequest(service, id).catch(() => null)) || { RequestID: id, ...patch });
  if (res.status === 502) {
    const now = await getRequest(service, id).catch(() => null);
    if (now && str(now[f.status]) === code) return rowToRequest(now);
  }
  throw refusal(res, "update the request");
}

/* What the server says about the store, for the screens. */
export const CAPABILITIES = {
  mode: "sap",
  canReject: true,
  canReverse: true,
  canReturn: true,
  canResubmit: true,
  note: "SAP's customer request table keeps the status and checker remark. Request history is not stored.",
};

export const UNSUPPORTED =
  "This customer request action is not supported.";
