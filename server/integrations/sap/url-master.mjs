/*
 * Reads SAP's URL master, ZFS_LAS_WEB_URLM, through OData V4 service ZFS_SD_LASURLMASTER (service "lasUrlConfig"
 * in config/sap-services.json, entity set LasUrlMaster; docs/abap/ZFS_LAS_WEB_URLM-url-master.md). Read only: rows
 * are entered in SAP. The rows are kept by integrations/url-config.mjs.
 */
import { sapService } from "./customer.mjs";
import { readAll } from "./security-class.mjs";
import { URL_MASTER_SERVICE, URL_MASTER_SET, loadUrlConfig } from "../url-config.mjs";

export const readUrlMasterRows = () => readAll(sapService(URL_MASTER_SERVICE), URL_MASTER_SET, "", "URL master (ZFS_LAS_WEB_URLM)");

/* At the server's start and on Reload addresses. */
export const reloadUrlConfig = () => loadUrlConfig(readUrlMasterRows);
