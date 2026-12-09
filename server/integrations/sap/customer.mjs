import { CUSTOMER_ROLES } from "./bp-roles.mjs";
import { assertReady } from "../customer-readiness.mjs";
import { cinApplies, udyamApplies } from "../../services/vendor-request-rules.mjs";
import { readFileSync } from "node:fs";
import { ensureBankKey } from "./bank-key.mjs";
import { ensureSiAuthorizations } from "./si-authorizations.mjs";
import { DomainError, checkCustomerApprovalAllowed, command, can } from "../../services/index.mjs";
import { loadServices, sapRequest } from "./client.mjs";
import { urlConfigVersion } from "../url-config.mjs";
import { lasSancService, prepareApplication } from "./lookups.mjs";
import { createDrawdownRow, decideDrawdownRow, deleteSchedule, drawdownRowPath, editDrawdownRow, resubmitDrawdownRow } from "./drawdown.mjs";
import { createDrawdownInstrument } from "./irate.mjs";
import { approveApplication } from "./facility.mjs";
import { agreementFlowOn, offerAgreement, recordSignature, withdrawAgreement } from "./sanction-agreement.mjs";
import { base64ToBytes } from "../../../src/utils/sanctionAgreement.js";
import { createApplicationSanction, deleteApplicationSanction, deleteLasSanction, updateApplicationLines } from "./loan-sanction.mjs";
import { BELONGS_TO, buildFeeRow, checkOneFee, createFeeRow, updateFeeRow } from "./fee-register.mjs";
import { feesOf } from "../../services/fees.mjs";
import { prepareCollateralMaster, readCollateralMaster } from "./security-class.mjs";
import { createReceiptRows, decideReceiptRow, resubmitReceiptRow } from "./receipt.mjs";
import { allocateReceipts } from "./allocation.mjs";
import { RECEIPT_STATUS } from "../../services/receipts.mjs";
import { checkSaleReceipt, linkSaleReceipt, settleSaleOfReceipt } from "./sale-settlement.mjs";

/* Purpose of Collection 04 Asset Sold: a sale of securities' proceeds, uploaded by the maker from the sale
   (Upload Receipt, human 2026-11-19; sale-settlement.mjs). */
const SALE_PROCEEDS = "04";
/* The SAP services a sale's settlement writes to (sale-settlement.mjs). */
const settlementServices = (configPath) => ({
  sale: sapService("lasSale", configPath),
  lasSanction: sapLasSanctionService(configPath),
  secDeal: sapService("trmSecDeal", configPath),
});
/* The receipt checker's approval of a sale's proceeds settles the sale with TPI's figures (human,
   2026-11-19: the Settle button is gone from the sale). undefined for any other receipt; a failure is
   reported and the approval stands (Update from TPI settles it later). */
async function settleSaleProceeds(s, u, id, configPath) {
  const r = s.receipts.find((x) => x.id === id);
  if (String(r?.purpose ?? "").trim() !== SALE_PROCEEDS) return undefined;
  return settleSaleOfReceipt(s, r, settlementServices(configPath), u.username);
}
/* receiptSubmit for a sale's proceeds: each row naming a sale (saleReqNo) is checked against it before
   SAP saves anything, and its number goes on the sale after. A link that fails leaves the receipt saved
   and says so: the maker cannot upload a second one for that sale, so it is named for SAP. */
async function submitReceipts(s, u, b, configPath) {
  const rows = Array.isArray(b?.receipts) ? b.receipts : [];
  const forSale = rows.map((x, i) => [i, String(x?.saleReqNo ?? "").trim()]).filter(([, no]) => no);
  // One receipt per sale: two rows of one submission naming the same sale are refused before SAP.
  const twice = forSale.find(([, no], k) => forSale.findIndex(([, x]) => x === no) !== k);
  if (twice) throw new DomainError(`Receipt ${twice[0] + 1}: sale request ${twice[1]} already has a receipt in this submission.`, 409);
  const saleService = forSale.length ? sapService("lasSale", configPath) : null;
  for (const [i, no] of forSale) {
    try {
      await checkSaleReceipt(s, saleService, String(rows[i].companyCode ?? "").trim(), no);
    } catch (e) {
      throw new DomainError(`Receipt ${i + 1}: ${e.message}`, e.status || 409);
    }
  }
  const receipts = await createReceiptRows(s, u, b, sapService("lasReceipt", configPath));
  const unlinked = [];
  for (const [i, no] of forSale)
    await linkSaleReceipt(saleService, receipts[i].companyCode, no, receipts[i].srNo, u.username).catch((e) =>
      unlinked.push(`receipt ${receipts[i].srNo} was saved, but SAP did not record it on sale request ${no} (${e.message}): put ${receipts[i].srNo} in the sale's ReceiptSrNo in SAP`),
    );
  return { receipts, ...(unlinked.length && { saleLinkWarning: unlinked.join("; ") }) };
}
/*
 * A sale's proceeds receipt, once approved, is allocated straight away (human, 2026-11-18: "do it automatically"),
 * as the checker's Allocate would (allocation.mjs: purpose 04 reaches every due of the sanction, open or not yet
 * due), as of today. The approval stands whatever happens here: a refusal is reported, and the receipt stays
 * Approved on the allocation screen to be allocated by hand. undefined for any other receipt.
 */
async function allocateSaleProceeds(s, u, id, configPath) {
  const r = s.receipts.find((x) => x.id === id);
  if (String(r?.purpose ?? "").trim() !== SALE_PROCEEDS) return undefined;
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  // The workspace still holds the receipt as pending: as approved, its whole amount to allocate.
  const draft = structuredClone(s);
  Object.assign(draft.receipts.find((x) => x.id === id), { status: RECEIPT_STATUS.approved, remaining: r.amount, unallocated: r.amount });
  try {
    const { results } = await allocateReceipts(draft, u, { receiptIds: [id], allocationDate: String(r.date) > today ? String(r.date) : today }, {
      allocation: sapService("lasAllocation", configPath),
      receipt: sapService("lasReceipt", configPath),
      flows: optionalSapService("trmFlowPost", configPath),
    });
    return results[0];
  } catch (e) {
    return { status: "E", srNo: r.srNo, message: e.message };
  }
}
import { checkApprovable, checkDecision } from "../../services/closure.mjs";
import { decideClosure, initiateClosure, readFacilityCheck, resubmitClosure } from "./loan-closure.mjs";
import { approvePrepayment, pushBackPrepayment, rejectPrepayment, resubmitPrepayment, submitPrepayment } from "./prepayment.mjs";

/*
 * Company-code and grouping data for DS4/100, read from that system on 2026-09-22 by a
 * read-only probe. These are OBSERVED values, not an approved FI design — see
 * docs/SAP-INTEGRATION.md. Changing any of them changes which number range, account
 * group and reconciliation account a real customer is created under.
 */
/* Customer onboarding's company code is 9990 (human, 2026-10-27), the one LAS lends in.
   106040 is the reconciliation account 9990's customers carry, LAS's own 700000461 among
   them (A_CustomerCompany read on 2026-10-27). */
const COMPANY = { CompanyCode: "9990", ReconciliationAccount: "106040" };
/* The customer as an FI Supplier in 9990 (human, 2026-11-13, as set on 700000762): reconciliation
   account 205000 (Sundry Creditors – Supplier) and minority indicator MS (Minor and Small). */
const SUPPLIER_COMPANY = { CompanyCode: "9990", ReconciliationAccount: "205000", MinorityGroup: "MS" };
/* Every new customer is created with the roles LAS's working customer 700000461 has
   (bp-roles.mjs CUSTOMER_ROLES: FLCU00, TR0150, TR0151, CMMF03; human, 2026-10-27), and FI
   Supplier FLVN00 (human, 2026-11-13). */
const ORGANISATION_GROUPING = "7000";
/*
 * UNCONFIRMED. Of 22 natural-person business partners on DS4, none carries a customer
 * role, so there is no observed grouping for an individual customer. 3000 is what person
 * BPs use generally and what the DSA application uses for individual *vendors*, but that
 * is an inference about a different role. An SAP business partner can be blocked or
 * archived and never deleted, so creating an individual under a guessed grouping is not
 * reversible. Live creation of individuals is refused until the SAP team confirms this,
 * at which point delete the refusal in createCustomer.
 */
export const PERSON_GROUPING = "3000";
export const PERSON_GROUPING_CONFIRMED = false;

let regions;
export function loadRegions(configPath) {
  if (configPath) return parseRegions(readFileSync(configPath, "utf8"), configPath);
  if (!regions)
    regions = parseRegions(
      readFileSync(new URL("../../../config/sap-regions.json", import.meta.url), "utf8"),
      "config/sap-regions.json",
    );
  return regions;
}
function parseRegions(raw, label) {
  const parsed = JSON.parse(raw).regions;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || !Object.keys(parsed).length)
    throw new Error(`${label} must define a non-empty "regions" object of state -> SAP region key.`);
  for (const [state, key] of Object.entries(parsed))
    if (typeof key !== "string" || !key.trim())
      throw new Error(`${label}: state "${state}" has no SAP region key.`);
  // State is free text on the LAS form, so match on a trimmed, case-folded key. An
  // unlisted state still fails loudly — the omissions in that file are deliberate.
  return new Map(Object.entries(parsed).map(([s, k]) => [s.trim().toLowerCase(), k]));
}

export function regionFor(state) {
  const key = String(state ?? "").trim();
  const region = loadRegions().get(key.toLowerCase());
  if (!region)
    throw new DomainError(
      `State "${key}" is not mapped to an SAP region. Add it to config/sap-regions.json from T005S.`,
    );
  return region;
}

/* The LAS customer id exactly as it is written to — and filtered on — in
   BusinessPartnerIDByExtSystem, which SAP caps at 20 characters. Both sides must use
   this same value: writing a truncated id while filtering on the full one would make
   the dedupe query never match, so every retry would create a duplicate customer. */
export const externalId = (id) => String(id ?? "").slice(0, 20);

const str = (v) => String(v ?? "").trim();

/** Splits a name across the four 40-character organisation name fields SAP provides. */
function organisationNames(name) {
  const out = {};
  for (let i = 0; i < 4; i++) {
    const part = name.slice(i * 40, (i + 1) * 40);
    if (part) out[`OrganizationBPName${i + 1}`] = part;
  }
  return out;
}

export function buildCustomerPayload(customer) {
  const isPerson = customer.type === "Individual";
  const name = str(customer.name);
  const [first, ...rest] = name.split(/\s+/);
  const tax = [{ BPTaxType: "IN2", BPTaxNumber: str(customer.pan) }];
  if (str(customer.gst)) tax.push({ BPTaxType: "IN3", BPTaxNumber: str(customer.gst) });
  return {
    BusinessPartnerCategory: isPerson ? "1" : "2",
    BusinessPartnerGrouping: isPerson ? PERSON_GROUPING : ORGANISATION_GROUPING,
    ...(isPerson
      ? { FirstName: first.slice(0, 40), LastName: (rest.join(" ") || first).slice(0, 40) }
      : organisationNames(name)),
    SearchTerm1: externalId(customer.id),
    BusinessPartnerIDByExtSystem: externalId(customer.id),
    CorrespondenceLanguage: "EN",
    to_BusinessPartnerRole: { results: CUSTOMER_ROLES.map((BusinessPartnerRole) => ({ BusinessPartnerRole })) },
    to_BusinessPartnerAddress: {
      results: [
        {
          Country: "IN",
          Region: regionFor(customer.state),
          CityName: str(customer.city).slice(0, 40),
          PostalCode: str(customer.pincode).slice(0, 10),
          StreetName: str(customer.address).slice(0, 60),
          Language: "EN",
          to_EmailAddress: {
            results: [
              { EmailAddress: str(customer.email).slice(0, 241), IsDefaultEmailAddress: true },
            ],
          },
          to_MobilePhoneNumber: {
            results: [
              {
                DestinationLocationCountry: "IN",
                PhoneNumber: str(customer.phone).slice(0, 30),
                IsDefaultPhoneNumber: true,
              },
            ],
          },
        },
      ],
    },
    to_BusinessPartnerTax: { results: tax },
    to_Customer: { to_CustomerCompany: { results: [{ ...COMPANY }] } },
    to_Supplier: { to_SupplierCompany: { results: [{ ...SUPPLIER_COMPANY }] } },
    ...extrasPayload(customer),
  };
}

/* What a Request customer account adds to a LAS customer (customerFromRequest): the year the
   organisation was founded, its bank account (the same bank row the vendor app files, against a
   bank key that exists: see bank-key.mjs) and its identification numbers. A customer without
   them (every one LAS had before) adds nothing. */
function extrasPayload(customer) {
  const out = {};
  if (customer.type !== "Individual" && /^\d{4}$/.test(str(customer.foundationYear)))
    out.OrganizationFoundationDate = `/Date(${Date.UTC(Number(customer.foundationYear), 0, 1)})/`;
  const bank = customer.bank;
  if (bank?.ifsc && bank?.account)
    out.to_BusinessPartnerBank = {
      results: [
        {
          BankIdentification: "0001",
          BankCountryKey: "IN",
          BankNumber: str(bank.ifsc).toUpperCase(),
          BankAccount: str(bank.account),
          BankAccountHolderName: str(bank.holder).slice(0, 60),
        },
      ],
    };
  const ids = (customer.identifications || []).filter((i) => i.type && str(i.number));
  if (ids.length)
    out.to_BuPaIdentification = {
      results: ids.map((i) => ({ BPIdentificationType: i.type, BPIdentificationNumber: str(i.number).slice(0, 60) })),
    };
  return out;
}

let identificationTypes;
function loadIdentificationTypes() {
  return (identificationTypes ??= JSON.parse(
    readFileSync(new URL("../../../config/sap-customer-fields.json", import.meta.url), "utf8"),
  ).identificationTypes || {});
}

/*
 * A Request customer account request as the customer SAP creation reads it (the shape
 * buildCustomerPayload takes): name, type, PAN, GSTIN, address, email, phone,
 * founding year, bank account and identification numbers. The payload is India-only (country IN, an Indian region
 * key from the state, an Indian mobile number), so a request for another country or phone code
 * is refused by name rather than filed in SAP wrongly, where it could never be deleted.
 */
export function customerFromRequest(request) {
  const v = request.values;
  const types = loadIdentificationTypes();
  if (str(v.registeredCountry || "India") !== "India")
    throw new DomainError(
      `LAS creates SAP customers with an Indian address only; this request's country is ${str(v.registeredCountry)}.`,
      501,
    );
  if (str(v.vendorPhoneCode || "+91") !== "+91")
    throw new DomainError(
      `LAS creates SAP customers with an Indian mobile number only; this request's phone code is ${str(v.vendorPhoneCode)}.`,
      501,
    );
  return {
    id: request.id,
    name: v.vendorLegalName,
    type: v.vendorType,
    pan: v.pan,
    gst: v.gstin,
    email: v.vendorEmail,
    phone: v.vendorPhone,
    address: v.registeredAddress1,
    city: v.registeredCity,
    state: v.registeredState,
    pincode: v.registeredPostalCode,
    foundationYear: v.yearEstablished,
    bank: { ifsc: v.ifsc, account: v.accountNumber, holder: v.accountHolderName, name: v.bankName, branch: v.branchName },
    identifications: [
      { type: types.cin, number: cinApplies(v.msmeStatus) ? v.cin : "" },
      { type: types.registrationNumber, number: v.registrationNumber },
      { type: types.aadhaar, number: str(v.aadhaar).replace(/\s/g, "") },
      { type: types.udyamNumber, number: udyamApplies(v.msmeStatus) ? v.udyamNumber : "" },
    ],
  };
}

export function sapErrorMessage(
  body,
  fallback = "SAP rejected the customer creation without a readable message. Check the SAP Gateway error log (/IWFND/ERROR_LOG).",
) {
  const error = body?.error;
  const details = error?.innererror?.errordetails;
  if (Array.isArray(details) && details.length && details[0]?.message)
    return String(details[0].message);
  const value = error?.message?.value ?? error?.message;
  if (typeof value === "string" && value.trim()) return value.trim();
  return fallback;
}

/* LAS always works against SAP: there is no simulation mode (human, 2026-10-13). A
   service SAP_SERVICES_CONFIG does not define, or cannot authenticate, refuses with why. */
let registry, registryVersion;
/* The registry, rebuilt when the URL master is read again (Reload addresses: integrations/url-config.mjs). */
const currentRegistry = () => {
  if (!registry || registryVersion !== urlConfigVersion()) {
    registry = loadServices();
    registryVersion = urlConfigVersion();
  }
  return registry;
};
export function sapCustomerService(configPath) {
  const services = configPath ? loadServices(configPath) : currentRegistry();
  const service = services.get("bp");
  if (!service)
    throw new DomainError('SAP service "bp" is not defined in config/sap-services.json', 503);
  if (service.unavailable)
    throw new DomainError(`SAP is not configured. ${service.unavailable}`, 503);
  return service;
}

/* The TRM facility service a checker's sanction approval creates the facility in. */
export function sapFacilityService(configPath) {
  return sapService("trmFac", configPath);
}

/* The loan application's own SAP row (ZFS_SD_LASSANCTION, loan-sanction.mjs). */
export function sapLasSanctionService(configPath) {
  return sapService("lasSanction", configPath);
}

/* A registry service by key, configured or refused with the reason. */
export function sapService(key, configPath) {
  const services = configPath ? loadServices(configPath) : currentRegistry();
  const service = services.get(key);
  if (!service)
    throw new DomainError(`SAP service "${key}" is not defined in config/sap-services.json`, 503);
  if (service.unavailable)
    throw new DomainError(`SAP is not configured. ${service.unavailable}`, 503);
  return service;
}
/* A service a read can do without: undefined when config/sap-services.json does not define it. */
export function optionalSapService(key, configPath) {
  const services = configPath ? loadServices(configPath) : currentRegistry();
  return services.has(key) ? sapService(key, configPath) : undefined;
}
export const COLLATERAL_MASTER_ACTIONS = [
  "collateralMasterCreate",
  "collateralMasterUpdate",
  "collateralMasterDelete",
];

/*
 * Looks up the business partner already carrying this LAS customer id. Returns the
 * BusinessPartner number, or null when SAP answered with no matching row.
 *
 * A failed query (any non-200, including a 502 transport failure) THROWS rather than
 * returning null: "the query failed" must never be treated as "the customer does not
 * exist", or a failed dedupe check would fall through to a duplicate-creating POST.
 */
export async function findByExternalId(customerId, service) {
  const id = externalId(customerId);
  const literal = id.replace(/'/g, "''");
  const query = `$filter=BusinessPartnerIDByExtSystem eq '${encodeURIComponent(literal)}'&$select=BusinessPartner&$format=json`;
  const res = await sapRequest(service, "GET", "A_BusinessPartner", query);
  if (res.status !== 200)
    throw new DomainError(
      `Could not check whether this customer already exists in SAP: ${sapErrorMessage(res.body)}`,
      503,
    );
  const results = res.body?.d?.results ?? [];
  // The idempotency design rests on "one LAS id => at most one business partner". If a
  // hand-created BP or a partially completed earlier run has broken that, picking one
  // arbitrarily would report success against a customer nobody chose. Stop and name both.
  if (results.length > 1)
    throw new DomainError(
      `SAP holds ${results.length} business partners for LAS customer ${id} (${results
        .map((r) => r.BusinessPartner)
        .join(", ")}). Resolve the duplicate in SAP before retrying — LAS will not choose between them.`,
      409,
    );
  return results[0]?.BusinessPartner ?? null;
}

/**
 * Creates the SAP customer for a LAS customer, exactly once.
 *
 * Idempotency: the LAS customer id travels in BusinessPartnerIDByExtSystem, so an
 * uncertain outcome is resolved by asking SAP what it committed rather than by
 * reposting. This is why a timeout is safe — a blind retry could create a duplicate.
 */
export async function createCustomer(customer, service, beforeCreate) {
  if (customer.type === "Individual" && !PERSON_GROUPING_CONFIRMED)
    throw new DomainError(
      "The SAP business partner grouping for an individual customer is not confirmed, so LAS will not create one. Confirm the grouping with the SAP team (see docs/SAP-INTEGRATION.md), then enable it in server/integrations/sap/customer.mjs. Organisations are unaffected.",
      501,
    );

  const existing = await findByExternalId(customer.id, service);
  if (existing) return { sapCustomer: String(existing), adopted: true };

  // The bank key the bank row refers to, only once the partner is known not to exist yet.
  if (beforeCreate) await beforeCreate();
  const res = await sapRequest(
    service,
    "POST",
    "A_BusinessPartner",
    "",
    buildCustomerPayload(customer),
  );

  if (res.status === 201) {
    const number = res.body?.d?.BusinessPartner;
    if (!number)
      throw new DomainError(
        "SAP returned 201 without a business partner number in the response body",
        500,
      );
    return { sapCustomer: String(number), adopted: false };
  }

  // The request never completed. SAP may or may not have committed; ask rather than
  // repost. A failed reconciliation must not be read as "nothing was committed" either.
  if (res.status === 502) {
    let committed = null;
    try {
      committed = await findByExternalId(customer.id, service);
    } catch {
      committed = null;
    }
    if (committed) return { sapCustomer: String(committed), adopted: true };
    throw new DomainError(
      `SAP could not be reached: ${sapErrorMessage(res.body)} A customer may already have been created in SAP — verify before retrying.`,
      503,
    );
  }
  throw new DomainError(sapErrorMessage(res.body));
}

/*
 * Guards a customer for the duration of an in-flight SAP creation. Deliberately a
 * per-process, in-memory Set rather than a persisted flag: LAS runs as a single Node
 * process, and unlike a persisted marker this clears itself on restart, so a crash
 * mid-call can never wedge a customer permanently. A persisted claim would need its own
 * expiry logic and would trade this problem for a worse one. If LAS is ever run
 * multi-process, this must become a database-level claim.
 */
const inFlight = new Set();

/*
 * Creates (or finds) the SAP customer business partner for a Request customer account request:
 * the verified customer mapping, the bank key, and createCustomer's own look-up by request id,
 * so a retry or a timeout never makes a second partner. One request at a time per id.
 */
export async function createCustomerForRequest(request, configPath) {
  const service = sapCustomerService(configPath);
  if (!service) return undefined;
  const customer = customerFromRequest(request);
  if (inFlight.has(request.id))
    throw new DomainError("SAP customer creation is already in progress for this request.", 409);
  inFlight.add(request.id);
  try {
    const bankMaster = customer.bank?.ifsc ? sapService("bankMaster", configPath) : undefined;
    const siAuth = sapService("bpSiAuth", configPath);
    const created = await createCustomer(
      customer,
      service,
      bankMaster && (() => ensureBankKey(bankMaster, str(customer.bank.ifsc).toUpperCase(), customer.bank.name, customer.bank.branch)),
    );
    /* Securities and Money Market in the customer's company code (si-authorizations.mjs), for an
       adopted partner too, so an approval that failed here is completed by approving again. */
    await ensureSiAuthorizations(siAuth, created.sapCustomer, COMPANY.CompanyCode);
    return created;
  } catch (error) {
    console.error(`SAP_CUSTOMER_FAILED ${request.id}: ${error.message}`);
    throw error;
  } finally {
    inFlight.delete(request.id);
  }
}

/**
 * Runs the slow, outward-facing part of a command BEFORE the SQLite transaction opens.
 * `command()` is synchronous and runs inside BEGIN IMMEDIATE; holding that open across a
 * 30-second SAP round trip would block every other writer.
 *
 * Returns undefined for every action that does not talk to SAP, so the caller's fast path
 * is unchanged.
 */
/* Removes a row SAP made (GET for its ETag, then DELETE); one already gone counts as removed. */
async function deleteSapRow(service, path) {
  const read = await sapRequest(service, "GET", path);
  if (read.status === 404) return;
  if (read.status !== 200) throw new DomainError(`SAP did not return the row: HTTP ${read.status}.`);
  const res = await sapRequest(service, "DELETE", path, "", undefined, { "if-match": read.body?.["@odata.etag"] || "*" });
  if (res.status !== 204 && res.status !== 200) throw new DomainError(`SAP did not delete the row: HTTP ${res.status}.`);
}

/*
 * The maker's Fee/Charge, saved in ZFS_LAS_WEB_T005 under the request SAP has just
 * numbered (fee-register.mjs). If SAP refuses it, `undo` removes the request's own row
 * again, so the request and its fee are saved together or not at all.
 */
async function saveFee(fees, row, undo, configPath) {
  if (!fees.length) return undefined;
  try {
    return await createFeeRow(sapService("lasFee", configPath), row);
  } catch (e) {
    const undone = await undo().then(
      () => "so the request was not saved either. Nothing was saved.",
      (x) => `and removing the request SAP had already saved (${row.SrNo}) failed too: ${x.message} Remove it in SAP before saving again.`,
    );
    throw Object.assign(new DomainError(`${e.message} The Fee/Charge was not saved, ${undone}`, e.status || 502), { audit: "SAP_FEE_REGISTER_FAILED" });
  }
}

/* The SAP services the facility's creation calls (facility.mjs approveApplication): the checker's
   Approve in the old flow, LAS's job after the pledge in the agreement flow (sanction-pipeline.mjs). */
export function approvalServices(configPath) {
  return {
    // The borrower's Treasury role (TR0151), given before its deals when it lacks it.
    bp: sapService("bp", configPath),
    securityDeal: sapService("trmSecDeal", configPath),
    facility: sapFacilityService(configPath),
    lasSanction: sapLasSanctionService(configPath),
    // Only looked up when there is a fee to post: an approval without fees needs none.
    get dealItem() {
      return sapService("trmDealItem", configPath);
    },
    get feeRegister() {
      return sapService("lasFee", configPath);
    },
  };
}
/* The SAP services of the agreement flow (sanction-agreement.mjs). */
export function agreementServices(configPath) {
  return {
    lasSanction: sapLasSanctionService(configPath),
    documents: sapService("lasSanctionDoc", configPath),
    dms: sapService("lasDms", configPath),
    // SAP's names of the document types (DMS category C65).
    docTypes: sapService("lasDocTypes", configPath),
    bp: sapService("bp", configPath),
    // The customer's onboarding documents, for the Dossier (customer-documents.mjs documentsOfPartner).
    customerDocs: {
      requests: sapService("lasWeb", configPath),
      documents: sapService("lasCustomerDoc", configPath),
      docTypes: sapService("lasDocTypes", configPath),
    },
  };
}

/* `beforeSave` (optional): proposalCreate's last check before SAP is written, given the save's
   `pre`; a refusal refuses the save, and what it resolves with is returned as pre.pledgingDraft
   (Save and Initiate Pledging, controllers/pledging.controller.mjs pledgingPreflight). */
export async function prepareCommand(s, u, action, b, configPath, { beforeSave } = {}) {
  /* The customer's Demat details must be on its record before a sanction is created, and its Bank account details
     before a drawdown is requested (human, 2026-11-20): for the maker's form and the portal's alike, as both come
     through here. Nothing is written to SAP when one is missing (customer-readiness.mjs). */
  if (action === "proposalCreate" && b.partner) await assertReady(b.partner, "demat", { service: optionalSapService("lasWeb", configPath) });
  if (action === "drawdownRequest") {
    const partner = s.proposals.find((x) => x.id === b.proposalId)?.partner;
    if (partner) await assertReady(partner, "bank", { service: optionalSapService("lasWeb", configPath) });
  }
  /* The loan application reads SAP's customer and company code lists (lookups.mjs)
     and, for its collateral lines, the collateral master exactly as Collateral Master
     Maintenance lists it. */
  if (action === "proposalCreate") {
    const bpService = configPath ? lasSancService(configPath) : undefined;
    const lines = Array.isArray(b.collateralLines) && b.collateralLines.length;
    /* Both lists as the workspace read them from SAP at the start of this same request
       (sap-workspace.mjs sapRows): the business partners, and the collateral master from the
       same readCollateralMaster call. Read again here only when the workspace has none (or
       could not read the collateral master): SAP's reads in front of a save add up, and the
       whole businessPartnerSet was read three times per save (2026-10-29). */
    const known = s.sapRows;
    const [found, collateralMaster] = await Promise.all([
      prepareApplication(b, bpService, known?.partners),
      lines ? (known?.securities ?? readCollateralMaster(s, sapService("trmSecClass", configPath), bpService, known?.partners)) : undefined,
    ]);
    const pre = lines ? { ...found, collateralMaster } : found;
    /* Live mode saves the application's row in SAP first (LasSanction); SAP's serial
       number is stored on the application. A refusal refuses the save. */
    const service = sapLasSanctionService(configPath);
    if (!service) return pre;
    checkOneFee(b.fees);
    const pledgingDraft = beforeSave ? await beforeSave(pre) : undefined;
    const lasSanction = await createApplicationSanction(s, u, b, pre, service);
    // Its Fee/Charge, kept in T005 under the Request Id until the checker's Approve.
    const fee = await saveFee(
      feesOf(b.fees),
      buildFeeRow({ srNo: lasSanction.srNo, belongsTo: BELONGS_TO.sanction, fee: feesOf(b.fees)[0] || {}, user: u }),
      () => deleteLasSanction({ companyCode: lasSanction.companyCode, sapSrNo: lasSanction.srNo }, service),
      configPath,
    );
    return { ...pre, lasSanction, ...(fee && { feeRegistered: fee }), ...(pledgingDraft && { pledgingDraft }) };
  }
  /* The maker's edit of a pending application, or the correction of a returned one, from the
     whole sanction form (human, 2026-10-29). Every LAS rule runs first on a throwaway copy;
     then SAP's own rows of THIS application are brought to it: its collateral lines (T003)
     and its fee (T005). The header (T001) follows after the commit (command.controller.mjs
     syncApplicationSanction). Nothing new is numbered: the Request Id stays. */
  if ((action === "proposalEdit" || action === "proposalResubmit") && (b.collateralLines !== undefined || b.fees !== undefined)) {
    const lines = Array.isArray(b.collateralLines) && b.collateralLines.length;
    // The collateral master as the workspace read it in this same request, as on create.
    const collateralMaster = lines
      ? (s.sapRows?.securities ??
        (await readCollateralMaster(s, sapService("trmSecClass", configPath), configPath ? lasSancService(configPath) : undefined, s.sapRows?.partners)))
      : undefined;
    const pre = lines ? { collateralMaster } : {};
    checkOneFee(b.fees);
    const draft = structuredClone(s);
    command(draft, u, action, b, pre);
    const before = s.proposals.find((x) => x.id === b.id);
    const after = draft.proposals.find((x) => x.id === b.id);
    const service = sapLasSanctionService(configPath);
    if (!service || !before?.sapSrNo) return pre;
    const saved = b.collateralLines !== undefined ? await updateApplicationLines(before, after, service) : [];
    if (b.fees !== undefined) {
      const fee = await updateFeeRow(sapService("lasFee", configPath), {
        srNo: before.sapSrNo,
        belongsTo: BELONGS_TO.sanction,
        before: before.fees?.[0],
        after: after.fees?.[0],
        user: u,
      }).catch((e) => {
        throw new DomainError(`${e.message}${saved.length ? ` Already saved: ${saved.join("; ")}.` : ""} Save the edit again to finish it.`, e.status || 502);
      });
      if (fee) saved.push(fee);
    }
    return { ...pre, sanctionEdit: saved };
  }
  /* A drawdown request: its LasDrawdown row first (drawdown.mjs); SAP's SrNo is kept on
     the request. A refusal refuses the request. */
  if (action === "drawdownRequest") {
    checkOneFee(b.fees);
    const service = sapService("lasDrawdown", configPath);
    // A User Defined schedule goes to ZFS_LAS_WEB_T018 with the row (drawdown.mjs).
    const scheduleService = optionalSapService("lasRepaySch", configPath);
    const lasDrawdown = await createDrawdownRow(s, u, b, service, scheduleService);
    // Its Fee/Charge, kept in T005 under the Drawdown Request ID until the checker's Approve.
    const p = s.proposals.find((x) => x.id === b.proposalId);
    const fee = await saveFee(
      feesOf(b.fees),
      buildFeeRow({ srNo: lasDrawdown.srNo, belongsTo: BELONGS_TO.drawdown, sanctionNo: p?.sanctionNo, fee: feesOf(b.fees)[0] || {}, user: u }),
      async () => {
        if (lasDrawdown.scheduleRows) await deleteSchedule(scheduleService, lasDrawdown.companyCode, lasDrawdown.srNo);
        await deleteSapRow(service, drawdownRowPath(lasDrawdown.companyCode, lasDrawdown.srNo));
      },
      configPath,
    );
    return { lasDrawdown, ...(fee && { feeRegistered: fee }) };
  }
  /* The checker's decision on a drawdown. Approve: the drawdown's TRM deal
     (Interest Rate Instrument), its interest frequency and fees, and its settlement first
     (irate.mjs), then its LasDrawdown row (status 02 and the deal number). Reject: the
     row's status 03 only. Other requests are LAS's own. */
  if (action === "requestDecide") {
    const r = s.requests.find((x) => x.id === b.id);
    if (r?.type !== "Drawdown") return undefined;
    let instrument;
    if (b.decision === "Approve")
      instrument = await createDrawdownInstrument(s, u, b, {
        instrument: sapService("trmIrate", configPath),
        dealItem: sapService("trmDealItem", configPath),
        // The facility the deal draws, checked settled first (irate.mjs checkFacilitySettled).
        facility: sapService("trmFac", configPath),
        // TBB1, to disburse the settled deal (disbursement.mjs).
        flowPost: sapService("trmFlowPost", configPath),
        // Only looked up when there is a fee to post.
        get feeRegister() {
          return sapService("lasFee", configPath);
        },
        // The invoice register and the fee flow types' names: the disbursement's fees are
        // invoiced automatically (disbursement.mjs). Without a register, posted as before.
        get register() {
          return optionalSapService("lasInvoice", configPath);
        },
        get master() {
          return optionalSapService("trmMaster", configPath);
        },
      });
    try {
      const lasDrawdownStatus = await decideDrawdownRow(s, u, b, sapService("lasDrawdown", configPath), instrument?.number);
      return { ...(instrument && { instrument }), ...(lasDrawdownStatus && { lasDrawdownStatus }) };
    } catch (e) {
      // The deal is made and complete (settled, or SAP refused that): the next Approve reuses it.
      if (instrument)
        e.sapProgress = {
          number: instrument.number,
          companyCode: instrument.companyCode,
          frequencySet: true,
          feesPosted: instrument.feesPosted,
          settled: instrument.settled,
          activityCategory: instrument.activityCategory,
        };
      throw e;
    }
  }
  /* The maker's correction of a drawdown the checker returned (Status 04): the SAME LasDrawdown
     row gets the corrected terms and Status 01 again, with its ETag, so it is back in the
     checker's Pending queue (drawdown.mjs resubmitDrawdownRow). This sat inside the decision
     block above, after its return, so it never ran: the maker's Resubmit answered OK while SAP
     kept 04, and the drawdown stayed in the maker's Reversed tab (fixed 2026-11-04). */
  if (action === "drawdownResubmit") {
    const r = s.requests.find((x) => x.id === b.id);
    const drawdownResubmission = await resubmitDrawdownRow(s, u, b, sapService("lasDrawdown", configPath), optionalSapService("lasRepaySch", configPath));
    if (b.fees === undefined) return { drawdownResubmission };
    return { drawdownResubmission, ...(await saveDrawdownFee(s, u, b, r, drawdownResubmission.srNo, configPath)) };
  }
  /* The maker's edit of a drawdown still waiting for the checker (2026-11-17): the SAME row gets the
     corrected terms and stays Status 01 (drawdown.mjs editDrawdownRow); no new row is POSTed. */
  if (action === "drawdownEdit") {
    const r = s.requests.find((x) => x.id === b.id);
    checkOneFee(b.fees);
    const drawdownEdition = await editDrawdownRow(s, u, b, sapService("lasDrawdown", configPath), optionalSapService("lasRepaySch", configPath));
    if (b.fees === undefined) return { drawdownEdition };
    return { drawdownEdition, ...(await saveDrawdownFee(s, u, b, r, drawdownEdition.srNo, configPath)) };
  }
  /* Receipts are SAP's rows of ZFS_LAS_WEB_T007 (receipt.mjs): a submission POSTs them,
     all or nothing, and SAP numbers each; the checker's decision PATCHes the row's status.
     Approve first posts the receipt's FI accounting document (accounting-document.mjs). */
  if (action === "receiptSubmit") return submitReceipts(s, u, b, configPath);
  if (action === "receiptApprove" || action === "receiptReject" || action === "receiptReturn") {
    const receiptDecision = await decideReceiptRow(
      s,
      u,
      action,
      b,
      sapService("lasReceipt", configPath),
      action === "receiptApprove" ? sapService("fiAccDoc", configPath) : undefined,
    );
    // A sale's proceeds: the sale settled (its collateral off T003), then the receipt allocated.
    const saleSettlement = action === "receiptApprove" ? await settleSaleProceeds(s, u, b.id, configPath) : undefined;
    // No automatic allocation (2026-11-21): an approved sale's proceeds are allocated on the allocation screen, as any receipt.
    return { receiptDecision, ...(saleSettlement && { saleSettlement }) };
  }
  if (action === "receiptResubmit")
    return { receiptResubmission: await resubmitReceiptRow(s, u, b, sapService("lasReceipt", configPath)) };
  /* The checker's allocation: SAP's action `allocate` on each chosen receipt (allocation.mjs). */
  if (action === "allocationPost")
    return {
      allocationRun: await allocateReceipts(s, u, b, {
        allocation: sapService("lasAllocation", configPath),
        receipt: sapService("lasReceipt", configPath),
        // SAP's TRM flows: each due paid must be invoiced (allocation.mjs withInvoiced).
        flows: optionalSapService("trmFlowPost", configPath),
      }),
    };
  /* Prepayment, maker and checker (prepayment.mjs): the maker's request is saved in T014 as
     pending; the checker's Approve reduces the receipts' ZbAmt, posts the 1108 MainFlows and
     sets it approved; Reject sets it rejected; Push Back returns it to the maker, whose
     Resubmit sets it pending again. */
  if (["prepaymentSubmit", "prepaymentApprove", "prepaymentReject", "prepaymentPushBack", "prepaymentResubmit"].includes(action)) {
    const services = {
      allocation: sapService("lasAllocation", configPath),
      master: sapService("trmMaster", configPath),
      request: sapService("lasPrepay", configPath),
      // SAP's TRM flows: which open dues are invoiced (prepayment.mjs overdue).
      flows: optionalSapService("trmFlowPost", configPath),
      ...(action === "prepaymentApprove" && {
        dealItem: sapService("trmDealItem", configPath),
        receipt: sapService("lasReceipt", configPath),
      }),
    };
    const run = {
      prepaymentSubmit: submitPrepayment,
      prepaymentApprove: approvePrepayment,
      prepaymentReject: rejectPrepayment,
      prepaymentPushBack: pushBackPrepayment,
      prepaymentResubmit: resubmitPrepayment,
    }[action];
    return { prepayment: await run(s, u, b, services), prepaymentAction: action };
  }
  /* Loan Closure (services/closure.mjs): the maker's Initiate checks the facility's dues in SAP again
     and saves the closure row as pending; the checker's decision sets it. Without SAP's closure service
     (lasClosure, config/sap-services.json) neither is available: said, never faked. */
  if (action === "closureResubmit") {
    const service = optionalSapService("lasClosure", configPath);
    if (!service) throw new DomainError("Loan closure is not available yet: SAP's closure service (lasClosure) is not set up in config/sap-services.json.", 503);
    const closure = s.closures.find((c) => c.id === b.id);
    const owner = closure && s.proposals.find((x) => x.id === closure.proposalId);
    const check = owner ? await readFacilityCheck(s, owner, { allocation: sapService("lasAllocation", configPath), master: sapService("trmMaster", configPath) }) : undefined;
    return { closureResubmitted: await resubmitClosure(s, u, b, { service, check }) };
  }
  if (action === "closureInitiate" || action === "closureDecide") {
    const service = optionalSapService("lasClosure", configPath);
    if (!service)
      throw new DomainError("Loan closure is not available yet: SAP's closure service (lasClosure) is not set up in config/sap-services.json.", 503);
    if (action === "closureDecide") {
      /* An Approve starts the unpledge, which is hard to undo: SAP is asked again whether the facility is
         still clear (a charge or receipt may have landed since the maker's Initiate). */
      const closure = s.closures.find((c) => c.id === b.id);
      const owner = closure && s.proposals.find((x) => x.id === closure.proposalId);
      checkDecision(closure, b.decision, u.username, b.reference);
      if (b.decision === "Approve" && owner)
        checkApprovable(await readFacilityCheck(s, owner, { allocation: sapService("lasAllocation", configPath), master: sapService("trmMaster", configPath) }));
      return { closureDecision: await decideClosure(s, u, b, { service }) };
    }
    const p = s.proposals.find((x) => x.id === b.id);
    const facilityCheck = p ? await readFacilityCheck(s, p, { allocation: sapService("lasAllocation", configPath), master: sapService("trmMaster", configPath) }) : undefined;
    return { facilityCheck, closureInitiated: await initiateClosure(s, u, b, { service, check: facilityCheck }) };
  }
  /* Deleting an application deletes its SAP row first. */
  if (action === "proposalDelete") {
    const service = sapLasSanctionService(configPath);
    if (!service) return undefined;
    const lasSanction = await deleteApplicationSanction(s, u, b, service);
    return lasSanction ? { lasSanction } : undefined;
  }
  /* The checker's Approve: a security deal per collateral line, then the
     facility (its number is the Sanction No), then the LasSanction row (facility.mjs).
     Every other stage is local. */
  if (action === "proposalAdvance") {
    // The checker's Approve at sanction approval (stage 30) only; the maker's send to the checker is local.
    const stage = s.proposals.find((p) => p.id === b.id)?.stage;
    if (!(stage === 30 && b.approve === true)) return undefined;
    /* The agreement flow (human, 2026-11-17), once SAP's T001 has SancStage: the checker's Approve
       offers the customer the agreement; the facility follows the signature and the pledge
       (sanction-agreement.mjs, sanction-pipeline.mjs). */
    if (agreementFlowOn(sapLasSanctionService(configPath))) return await offerAgreement(s, u, b, agreementServices(configPath));
    const service = sapFacilityService(configPath);
    if (!service) return undefined;
    // SecurityDeal per collateral line → Facility (Sanction No) → LasSanction (facility.mjs).
    return await approveApplication(s, u, b, approvalServices(configPath));
  }
  /* The checker withdraws an offered agreement (back to the maker); the maker uploads a copy the
     customer signed on paper (human, 2026-11-18). */
  if (action === "agreementWithdraw") return await withdrawAgreement(s, u, b, agreementServices(configPath));
  if (action === "agreementSignedUpload") {
    const p = s.proposals.find((x) => x.id === b.id);
    if (!can(u, "agreementSignedUpload")) throw new DomainError("Only a maker uploads the customer's signed agreement.", 403);
    let bytes;
    try {
      bytes = base64ToBytes(b.content);
    } catch {
      throw new DomainError("The signed agreement could not be read: upload the PDF again.", 422);
    }
    return { agreementSigned: await recordSignature(p, { bytes, by: u.username }, agreementServices(configPath)) };
  }
  /* Collateral master maintenance is a write to SAP and nothing else. */
  if (COLLATERAL_MASTER_ACTIONS.includes(action)) {
    return prepareCollateralMaster(
      s,
      u,
      action,
      b,
      sapService("trmSecClass", configPath),
      configPath ? lasSancService(configPath) : undefined,
      sapService("trmMaster", configPath),
    );
  }
  /* The checker's Approve of a Request customer account request, in live mode: the customer
     business partner (createCustomer, the same operation the customer approval uses) is
     created in SAP first, and the request is approved only if that succeeds. Simulation makes
     no SAP call; the command then writes a local reference. */
  if (action === "customerRequestApprove") {
    const service = sapCustomerService(configPath);
    if (!service) return undefined;
    const request = (s.customerRequests || []).find((x) => x.id === b.id);
    if (!request) throw new DomainError("Record not found.", 404);
    /* Authorisation BEFORE the irreversible write, as for customerApprove: an SAP business
       partner can be blocked or archived, never deleted. command() repeats these checks. */
    if (!can(u, "customerRequestApprove"))
      throw new DomainError("Your role cannot perform this action.");
    if (u.username === request.createdBy)
      throw new DomainError("Maker and checker must be different users.");
    if (request.status !== "Pending") throw new DomainError("Only a pending request can be approved.");
    // Already has its business partner (a retry after a failed save): adopt it, never create another.
    if (request.sapCustomer) return { sapCustomer: request.sapCustomer, adopted: true };
    return await createCustomerForRequest(request, configPath);
  }
  if (action !== "customerApprove") return undefined;
  const service = sapCustomerService(configPath);
  if (!service) return undefined;

  const customer = s.customers.find((c) => c.id === b.id);
  if (!customer) throw new DomainError("Record not found.", 404);
  /* Authorisation BEFORE the irreversible write. command() runs these same two checks,
     but only after this function has already created the business partner — and an SAP
     business partner can be blocked or archived, never deleted. Without this, any signed-in
     user (an auditor, or the maker who created the customer) could force permanent SAP
     master data into existence and only then be told their role cannot do it. */
  checkCustomerApprovalAllowed(u, customer);
  // Re-check the gate before spending a SAP call. command() checks it again inside the
  // transaction, because another request may have moved the customer meanwhile; this
  // check here only avoids a pointless round trip for the common case.
  if (customer.status !== "In review")
    throw new DomainError("Customer must be in review.");
  /* A customer raised from a loan application is already an SAP business partner
     (proposalCreate links it by BP number). Creating another would duplicate it. */
  if (customer.sapCustomer) return { sapCustomer: customer.sapCustomer, adopted: true };

  // Claim before the network call: two overlapping approvals (a double-click on a slow
  // SAP call is the realistic trigger) would otherwise both pass the checks above and
  // both reach SAP, creating two business partners for one LAS customer.
  if (inFlight.has(b.id))
    throw new DomainError(
      "SAP customer creation is already in progress for this customer.",
      409,
    );
  inFlight.add(b.id);
  try {
    return await createCustomer(customer, service);
  } catch (error) {
    // This runs outside any transaction and has no writer available to it, so the audit
    // row for the failure is written by the caller (the command controller), which owns the
    // database. Log it here and let the rejection reach the HTTP layer unchanged.
    console.error(`SAP_CUSTOMER_FAILED ${b.id}: ${error.message}`);
    throw error;
  } finally {
    inFlight.delete(b.id);
  }
}

/* A drawdown's Fee/Charge in SAP (ZFS_LAS_WEB_T005, one per drawdown), brought to the fee its edit or correction saved:
   added, changed or removed (updateFeeRow). The terms are saved already when this runs; a refusal says so. */
async function saveDrawdownFee(s, u, b, r, srNo, configPath) {
  const p = s.proposals.find((x) => x.id === r?.proposalId);
  try {
    const feeRegistered = await updateFeeRow(sapService("lasFee", configPath), {
      srNo,
      belongsTo: BELONGS_TO.drawdown,
      sanctionNo: p?.sanctionNo,
      before: r?.fees?.[0],
      after: feesOf(b.fees)[0],
      user: u,
    });
    return feeRegistered ? { feeRegistered } : {};
  } catch (e) {
    throw new DomainError(`The drawdown's changes were saved, but its Fee/Charge was not: ${e.message} Save the edit again to finish it.`, e.status || 502);
  }
}
