/*
 * The loan application's two SAP pick lists, read from ZFS_LAS_SANC_2026_SRV (service
 * "lasSanc" in config/sap-services.json). Property names are from that service's
 * $metadata (tools/probe-las-sanc.mjs), read on 2026-09-29:
 *
 *   companyCodeSet      key Companycode; Companyname
 *   businessPartnerSet  key BusinessPartner; PartnerCategory, PartnerType, Name1, Name2
 *
 * There is no fallback list: when SAP cannot answer, the form says
 * so and the application cannot be saved. The service implements neither $top, $filter
 * nor a single-entity GET (…Set('x') answers 501), so a lookup reads the whole set.
 */
import { DomainError } from "../../services/errors.mjs";
import { loadServices, sapRequest } from "./client.mjs";
import { urlConfigVersion } from "../url-config.mjs";
import { sapErrorMessage } from "./customer.mjs";

/* PartnerCategory (SAP BU_TYPE) → the customer type the application shows. */
const CUSTOMER_TYPE = { 1: "Individual", 2: "Organization" };

let registry, registryVersion;
/* The registry, rebuilt when the URL master is read again (Reload addresses: integrations/url-config.mjs). */
const currentRegistry = () => {
  if (!registry || registryVersion !== urlConfigVersion()) {
    registry = loadServices();
    registryVersion = urlConfigVersion();
  }
  return registry;
};
export function lasSancService(configPath) {
  const services = configPath ? loadServices(configPath) : currentRegistry();
  const service = services.get("lasSanc");
  if (!service)
    throw new DomainError('SAP service "lasSanc" is not defined in config/sap-services.json.', 503);
  if (service.unavailable)
    throw new DomainError(`SAP is not configured. ${service.unavailable}`, 503);
  return service;
}

/* One entity set's rows (OData V2 d.results). An outage, a refusal and a body of the
   wrong shape are three different errors; none of them becomes an empty list. */
async function readSet(service, set, label) {
  const res = await sapRequest(service, "GET", set, "$format=json");
  if (res.status === 502)
    throw new DomainError(`SAP could not be reached, so the ${label} list could not be loaded. ${sapErrorMessage(res.body)}`, 503);
  if (res.status !== 200)
    throw new DomainError(
      `SAP refused the ${label} list: ${sapErrorMessage(res.body, `HTTP ${res.status}. Check the SAP Gateway error log (/IWFND/ERROR_LOG).`)}`,
      502,
    );
  const rows = res.body?.d?.results;
  if (!Array.isArray(rows))
    throw new DomainError(`SAP returned the ${label} list in an unexpected shape. The service may have changed; run tools/probe-las-sanc.mjs.`, 502);
  return rows;
}
const key = (row, name) => (typeof row?.[name] === "string" ? row[name].trim() : "");
function requireKeys(rows, name, label) {
  if (rows.some((r) => !key(r, name)))
    throw new DomainError(`SAP returned a ${label} without ${name}. The service may have changed; run tools/probe-las-sanc.mjs.`, 502);
}

export async function readCompanyCodes(service = lasSancService()) {
  const rows = await readSet(service, "companyCodeSet", "company code");
  requireKeys(rows, "Companycode", "company code");
  return rows.map((r) => ({ code: key(r, "Companycode"), name: key(r, "Companyname") }));
}

/* Name1/Name2 are "last / first" for a person and two name lines for an organisation. */
export async function readBusinessPartners(service = lasSancService()) {
  const rows = await readSet(service, "businessPartnerSet", "customer");
  requireKeys(rows, "BusinessPartner", "business partner");
  return rows.map((r) => {
    const category = key(r, "PartnerCategory");
    const [n1, n2] = [key(r, "Name1"), key(r, "Name2")];
    return {
      partner: key(r, "BusinessPartner"),
      name: (category === "1" ? [n2, n1] : [n1, n2]).filter(Boolean).join(" "),
      category,
      customerType: CUSTOMER_TYPE[category] || "",
    };
  });
}

/*
 * proposalCreate's SAP half, run by prepareCommand before the transaction opens. The
 * browser sends only the two codes; the partner's name and type, and the fact that both
 * codes exist, are taken from SAP here and never from the request. `knownPartners`: the
 * business partner list already read from SAP in this same request (the workspace's,
 * sap-workspace.mjs sapRows), so the whole businessPartnerSet is not read a second time.
 */
export async function prepareApplication(b, service, knownPartners) {
  if (b.partner === undefined || b.partner === null || b.partner === "") return undefined;
  service ??= lasSancService();
  const partner = String(b.partner).trim(),
    companyCode = String(b.companyCode ?? "").trim();
  if (!companyCode) throw new DomainError("Select a company code.");
  const [codes, partners] = await Promise.all([readCompanyCodes(service), knownPartners ?? readBusinessPartners(service)]);
  if (!codes.some((c) => c.code === companyCode))
    throw new DomainError(`Company code ${companyCode} is not in SAP's company code list.`);
  const bp = partners.find((p) => p.partner === partner);
  if (!bp) throw new DomainError(`Business partner ${partner} is not in SAP's customer list.`);
  if (!bp.customerType)
    throw new DomainError(
      `Business partner ${partner} is neither an individual nor an organization in SAP (category "${bp.category}"), so its customer type is unknown.`,
    );
  return { businessPartner: bp };
}
