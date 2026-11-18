import { loadWorkspace, workspaceFromSap } from "../workspace/sap-workspace.mjs";
import { sapConnection } from "../integrations/sap/connection.mjs";
import { CAPABILITIES } from "../integrations/sap/customer-requests.mjs";
import { sendJson } from "../http/response.mjs";
import { sapState } from "./customer-request-sap.controller.mjs";
import { snapshot, stressTest } from "../services/index.mjs";
import { sanctionRecords } from "../integrations/sap/loan-sanction.mjs";
import { pledgingSnapshot, readPledgingSafely } from "./pledging.controller.mjs";
import { sapService } from "../integrations/sap/customer.mjs";
import { agreementFlowOn } from "../integrations/sap/sanction-agreement.mjs";

/* Whether the checker's Approve offers the agreement (SAP's T001 has SancStage): the screens show
   that flow's steps and leave out pledging before the checker (src/utils/sanctionAgreement.js). */
const agreementFlow = () => {
  try {
    return agreementFlowOn(sapService("lasSanction"));
  } catch {
    return false;
  }
};

/* GET /api/state — the whole workspace as the client sees it, read from SAP now: LAS keeps no
   data of its own (sap-workspace.mjs). The customer requests are SAP's rows too
   (ZFS_SD_LASWEB, customer-request-sap.controller.mjs); a failure there leaves their list
   empty with the reason, never the rest of the screens. */
export async function getState({ res }) {
  /* VPN down (human, 2026-10-28): SAP cannot be reached at all, so the user still gets into
     LAS, on empty screens marked `offline`, under the "VPN is down" bar (VpnStatus.jsx),
     instead of waiting on SAP's connect timeout for an error page. Nothing here is a record:
     the screens fill on the next refresh once SAP answers. */
  const connection = await sapConnection();
  if (!connection.reachable && connection.configured !== false) {
    const empty = snapshot(workspaceFromSap({}));
    return sendJson(res, 200, {
      ...empty,
      customerRequests: [],
      customerStore: { ...CAPABILITIES, error: connection.reason },
      sanctions: { source: "sap", records: [] },
      pledging: { source: "tpi", records: [] },
      agreementFlow: agreementFlow(),
      offline: { reason: connection.reason, checkedAt: connection.checkedAt },
    });
  }
  /* TPI's collateral pledging, read beside SAP (a few seconds' cache: tpi-pledging.mjs). A
     failure there is said in `pledging.error` and leaves every application unpledged. */
  const [s, requests, tpi] = await Promise.all([loadWorkspace(), sapState(), readPledgingSafely()]);
  const workspace = snapshot(s);
  // The sanction/workbench list uses the same SAP rows and valuations already read.
  // Opening those screens must not read the entire loan book a second time.
  const sanctions = {
    source: "sap",
    records: sanctionRecords(s.sapRows.applications, s, (p) => workspace.valuations[p.id]?.outstanding || 0),
  };
  return sendJson(res, 200, { ...workspace, ...requests, sanctions, pledging: pledgingSnapshot(s, tpi), agreementFlow: agreementFlow() });
}

/* GET /api/scenario?shock=N — read-only what-if.
   A GET with no side effects, so it needs no transaction and no CSRF check; the shock
   is clamped rather than rejected so a slider can never produce an error the operator
   has to dismiss. */
export async function getScenario({ res, url }) {
  const raw = Number(url.searchParams.get("shock"));
  const shock = Number.isFinite(raw) ? Math.max(-90, Math.min(90, raw)) : 0;
  return sendJson(res, 200, stressTest(await loadWorkspace(), shock));
}
