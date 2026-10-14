import { inTransaction, readWorkspace } from "../db/workspace.repository.mjs";
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import {
  effectiveSapMode,
  prepareCommand,
  sapLasSanctionService,
} from "../integrations/sap/customer.mjs";
import { syncApplicationSanction } from "../integrations/sap/loan-sanction.mjs";
import { customerStore } from "../config.mjs";
import { notifyRequestApproved, notifyRequestRejected } from "../integrations/notifications.mjs";
import { sapCustomerRequestCommand } from "./customer-request-sap.controller.mjs";
import { audit, command, migrate } from "../services/index.mjs";

/* One audit row, in its own short transaction, for events that happen outside command():
   a live SAP attempt that failed, and a SAP customer that exists while the local approval
   did not commit. The snapshot is deliberately NOT migrated — this path only appends a row
   and must not persist a migration (and its customer-code allocation) as a side effect. */
function recordAudit(u, action, entity, detail) {
  inTransaction((s) => audit(s, u, action, entity, detail));
}

/* POST /api/command — { action, payload }. Runs one business command in a transaction. */
export async function runCommand({ req, res, user: u }) {
  const b = await readJsonBody(req);
  /* With SAP as the customer request store, these commands never touch the workspace database. */
  if (customerStore === "sap" && String(b.action).startsWith("customerRequest"))
    return sapCustomerRequestCommand({ req, res, user: u, body: b });
  /* The SAP call happens here, before the transaction opens: command() is
     synchronous and runs inside BEGIN IMMEDIATE, and holding a SQLite write
     transaction open across a network round trip would block every other writer.
     prepareCommand returns undefined for every action that does not talk to SAP,
     so this is a no-op for the request path other commands take. */
  /* The snapshot is migrated first. command() migrates inside the transaction, so an
     un-migrated read here would let prepareCommand judge a status the transaction is
     about to change — every pre-upgrade "Verified" customer would pass the check here,
     be created in SAP, then be promoted to "Ops approved" by migrate() and rejected.
     Migrating this throwaway parse has no persistence side effect: it is discarded. */
  let pre;
  try {
    pre = await prepareCommand(
      migrate(readWorkspace()),
      u,
      b.action,
      b.payload || {},
    );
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
          detail = `SAP 23A Interest Rate Instrument ${pre.facility.number} (company code ${pre.facility.companyCode}) and security deals ${(pre.securityDeals || []).map((d) => d.number).join(", ") || "none"} were created for application ${b.payload?.id || "unknown"} but the approval was not saved: ${e.message}`;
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
  /* A facility SAP created goes back with the result, so the screen can name it. */
  if (pre?.facility)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      facility: {
        number: pre.facility.number,
        companyCode: pre.facility.companyCode,
      },
      sanctionNo: pre.facility.number,
      message: `Successfully approved. Sanction No ${pre.facility.number} (SAP 23A Interest Rate Instrument, company code ${pre.facility.companyCode}).`,
    });
  /* An application saved or deleted in live mode names its SAP row. */
  if (pre?.lasSanction)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      srNo: pre.lasSanction.srNo,
      message:
        b.action === "proposalDelete"
          ? `Application deleted, with its SAP row ${pre.lasSanction.srNo} (company code ${pre.lasSanction.companyCode}).`
          : `Application saved. SAP serial number ${pre.lasSanction.srNo} (company code ${pre.lasSanction.companyCode}).`,
    });
  /* A drawdown approved in live mode names its TRM deal. */
  if (pre?.instrument)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      transactionNo: pre.instrument.number,
      message: `Drawdown approved. Interest Rate Instrument ${pre.instrument.number} created in SAP (company code ${pre.instrument.companyCode}), ${pre.instrument.frequency} interest.`,
    });
  /* A drawdown decision in live mode says what SAP's row now holds. */
  if (pre?.lasDrawdownStatus)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      message: `Drawdown ${pre.lasDrawdownStatus.srNo} ${b.payload?.decision === "Approve" ? "approved" : "rejected"}${pre.lasDrawdownStatus.status ? `; SAP status ${pre.lasDrawdownStatus.status}` : ""}.`,
    });
  /* A drawdown request in live mode names SAP's number for it. */
  if (pre?.lasDrawdown)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      srNo: pre.lasDrawdown.srNo,
      message: `Drawdown created. Drawdown No: ${pre.lasDrawdown.srNo} (company code ${pre.lasDrawdown.companyCode}).`,
    });
  /* A collateral master write names the security class SAP numbered or changed. */
  if (pre?.record)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      securityClass: pre.record.securityClass,
      message: pre.message,
    });
  return sendJson(res, 200, { ok: true, ...result });
}

const SYNCED_ACTIONS = new Set(["proposalAdvance", "proposalReject", "proposalReverse", "proposalResubmit"]);
async function syncAfterCommit(u, b) {
  if (!SYNCED_ACTIONS.has(b.action) || effectiveSapMode() !== "live") return {};
  const id = b.payload?.id;
  const p = readWorkspace().proposals.find((x) => x.id === id);
  if (!p?.sapSrNo) return {};
  try {
    await syncApplicationSanction(p, sapLasSanctionService());
    recordAudit(u, "SAP_LAS_SANCTION_UPDATED", id, `Serial number ${p.sapSrNo} in company code ${p.companyCode} updated in SAP`);
    return {};
  } catch (e) {
    const warning = `Saved in LAS, but SAP's copy of the application (serial number ${p.sapSrNo}) was not updated: ${e.message}`;
    console.error(`SAP_LAS_SANCTION_SYNC_FAILED application=${id}: ${e.message}`);
    try {
      recordAudit(u, "SAP_LAS_SANCTION_SYNC_FAILED", id, warning);
    } catch (auditError) {
      console.error("Could not record SAP_LAS_SANCTION_SYNC_FAILED:", auditError?.message || String(auditError));
    }
    return { warning };
  }
}
