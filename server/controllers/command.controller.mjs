import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import {
  prepareCommand,
  sapLasSanctionService,
} from "../integrations/sap/customer.mjs";
import { syncApplicationSanction } from "../integrations/sap/loan-sanction.mjs";
import { customerStore } from "../config.mjs";
import { notifyRequestApproved, notifyRequestRejected } from "../integrations/notifications.mjs";
import { sapCustomerRequestCommand } from "./customer-request-sap.controller.mjs";
import { DomainError, command } from "../services/index.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";

/*
 * POST /api/command — { action, payload }. LAS keeps no data of its own (human,
 * 2026-10-14): the command runs on the workspace as SAP holds it now (loadWorkspace), its
 * SAP half (prepareCommand) writes to SAP, and its change to the workspace is discarded;
 * the next read shows what SAP holds. So only actions SAP can hold are allowed.
 */
const SAP_ACTIONS = new Set([
  "proposalCreate",
  "proposalAdvance",
  "proposalResubmit",
  "proposalDelete",
  "drawdownRequest",
  "requestDecide",
  "collateralMasterCreate",
  "collateralMasterUpdate",
  "collateralMasterDelete",
  // Receipts: ZFS_LAS_WEB_T007 (receipt.mjs); their allocation against the dues'
  // flows: ZFS_LAS_WEB_T008 (allocation.mjs).
  "receiptSubmit",
  "receiptApprove",
  "receiptReject",
  "allocationPost",
]);
/* Actions SAP cannot hold yet, by what it lacks (human, 2026-10-14: wait for SAP). */
const WAITING_FOR_SAP = {
  proposalReject:
    "Rejecting an application is not available yet: its remarks need a field in SAP's ZFS_LAS_WEB_T001, which SAP does not have.",
  proposalReverse:
    "Returning an application to the maker is not available yet: its remarks need a field in SAP's ZFS_LAS_WEB_T001, which SAP does not have.",
};
function refusal(s, b, u) {
  if (WAITING_FOR_SAP[b.action]) return WAITING_FOR_SAP[b.action];
  if (!SAP_ACTIONS.has(b.action))
    return "Not available yet: LAS keeps no data of its own, and SAP has no service to keep this.";
  const payload = b.payload || {};
  if (b.action === "requestDecide" && payload.decision !== "Approve")
    return "Rejecting a drawdown is not available yet: SAP's LasDrawdown has no status field to record it.";
  if (b.action === "proposalAdvance") {
    const p = s.proposals.find((x) => x.id === payload.id);
    // SAP holds only the checker's sanction approval of a pending application (Status 01 → 02).
    if (!["checker", "admin"].includes(u.role))
      return "Only the checker's sanction approval is kept in SAP; LAS has no other stage to move to.";
    if (p && !(p.stage === 30 || (payload.approve === true && [10, 20].includes(p.stage))))
      return "Only the checker's sanction approval is kept in SAP; LAS has no other stage to move to.";
  }
  return "";
}

/* What an approval SAP did not finish already made there (security deals, the facility, a
   drawdown's TRM deal), by application or drawdown id: kept in this process's memory so
   the next Approve reuses it instead of making it twice (facility.mjs, irate.mjs). */
const unfinished = new Map();

export async function runCommand({ req, res, user: u }) {
  const b = await readJsonBody(req);
  /* With SAP as the customer request store, these commands never touch the workspace database. */
  if (customerStore === "sap" && String(b.action).startsWith("customerRequest"))
    return sapCustomerRequestCommand({ req, res, user: u, body: b });
  const payload = b.payload || {};
  const s = await loadWorkspace();
  const refused = refusal(s, b, u);
  if (refused) throw new DomainError(refused);

  const kept = unfinished.get(payload.id);
  if (kept) {
    const p = s.proposals.find((x) => x.id === payload.id && !x.sanctionNo);
    if (p) p.sapApproval = kept;
    const r = s.requests.find((x) => x.id === payload.id && x.status === "Pending");
    if (r) r.sapInstrument = kept;
  }

  let pre;
  try {
    pre = await prepareCommand(s, u, b.action, payload);
  } catch (e) {
    /* Every live attempt leaves an audit row, success or failure. prepareCommand runs
       outside any transaction and has no writer; this side owns the database. */
    /* A facility failure names itself (e.audit): only a stage-30 approval talks to SAP,
       so the action alone cannot say. */
    const failed = e.audit || {
      customerOpsApprove: "SAP_CUSTOMER_FAILED",
      customerRequestApprove: "SAP_CUSTOMER_FAILED",
      collateralMasterCreate: "SAP_SECURITY_CLASS_FAILED",
      collateralMasterUpdate: "SAP_SECURITY_CLASS_FAILED",
      collateralMasterDelete: "SAP_SECURITY_CLASS_FAILED",
      drawdownRequest: "SAP_LAS_DRAWDOWN_FAILED",
    }[b.action];
    if (failed && effectiveSapMode() === "live") {
      try {
        recordAudit(u, failed, b.payload?.id || "Workspace", e.message);
      } catch (auditError) {
        console.error(
          `Could not record ${failed}:`,
          auditError?.message || String(auditError),
        );
      }
    }
    /* An approval that stopped after SAP had already created security deals or the
       facility: kept on the application (not approved), so the next Approve reuses them
       instead of creating them twice (facility.mjs approveApplication). */
    if (e.sapProgress) {
      try {
        inTransaction((s) => {
          const p = s.proposals.find((x) => x.id === b.payload?.id);
          if (p) p.sapApproval = e.sapProgress;
          // A drawdown's TRM deal made before a later step failed (irate.mjs).
          const r = !p && s.requests.find((x) => x.id === b.payload?.id);
          if (r) r.sapInstrument = e.sapProgress;
        });
      } catch (saveError) {
        console.error("Could not keep the SAP approval progress:", saveError?.message || String(saveError));
      }
    }
    console.error(`${e.audit || "SAP_COMMAND_FAILED"} ${b.action} ${payload.id || ""}: ${e.message}`);
    if (e.sapProgress) unfinished.set(payload.id, e.sapProgress);
    throw e;
  }
  /* SAP committed but the local transaction did not (another request moved the
     customer, or a later validation in command() failed). That SAP customer is
     real and permanent — SAP can block or archive a business partner but never
     delete one — so it must never be invisible to LAS. Per the controller ruling on
     this task, only the audit row is written; no field is added to the customer
     record, since that field appears nowhere in the design's data model and
     migrate() does not cover it.

     The number goes to the log FIRST, before the rollback and before any write:
     pre.sapCustomer exists only in this process's memory, and a disk-full database
     would otherwise lose the only record that a real business partner was made. */
  let detail = "";
  let result;
  try {
    result = inTransaction(
      (s) => command(s, u, b.action, b.payload || {}, pre),
      (e) => {
        if (pre?.sapCustomer) {
          detail = `SAP customer ${pre.sapCustomer} ${pre.adopted ? "already existed and was adopted" : "was created"} but the approval was not committed: ${e.message}`;
          console.error(
            `SAP_CUSTOMER_ORPHANED customer=${b.payload?.id || "unknown"} businessPartner=${pre.sapCustomer}: ${detail}`,
          );
        } else if (pre?.facility) {
          // The same rule for a facility: SAP created it, the application did not save.
          detail = `SAP facility ${pre.facility.number} (company code ${pre.facility.companyCode}) and security deals ${(pre.securityDeals || []).map((d) => d.number).join(", ") || "none"} were created for application ${b.payload?.id || "unknown"} but the approval was not saved: ${e.message}`;
          console.error(`SAP_FACILITY_ORPHANED ${detail}`);
        } else if (pre?.lasSanction && b.action === "proposalCreate") {
          detail = `SAP row ${pre.lasSanction.srNo} was created in company code ${pre.lasSanction.companyCode} (ZFS_LAS_WEB_T001) but the application was not saved: ${e.message}`;
          console.error(`SAP_LAS_SANCTION_ORPHANED ${detail}`);
        } else if (pre?.lasSanction && b.action === "proposalDelete") {
          detail = `SAP row ${pre.lasSanction.srNo} in company code ${pre.lasSanction.companyCode} was deleted but application ${b.payload?.id || "unknown"} was not: ${e.message}`;
          console.error(`SAP_LAS_SANCTION_ORPHANED ${detail}`);
        } else if (pre?.instrument) {
          detail = `SAP Interest Rate Instrument ${pre.instrument.number} (company code ${pre.instrument.companyCode}) was created for drawdown request ${b.payload?.id || "unknown"} but the approval was not saved in LAS: ${e.message}`;
          console.error(`SAP_DRAWDOWN_INSTRUMENT_ORPHANED ${detail}`);
        } else if (pre?.lasDrawdownStatus) {
          detail = `SAP drawdown ${pre.lasDrawdownStatus.srNo} (company code ${pre.lasDrawdownStatus.companyCode}) was updated (${pre.lasDrawdownStatus.status ? `status ${pre.lasDrawdownStatus.status}` : "no status field"}) but the decision was not saved in LAS: ${e.message}`;
          console.error(`SAP_LAS_DRAWDOWN_ORPHANED ${detail}`);
        } else if (pre?.lasDrawdown) {
          detail = `SAP drawdown row ${pre.lasDrawdown.srNo} was created in company code ${pre.lasDrawdown.companyCode} (LasDrawdown) but the drawdown request was not saved: ${e.message}`;
          console.error(`SAP_LAS_DRAWDOWN_ORPHANED ${detail}`);
        } else if (pre?.record) {
          // A collateral master change SAP applied while LAS's side (ISIN, LTV) did not save.
          detail = `${pre.message} LAS did not save its side of it (ISIN, LTV): ${e.message}`;
          console.error(
            `SAP_SECURITY_CLASS_ORPHANED ${pre.record.entitySet}/${pre.record.securityClass}: ${detail}`,
          );
        }
      },
    );
  } catch (e) {
    const orphan = pre?.sapCustomer
      ? "SAP_CUSTOMER_ORPHANED"
      : pre?.facility
        ? "SAP_FACILITY_ORPHANED"
        : pre?.lasSanction
          ? "SAP_LAS_SANCTION_ORPHANED"
          : pre?.instrument
            ? "SAP_DRAWDOWN_INSTRUMENT_ORPHANED"
            : pre?.lasDrawdown || pre?.lasDrawdownStatus
              ? "SAP_LAS_DRAWDOWN_ORPHANED"
            : pre?.record
            ? "SAP_SECURITY_CLASS_ORPHANED"
            : "";
    if (orphan) {
      try {
        recordAudit(u, orphan, b.payload?.id || "Workspace", detail);
      } catch (auditError) {
        // A failure recording the orphan must never mask the original error.
        console.error(
          `Could not record ${orphan}:`,
          auditError?.message || String(auditError),
        );
      }
    }
    // An approval SAP completed but LAS did not save: kept, so the next Approve reuses it.
    if (pre?.facility) {
      try {
        inTransaction((s) => {
          const p = s.proposals.find((x) => x.id === b.payload?.id);
          if (p) p.sapApproval = { securityDeals: pre.securityDeals || [], facility: pre.facility };
        });
      } catch (saveError) {
        console.error("Could not keep the SAP approval progress:", saveError?.message || String(saveError));
      }
    }
    throw e;
  }
  /* A stage change or rejection that committed is copied to the application's SAP row
     (live mode). After the commit, never before: LAS owns the stage, so SAP refusing
     the copy must not undo an approval. A failure is audited and reported as a warning. */
  // An approval updated the row itself, before the commit (stage 3), so it is not synced again.
  /* An approved customer request: the customer and the maker are emailed, after the commit and
     only for this approval (a second Approve is refused by the command before it gets here). A
     failed email never undoes the approval; it is said in the message and logged. */
  if (b.action === "customerRequestApprove") {
    const request = readWorkspace().customerRequests.find((r) => r.id === b.payload?.id);
    const failures = await notifyRequestApproved({
      request,
      approvedBy: u.username,
      reviewUrl: `http://${req.headers.host}/#customers`,
    });
    return sendJson(res, 200, {
      ok: true,
      ...result,
      message: `Customer request approved${request.sapStatus === "Simulated" ? " (SAP simulation)" : `. SAP customer ${request.sapCustomer}`}${
        failures.length
          ? `, but an email notification failed: ${failures.join(" ")}`
          : ". The customer and the maker have been emailed."
      }`,
      sapCustomer: request.sapCustomer,
    });
  }
  /* A rejected request: the customer is emailed the reason, after the commit (a repeated Reject is
     refused by the command before it gets here, so the email goes once). */
  if (b.action === "customerRequestReject") {
    const request = readWorkspace().customerRequests.find((r) => r.id === b.payload?.id);
    let failure = "";
    try {
      await notifyRequestRejected({ request, reason: request.rejectionReason });
    } catch (e) {
      failure = e.message;
      console.error(`CUSTOMER_REQUEST_EMAIL_FAILED request=${request.id}: ${e.message}`);
    }
    return sendJson(res, 200, {
      ok: true,
      ...result,
      message: failure
        ? `Customer request rejected, but the email notification failed: ${failure}`
        : "Customer request rejected. The customer has been emailed the reason.",
    });
  }
  if (b.action === "customerRequestReturn")
    return sendJson(res, 200, { ok: true, ...result, message: "Customer request returned to the maker for correction." });
  const synced = pre?.facility ? {} : await syncAfterCommit(u, b);
  if (synced.warning) result.warning = synced.warning;
  unfinished.delete(payload.id);

  // The business rules on the workspace as SAP holds it; the change itself is not kept.
  const result = command(s, u, b.action, payload, pre) ?? {};
  /* A record the action created is known by SAP's key (company code / SrNo), the id the
     next read gives it; the id command() made up for it is never seen again. */
  if (b.action === "proposalCreate" && pre?.lasSanction) result.id = `${pre.lasSanction.companyCode}/${pre.lasSanction.srNo}`;
  if (b.action === "drawdownRequest" && pre?.lasDrawdown) result.id = `${pre.lasDrawdown.companyCode}/${pre.lasDrawdown.srNo}`;
  if (b.action === "receiptSubmit" && pre?.receipts) result.id = pre.receipts.map((k) => `${k.companyCode}/${k.srNo}`).join(", ");

  /* A resubmission sets the application's SAP row back to pending (Status 01). An approval
     updated the row itself (facility.mjs), and every other action wrote SAP already. */
  if (b.action === "proposalResubmit") {
    const p = s.proposals.find((x) => x.id === payload.id);
    try {
      await syncApplicationSanction(p, sapLasSanctionService());
    } catch (e) {
      console.error(`SAP_LAS_SANCTION_SYNC_FAILED application=${payload.id}: ${e.message}`);
      throw new DomainError(`SAP did not take the resubmission (Sanction Request No. ${p?.sapSrNo}): ${e.message}`, e.status || 502);
    }
  }

  /* A facility SAP created goes back with the result, so the screen can name it. */
  if (pre?.facility)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      facility: { number: pre.facility.number, companyCode: pre.facility.companyCode },
      sanctionNo: pre.facility.number,
      message: `Successfully approved. Sanction No ${pre.facility.number} (SAP facility, company code ${pre.facility.companyCode}).`,
    });
  /* An application saved or deleted names its SAP row. */
  if (pre?.lasSanction)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      srNo: pre.lasSanction.srNo,
      message:
        b.action === "proposalDelete"
          ? `Application deleted, with its SAP row ${pre.lasSanction.srNo} (company code ${pre.lasSanction.companyCode}).`
          : `Application saved. Sanction Request No. ${pre.lasSanction.srNo} (company code ${pre.lasSanction.companyCode}).`,
    });
  /* A drawdown approved names its TRM deal. */
  if (pre?.instrument)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      transactionNo: pre.instrument.number,
      message: `Drawdown approved. Drawdown No ${pre.instrument.number} (Interest Rate Instrument) created in SAP (company code ${pre.instrument.companyCode}), ${pre.instrument.frequency} interest.`,
    });
  if (pre?.lasDrawdownStatus)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      message: `Drawdown ${pre.lasDrawdownStatus.srNo} approved${pre.lasDrawdownStatus.status ? `; SAP status ${pre.lasDrawdownStatus.status}` : ""}.`,
    });
  /* A drawdown request names SAP's number for it. */
  if (pre?.lasDrawdown)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      srNo: pre.lasDrawdown.srNo,
      message: `Drawdown created. Drawdown Request ID: ${pre.lasDrawdown.srNo} (company code ${pre.lasDrawdown.companyCode}).`,
    });
  /* Receipts name the numbers SAP gave them (ZFS_LAS03). */
  if (pre?.receipts)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      receiptNos: pre.receipts.map((k) => k.srNo),
      message: `${pre.receipts.length} receipt${pre.receipts.length === 1 ? "" : "s"} submitted for approval. Receipt No. ${pre.receipts.map((k) => k.srNo).join(", ")}.`,
    });
  if (pre?.receiptDecision)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      message: `Receipt ${pre.receiptDecision.srNo} ${b.action === "receiptApprove" ? "approved" : "rejected"}.`,
    });
  /* An allocation run names what it posted, run by run. */
  if (pre?.allocationRun) {
    const { results } = pre.allocationRun;
    const ok = results.filter((r) => r.status === "S");
    const total = ok.reduce((a, r) => a + r.allocated, 0);
    return sendJson(res, 200, {
      ok: true,
      ...result,
      allocationRun: pre.allocationRun,
      message:
        ok.length === results.length
          ? `Allocation posted: ${total.toFixed(2)} to ${ok.reduce((a, r) => a + r.posted, 0)} due(s).`
          : `Allocation partly posted: ${ok.length} of ${results.length} run(s), ${total.toFixed(2)} in all. See the result for what was not posted.`,
    });
  }
  /* A collateral master write names the security class SAP numbered or changed. */
  if (pre?.record)
    return sendJson(res, 200, { ok: true, ...result, securityClass: pre.record.securityClass, message: pre.message });
  return sendJson(res, 200, { ok: true, ...result });
}
