/*
 * Collateral master maintenance against the OData V4 service ZFS_SD_TRMSECCLASS (service
 * "trmSecClass" in config/sap-services.json): the TRM security classes (FWZZ) that
 * collateral is recorded against. Contract from its $metadata, read on 2026-09-30:
 *
 *   Stock                  StockType, product category 010
 *   InvestmentCertificate  InvestmentCertificateType, category 020 (mutual fund units)
 *   Bond                   BondType, category 040
 *   Condition              interest conditions of a class (not used here)
 *
 * Each class entity has key SecurityClass (Edm.String 13, Computed: SAP numbers it) and
 * shares ProductCategory (Computed), ProductType (3, Immutable), ShortName (15),
 * LongName (60), Issuer (10, a business partner), IssueCurrency (3, Immutable),
 * NominalValue (Edm.Decimal: 15,6 on Stock / InvestmentCertificate, 23,4 on Bond) and
 * IssueStart (Edm.Date, "YYYY-MM-DD"). Insert requires ProductType, ShortName and
 * IssueCurrency. Update is declared (UpdateRestrictions); delete is not restricted, and
 * is a logical deletion (Status 2, see DELETED_STATUS).
 * $search is not supported (Searchable false); $filter with eq/contains is.
 *
 * ISIN and LTV %: the Bond and (since 2026-10-01, L-699) InvestmentCertificate entities
 * carry Isin and Ltv, which SAP keeps in ZFS_LAS_WEB_T002 (the LAS collateral table, keyed
 * by class id) and joins in on read. A class without a T002 row answers Isin "" and Ltv 0.
 * Ltv cannot be filtered on ("The database column 'LTV' is unknown"), so LAS filters after
 * reading; SAP itself lists only T002 bonds, but every investment certificate. ISIN and
 * LTV are SAP's and are sent on create and update. Stock has both too ($metadata, 2026-10-27:
 * Isin and Ltv; 23C equity classes such as 400007 hold them). Only classes with a
 * T002 row are listed, and only those with an LTV can be lent against (human, 2026-10-01).
 *
 * The product types come from ZFS_SD_TRMMASTER (service "trmMaster", read-only): its
 * ProductType entity (key ProductType; ProductTypeName 30; ProductCategory 3). A type's
 * category decides the entity set its classes live in (PRODUCT_CATEGORY_SET).
 */
import { DomainError, command } from "../../services/index.mjs";
import { alphaIn } from "./alpha.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readBusinessPartners } from "./lookups.mjs";
import { collateralMasterInput } from "../../services/commands/collateral-master.mjs";

/* Each entity set's property limits, from $metadata: LongName MaxLength, and the whole
   digits (precision − scale) and scale of NominalValue. */
export const ENTITY_LIMITS = {
  Stock: { longName: 60, nominalDigits: 9, nominalScale: 6 },
  InvestmentCertificate: { longName: 60, nominalDigits: 9, nominalScale: 6 },
  Bond: { longName: 60, nominalDigits: 19, nominalScale: 4 },
};
const ENTITY_LABEL = { Stock: "Stock", InvestmentCertificate: "Investment certificate", Bond: "Bond" };

/* SAP product category → the security class entity set that holds it (the categories
   the three class entities are labelled with in ZFS_SD_TRMSECCLASS's $metadata). */
export const PRODUCT_CATEGORY_SET = { 10: "Stock", 20: "InvestmentCertificate", 40: "Bond" };

/*
 * Every row of an OData V4 collection, following @odata.nextLink. SAP pages at 100 and
 * writes the link server-absolute ("/sap/opu/odata4/.../0001/Bond?...&$skiptoken=100");
 * sapRequest wants it relative to the service root, without the sap-client it adds.
 */
export async function readAll(service, path, query, label) {
  const rows = [];
  for (let page = 0; page < 50; page++) {
    const res = await sapRequest(service, "GET", path, query);
    if (res.status === 502)
      throw new DomainError(`SAP could not be reached, so the ${label} could not be loaded. ${odataErrorMessage(res.body)}`, 503);
    if (res.status !== 200)
      throw new DomainError(`SAP refused the ${label}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
    if (!Array.isArray(res.body?.value))
      throw new DomainError(`SAP returned the ${label} in an unexpected shape. The service may have changed.`, 502);
    rows.push(...res.body.value);
    const next = res.body["@odata.nextLink"];
    if (!next) return rows;
    const url = new URL(next, service.base + "/");
    path = url.pathname.slice(new URL(service.base + "/").pathname.length);
    url.searchParams.delete("sap-client");
    query = url.search.slice(1);
  }
  throw new DomainError(`SAP's ${label} did not end after 50 pages.`, 502);
}

/* The categories the collateral product type list offers: 20 (investment certificates,
   mutual fund units) and 40 (bonds), human, 2026-10-01, and from stocks (10) only Equity,
   23C "Collateral: Equity" (human, 2026-10-27; COLLATERAL_STOCK_TYPES). */
export const COLLATERAL_CATEGORIES = ["10", "20", "40"];
export const COLLATERAL_STOCK_TYPES = ["23C"];
const collateralType = (p) => Number(p.category) !== 10 || COLLATERAL_STOCK_TYPES.includes(p.code);
/* The only product types a NEW security class may be created with (human, 2026-10-28), and
   how the form names them: SAP's code is what is sent. Existing classes of other types are
   still listed, changed and deleted as they are. */
export const COLLATERAL_CREATE_TYPES = { "23B": "Mutual Fund", "23C": "Equity" };

/*
 * The collateral product type list as SAP last gave it, per service, for the create's own
 * lookup (productType below): a create was reported taking up to 3 minutes (human,
 * 2026-10-29), and every SAP read in front of its POST adds to that. The form reads the list
 * when it opens (GET /api/sap/product-types), so the create a minute later finds its type
 * here instead of reading ZFS_SD_TRMMASTER again. Only a successful read is kept, for
 * PRODUCT_TYPES_TTL_MS, as customer-requests.mjs readLimits keeps $metadata; a code not in it
 * is read afresh, so a type SAP has just added is never refused. A product type's category,
 * which decides the entity set, is SAP customizing, not data that changes between creates.
 */
export const PRODUCT_TYPES_TTL_MS = 5 * 60 * 1000;
const productTypesRead = new Map(); // service base and client → { at, types }
const productTypesKey = (service) => `${service.base}|${service.client}`;
/** Test hook: forget the product types read. */
export const resetProductTypes = () => productTypesRead.clear();

/* The product types a security class can be created with: ZFS_SD_TRMMASTER's ProductType
   rows of COLLATERAL_CATEGORIES, filtered by SAP, each with the entity set that holds it. */
export async function readProductTypes(masterService, categories = COLLATERAL_CATEGORIES, keep = categories === COLLATERAL_CATEGORIES ? collateralType : () => true) {
  const filter = categories.map((c) => `ProductCategory eq '${c}'`).join(" or ");
  const rows = await readAll(masterService, "ProductType", `$filter=${encodeURIComponent(filter)}`, "product type list");
  const types = rows
    .map((r) => {
      const entitySet = PRODUCT_CATEGORY_SET[Number(r.ProductCategory)];
      return entitySet && typeof r.ProductType === "string" && r.ProductType.trim()
        ? { code: r.ProductType.trim(), name: String(r.ProductTypeName ?? "").trim(), category: r.ProductCategory, entitySet, entityLabel: ENTITY_LABEL[entitySet] }
        : null;
    })
    // SAP filters already; a row of another category is still never offered.
    .filter((p) => p && categories.includes(String(Number(p.category))) && keep(p))
    .map((p) => (COLLATERAL_CREATE_TYPES[p.code] ? { ...p, label: COLLATERAL_CREATE_TYPES[p.code], creatable: true } : p))
    .sort((a, b) => a.code.localeCompare(b.code));
  // The collateral list itself (not the sanction form's categories) is what a create looks up.
  if (categories === COLLATERAL_CATEGORIES && keep === collateralType)
    productTypesRead.set(productTypesKey(masterService), { at: Date.now(), types });
  return types;
}
/* The categories the loan application's collateral types come from: 10 (stocks) and 20
   (mutual funds, including 23B "Collateral: Mutual Funds" and 26B "Inv: Mutual Funds").
   The form applies its own product-type allowlist. Collateral Master Maintenance keeps its own. */
export const SANCTION_COLLATERAL_CATEGORIES = ["10", "20"];

/*
 * The product types a drawdown is made with: ZFS_SD_TRMMASTER's ProductType rows of
 * category 550, SAP's money-market loans (e.g. 23A "Loan Txn: LAS", 23E "Loan Txn: Term
 * Loans"; human, 2026-10-07), filtered by SAP. Key ProductType (3), description
 * ProductTypeName (30), from the service's $metadata (2026-10-07).
 */
export const DRAWDOWN_CATEGORIES = ["550"];
export async function readDrawdownProductTypes(masterService) {
  const filter = DRAWDOWN_CATEGORIES.map((c) => `ProductCategory eq '${c}'`).join(" or ");
  const rows = await readAll(masterService, "ProductType", `$filter=${encodeURIComponent(filter)}`, "product type list");
  return rows
    .filter((r) => typeof r.ProductType === "string" && r.ProductType.trim() && DRAWDOWN_CATEGORIES.includes(String(r.ProductCategory).trim()))
    .map((r) => ({ code: r.ProductType.trim(), name: String(r.ProductTypeName ?? "").trim(), category: String(r.ProductCategory).trim() }))
    .sort((a, b) => a.code.localeCompare(b.code));
}
/* The type from the list read within PRODUCT_TYPES_TTL_MS, else from SAP now. */
async function productType(code, masterService) {
  const want = String(code ?? "").trim();
  const last = productTypesRead.get(productTypesKey(masterService));
  const p =
    (last && Date.now() - last.at < PRODUCT_TYPES_TTL_MS && last.types.find((x) => x.code === want)) ||
    (await readProductTypes(masterService)).find((x) => x.code === want);
  if (!p) throw new DomainError("Select a product type from SAP's product type list.");
  return p;
}

/* The LAS long name → SAP's required 15-character ShortName, as the DS4 classes carry
   it (e.g. "Prime Industrie"). The form shows it before saving. */
export const shortNameOf = (longName) => String(longName ?? "").trim().slice(0, 15).trimEnd();

/*
 * Quotation (1 percentage, 2 unit) is optional in $metadata, but SAP refuses a class
 * without it ("It is absolutely necessary to enter the quotation on the Basic Data
 * tab"). PROVISIONAL default, not a form input: on DS4/100 on 2026-09-30 every stock and
 * investment certificate, and 185 of 216 bonds, were quoted per unit.
 */
export const DEFAULT_QUOTATION = "2";

/*
 * Every class LAS creates is created active, Status "01" (human, 2026-10-05). Left out,
 * SAP created it inactive ("0"), and a security deal on it is then refused at the
 * checker's Approve ("Class … has Status Inactive"). Status is Edm.String(2), a digit
 * sequence, so SAP reads "01" back as "1", as on the classes already active on DS4.
 */
export const ACTIVE_STATUS = "01";

/* The entity sets whose ISIN and LTV SAP keeps (in ZFS_LAS_WEB_T002): bonds, investment
   certificates (L-699) and stocks (Equity 23C, human 2026-10-27), the categories the product
   type list offers. */
export const T002_SETS = ["Bond", "InvestmentCertificate", "Stock"];

/* Frontend model → SAP body. Create carries the immutable ProductType and IssueCurrency;
   an update may not, so it sends only the changeable properties. A bond or investment
   certificate also carries its ISIN and LTV, which SAP writes to ZFS_LAS_WEB_T002. */
export function buildSecurityClassPayload(v, { create, entitySet }) {
  return {
    ...(create
      ? { ProductType: v.productType, IssueCurrency: "INR", Quotation: DEFAULT_QUOTATION, Status: ACTIVE_STATUS }
      : {}),
    ShortName: shortNameOf(v.longName),
    LongName: v.longName,
    // The issuer's business partner number, in SAP's ALPHA form (BU_PARTNER, 10).
    Issuer: alphaIn(v.issuer, 10),
    NominalValue: v.nominalValue,
    IssueStart: v.issueStart,
    ...(T002_SETS.includes(entitySet) ? { Isin: v.isin, Ltv: v.ltvPercent } : {}),
  };
}

const entityPath = (set, key) => `${set}('${String(key).replace(/'/g, "''")}')`;
const unpadded = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");

/*
 * Status "2" is SAP's deletion flag: the service's DELETE does not remove a class, it
 * sets Status 0 → 2 and the class stays readable (observed on DS4/100 on 2026-09-30,
 * security class 200244). A flagged class is therefore left out of the list.
 */
export const DELETED_STATUS = "2";

/* Every live class of one entity set (each set holds a single product category). */
const readSet = (service, set) =>
  readAll(service, set, `$filter=${encodeURIComponent(`Status ne '${DELETED_STATUS}'`)}`, `${set} list`);

/* A class has a row in ZFS_LAS_WEB_T002 when SAP answers an ISIN or an LTV for it; without
   one it answers Isin "" and Ltv 0. (A T002 row holding neither cannot be told apart.) */
export const hasT002Row = (r) => String(r.Isin ?? "").trim() !== "" || Number(r.Ltv) > 0;

/* The live classes of one entity set that have a T002 row, filtered by SAP itself: since
   2026-10-28 ZCL_FS_TRM_SECCLASS_QUERY joins T002, so Isin and Ltv filter like any column.
   SAP reads each listed class through BAPI_FP_GETDETAIL (~14 ms a class), so all 242 live
   classes took ~2 s of every workspace load; the T002 classes are a handful. */
export const T002_FILTER = `Status ne '${DELETED_STATUS}' and (Isin ne '' or Ltv gt 0)`;
const readT002Set = (service, set) => readAll(service, set, `$filter=${encodeURIComponent(T002_FILTER)}`, `${set} list`);

/*
 * The table's rows: only the classes that have a row in ZFS_LAS_WEB_T002, the LAS
 * collateral table (human, 2026-10-01): bonds and investment certificates, the entity sets
 * SAP joins it to. ISIN and LTV are that row's. `lendable` marks one whose row holds an LTV: the only
 * securities a loan application may list. The issuer's name comes from
 * businessPartnerSet; `issuer` is the BP number as that set spells it, so it matches the
 * Issuer list (SAP itself answers it without leading zeros).
 */
export async function readCollateralMaster(s, service, bpService, knownPartners) {
  const sets = T002_SETS;
  const [lists, partners] = await Promise.all([
    Promise.all(sets.map((set) => readT002Set(service, set))),
    knownPartners ?? readBusinessPartners(bpService),
  ]);
  const byNumber = new Map(partners.map((p) => [unpadded(p.partner), p]));
  return sets.flatMap((set, i) =>
    lists[i].filter(hasT002Row).map((r) => {
      const id = `${set}/${r.SecurityClass}`,
        bp = byNumber.get(unpadded(r.Issuer)),
        ltv = Number(r.Ltv) || null;
      return {
        id,
        entitySet: set,
        entityLabel: ENTITY_LABEL[set],
        securityClass: r.SecurityClass,
        productCategory: r.ProductCategory,
        productType: r.ProductType,
        shortName: r.ShortName,
        longName: r.LongName,
        issuer: bp?.partner || r.Issuer,
        issuerName: bp?.name || "",
        issueStart: r.IssueStart || "",
        nominalValue: r.NominalValue,
        currency: r.IssueCurrency,
        status: r.Status,
        isin: String(r.Isin ?? "").trim(),
        ltvPercent: ltv,
        lendable: ltv != null,
      };
    }),
  );
}

/* A write SAP must answer with success; anything else throws with SAP's own words. A
   write is never retried: an uncertain create could otherwise make two classes. */
async function write(service, method, path, body, what) {
  const res = await sapRequest(service, method, path, "", body);
  if (res.status === 502)
    throw new DomainError(`SAP could not be reached, so the ${what} was not confirmed. ${odataErrorMessage(res.body)} Refresh the list to see whether SAP applied it before trying again.`, 503);
  if (res.status < 200 || res.status > 299)
    throw new DomainError(`SAP did not accept the ${what}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
  return res.body || {};
}

/*
 * The class SAP already holds for this create, if any: same ISIN where SAP keeps one
 * (bonds and investment certificates), else the same product type, long name and issuer.
 * DS4 can take longer to save a class than LAS waits for its answer, so a create that
 * "did not complete" may have been saved after all (seen 2026-10-06); and the user's
 * retry must find that class rather than post a second one.
 */
async function findCreated(service, entitySet, v) {
  const isin = T002_SETS.includes(entitySet) && v.isin;
  /* By ISIN, only a class with a T002 row can match (one without answers Isin ""), so SAP is
     asked for those alone (T002_FILTER, as the list reads them), not for every live class of
     the set: SAP reads each listed class through BAPI_FP_GETDETAIL (~14 ms a class, 100 to a
     page, one page after another), and this ran in front of every create and on every SETTLE
     look (a create was reported taking up to 3 minutes; human, 2026-10-29). The match below
     is unchanged. A gateway that refuses the filter (502) is asked for every live class, as
     before. */
  const rows = isin
    ? await readT002Set(service, entitySet).catch((e) => (e.status === 502 ? readSet(service, entitySet) : Promise.reject(e)))
    : await readSet(service, entitySet);
  const match = (r) =>
    isin
      ? String(r.Isin ?? "").trim().toUpperCase() === isin
      : r.ProductType === v.productType &&
        String(r.LongName ?? "").trim() === v.longName &&
        unpadded(r.Issuer) === unpadded(v.issuer);
  return rows.find(match) || null;
}
/* An existing class is this create's own when it carries what the form sent; one with the
   same ISIN but other values is a different security, and the create is refused. */
function sameCreate(r, v) {
  return r.ProductType === v.productType && String(r.LongName ?? "").trim() === v.longName;
}

/*
 * Creates SAP did not answer in time, by the security they create (its ISIN, else its
 * product type and long name). DS4 takes about 30 s to save one class whatever it holds
 * (timed 2026-10-08: 30.6 s and 30.3 s, with or without Status; a delete takes 0.3 s),
 * and handles creates one after another, so a create can wait behind others and outlast
 * LAS's patience. SAP then saves it anyway, after LAS has said it failed; a retry in that
 * window posted the same security twice (300072 and 300073, one ISIN). So after a
 * timeout LAS keeps looking for the class for a while, and for PENDING_MS refuses to post
 * the same security again until SAP shows it.
 */
const pendingAtSap = new Map();
export const PENDING_MS = 10 * 60 * 1000;
/* How long, and how often, LAS looks for a class SAP did not confirm in time. */
export const SETTLE = { tries: 6, everyMs: 10000 };
const pendingKey = (entitySet, v) =>
  T002_SETS.includes(entitySet) && v.isin ? `ISIN ${v.isin}` : `${v.productType} ${v.longName}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/* The class SAP saved after not answering in time, looked for SETTLE.tries times. */
async function settled(service, entitySet, v) {
  for (let i = 0; i < SETTLE.tries; i++) {
    const found = await findCreated(service, entitySet, v).catch(() => null);
    if (found) return found;
    if (i < SETTLE.tries - 1) await wait(SETTLE.everyMs);
  }
  return null;
}

/* Writes in flight, by class (or, for a create, by product type and long name), so a
   double click cannot send the same change twice. Per process, like the other guards. */
const inFlight = new Set();
async function once(claim, fn) {
  if (inFlight.has(claim)) throw new DomainError("This collateral is already being saved in SAP. Wait for it to finish.", 409);
  inFlight.add(claim);
  try {
    return await fn();
  } finally {
    inFlight.delete(claim);
  }
}

/* The key of an existing class, checked against the entity sets this screen maintains. */
function existing(b) {
  const set = String(b.entitySet ?? ""),
    key = String(b.securityClass ?? "").trim();
  if (!ENTITY_LIMITS[set] || !key) throw new DomainError("Select a collateral record from the list.");
  return { entitySet: set, securityClass: key };
}

/*
 * The collateral master's SAP half, run by prepareCommand before the transaction opens.
 * The command is first run on a throwaway copy so its validation and role check pass
 * before SAP is asked to change anything. Returns { record, limits, message }.
 */
export async function prepareCollateralMaster(s, u, action, b, service, bpService, masterService) {
  const dryRun = (pre) => command(structuredClone(s), u, action, b, pre);
  if (action === "collateralMasterDelete") {
    const record = existing(b);
    dryRun({ record });
    await once(`${record.entitySet}/${record.securityClass}`, () =>
      write(service, "DELETE", entityPath(record.entitySet, record.securityClass), undefined, "deletion"),
    );
    return { record, message: `Security class ${record.securityClass} deleted in SAP.` };
  }
  /* The issuer's check needs SAP's business partners: the list the workspace read from SAP at
     the start of this same request (sap-workspace.mjs sapRows, as drawdown.mjs uses it), else
     read now, beside the product type rather than after it (2026-10-29). Still checked after
     the product type, so the same refusal comes first. */
  const issuer = String(b.issuer ?? "").trim();
  const partnersRead = issuer ? (s.sapRows?.partners ?? readBusinessPartners(bpService)) : undefined;
  Promise.resolve(partnersRead).catch(() => {}); // awaited below; never an unhandled rejection
  const type = await productType(b.productType, masterService);
  if (action === "collateralMasterCreate" && !type.creatable)
    throw new DomainError(
      `A security class can be created only as ${Object.entries(COLLATERAL_CREATE_TYPES).map(([c, l]) => `${c} (${l})`).join(" or ")}.`,
    );
  const limits = ENTITY_LIMITS[type.entitySet];
  // The issuer must be one of SAP's business partners, as on the loan application.
  if (issuer && !(await partnersRead).some((p) => p.partner === issuer))
    throw new DomainError(`Business partner ${issuer} is not in SAP's business partner list.`);
  if (action === "collateralMasterUpdate") {
    const record = existing(b);
    if (record.entitySet !== type.entitySet)
      throw new DomainError("SAP does not allow the product type of a security class to change.");
    dryRun({ record, limits });
    const v = collateralMasterInput(b, limits);
    await once(`${record.entitySet}/${record.securityClass}`, () =>
      write(service, "PATCH", entityPath(record.entitySet, record.securityClass), buildSecurityClassPayload(v, { create: false, entitySet: record.entitySet }), "change"),
    );
    return { record, limits, message: `Security class ${record.securityClass} updated in SAP.` };
  }
  const draft = { entitySet: type.entitySet, securityClass: "(new)" };
  dryRun({ record: draft, limits });
  const v = collateralMasterInput(b, limits);
  const label = `${type.code}${type.name ? " " + type.name : ""}`;
  const created = (securityClass, why = "") => ({
    record: { entitySet: type.entitySet, securityClass },
    limits,
    message: `Collateral created in SAP: security class ${securityClass} (${label}).${why ? " " + why : ""}`,
  });
  const pending = pendingKey(type.entitySet, v);
  return once(`${type.code}|${v.longName}`, async () => {
    // A retry after a slow answer: SAP may already hold this class.
    const before = await findCreated(service, type.entitySet, v);
    if (before) {
      pendingAtSap.delete(pending);
      if (!sameCreate(before, v))
        throw new DomainError(`ISIN ${v.isin} is already on security class ${before.SecurityClass} in SAP (${String(before.LongName ?? "").trim()}).`);
      return created(before.SecurityClass, "SAP had already saved it; it was not created twice.");
    }
    // An earlier create of this security that SAP has not finished: never post it twice.
    const since = pendingAtSap.get(pending);
    if (since && Date.now() - since < PENDING_MS)
      throw new DomainError(
        `SAP is still saving the security class for ${pending} (sent ${Math.max(1, Math.round((Date.now() - since) / 60000))} min ago; SAP takes about 30 s per class and saves them one at a time). Refresh the list in a minute instead of creating it again.`,
        409,
      );
    let body;
    try {
      body = await write(service, "POST", type.entitySet, buildSecurityClassPayload(v, { create: true, entitySet: type.entitySet }), "new security class");
    } catch (e) {
      // No answer is not "not created": look for a while before reporting a failure.
      if (e.status !== 503) throw e;
      const after = await settled(service, type.entitySet, v);
      if (after && sameCreate(after, v)) return created(after.SecurityClass, "SAP was slow to answer, but it saved the class.");
      pendingAtSap.set(pending, Date.now());
      throw Object.assign(
        new DomainError(
          `SAP has not confirmed the new security class yet: it takes about 30 s per class and saves them one at a time, so it may still be saving it. ${e.message.replace(/^SAP could not be reached, so the new security class was not confirmed\.\s*/, "")} Creating ${pending} again is held for ${PENDING_MS / 60000} minutes so it is not saved twice.`,
          503,
        ),
        { audit: e.audit },
      );
    }
    pendingAtSap.delete(pending);
    const securityClass = String(body.SecurityClass ?? "").trim();
    if (!securityClass)
      throw new DomainError("SAP answered without a security class number. Refresh the list to see whether it was created before trying again.", 502);
    return created(securityClass);
  });
}
