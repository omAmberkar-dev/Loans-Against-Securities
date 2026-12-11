/*
 * Reads SAP's two address tables through the connector of SAP_CONNECTION_MODE (direct, relay or bridge), read only:
 *   ZFS_LAS_WEB_URLM  service "lasUrlConfig", set LasUrlMaster: the SAP OData addresses (docs/abap/ZFS_LAS_WEB_URLM-url-master.md)
 *   ZFS_LAS_WEB_EAPI  service "lasExtApi", set LasExtApi: TPI, FSDB, shared services (docs/abap/ZFS_LAS_WEB_EAPI-external-api-master.md)
 * Rows are entered in SAP. They are kept by integrations/url-config.mjs, which is told of a failure of either read.
 */
import { sapService } from "./customer.mjs";
import { readAll } from "./security-class.mjs";
import { EXT_API_SERVICE, EXT_API_SET, URL_MASTER_SERVICE, URL_MASTER_SET, loadUrlConfig } from "../url-config.mjs";

export const readUrlMasterRows = async () =>
  (await readAll(sapService(URL_MASTER_SERVICE), URL_MASTER_SET, "", "URL master (ZFS_LAS_WEB_URLM)")).map((r) => ({ ...r, table: "urlm" }));
/* The external table names its key api_key; the loader's rows name it svc_key (the table has no sap_client, tls_verify). */
export const readExtApiRows = async () =>
  (await readAll(sapService(EXT_API_SERVICE), EXT_API_SET, "", "external API master (ZFS_LAS_WEB_EAPI)")).map((r) => ({ ...r, svc_key: r.api_key, table: "eapi" }));

/* Both tables, or a refusal naming the one that failed (the loader then retries, url-config.mjs). */
export const readAddressRows = async () => [...(await readUrlMasterRows()), ...(await readExtApiRows())];

/* At the server's start and on Reload addresses. */
export const reloadUrlConfig = () => loadUrlConfig(readAddressRows);
