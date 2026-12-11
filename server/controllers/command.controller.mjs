import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import {
  prepareCommand,
  sapLasSanctionService,
  sapService,
} from "../integrations/sap/customer.mjs";
import { kickClosureProcessor } from "../integrations/closure-processor.mjs";
import { agreementNotice, customerMail, invoiceNotice, mailAgreementOffered, mailDrawdownApproved, mailInvoicePosted, mailNote, mailSanctionApproved } from "../integrations/approval-mail.mjs";
import { agreementFlowOn } from "../integrations/sap/sanction-agreement.mjs";
import { notifyAgreementSent } from "../integrations/portal-agreement-sync.mjs";
import { statusPropertyOf } from "../integrations/sap/drawdown.mjs";
import { remarksPropertyOf, syncApplicationSanction } from "../integrations/sap/loan-sanction.mjs";
import { sapCustomerRequestCommand } from "./customer-request-sap.controller.mjs";
import { checkPledgedForChecker, initiateAfterSave, initiateAfterSignature, initiationOutcome, pledgingPreflight } from "./pledging.controller.mjs";
import { ADDITION_ACTIONS, prepareCollateralAddition } from "./collateral-addition.controller.mjs";
import { portalDrawdownRefusal } from "../integrations/portal-drawdown-guard.mjs";
import { announceCommand } from "../integrations/portal-events.mjs";
import { loanPaidNotice } from "../integrations/event-notices.mjs";
import { tellCustomer } from "../integrations/portal-tell.mjs";
import { assertLoanNotWithCustomer } from "../integrations/portal-loan-guard.mjs";
import { DomainError, can, command } from "../services/index.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";
import { invalidateWorkspace } from "../workspace/workspace-cache.mjs";
import { markSentToChecker } from "../services/sent-to-checker.mjs";
import { documentsText } from "../integrations/sap/disbursement.mjs";
import { lasDeals, postPrepaymentInvoice } from "../integrations/sap/invoice-report.mjs";
import { invoiceServices } from "./sap-posting.controller.mjs";
import { after as pushbackAfter, before as pushbackBefore } from "../integrations/pushback-commands.mjs";

/* What the Approve's disbursement did, for its message (integrations/sap/disbursement.mjs). */
const disbursedText = (i) => {
  const d = i.disbursement;
  if (i.disburseError) return `Not disbursed: ${i.disburseError} LAS tries again automatically.`;
  if (!d) return "";
  if (d.notDue) return `Disbursement due on ${d.dueDate}: LAS posts it automatically that day.`;
  if (d.already) return "Already disbursed.";
  return `Disbursed: ${documentsText(d.documents) ? `FI document ${documentsText(d.documents)}` : "posted"} (TBB1, due ${d.dueDate}).`;
};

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
  // The maker's edit of a pending application: the same SAP row, still Status 01.
  "proposalEdit",
  // The checker's Reject and Return: the row's Status 03 / 04 (loan-sanction.mjs).
  "proposalReject",
  "proposalReverse",
  "proposalDelete",
  // The agreement flow (src/utils/sanctionAgreement.js): T015 and T001 (sap/sanction-agreement.mjs).
  "agreementWithdraw",
  "agreementSignedUpload",
  // Collateral added to an approved sanction: T003, TPI, the checker's deals (collateral-addition.controller.mjs).
  "collateralAddition",
  "collateralAdditionDecide",
  "drawdownRequest",
  "requestDecide",
  "drawdownResubmit",
  // The maker's edit of a pending drawdown: the same SAP row, still Status 01 (drawdown.mjs editDrawdownRow).
  "drawdownEdit",
  "collateralMasterCreate",
  "collateralMasterUpdate",
  "collateralMasterDelete",
  // Receipts: ZFS_LAS_WEB_T007 (receipt.mjs); their allocation against the dues'
  // flows: ZFS_LAS_WEB_T008 (allocation.mjs).
  "receiptSubmit",
  "receiptApprove",
  "receiptReject",
  "receiptReturn",
  "receiptResubmit",
  "allocationPost",
  // Prepayment: the maker's request in ZFS_LAS_WEB_T014, the checker's decision; the
  // approval posts 1108 MainFlows and reduces the receipts' ZbAmt (prepayment.mjs).
  "prepaymentSubmit",
  "prepaymentApprove",
  "prepaymentReject",
  "prepaymentPushBack",
  "prepaymentResubmit",
  // Loan closure: the maker's request and the checker's decision, in SAP's closure table (loan-closure.mjs).
  "closureInitiate",
  "closureDecide",
  // The maker's resubmission of a closure the checker pushed back (Status 04 -> 01).
  "closureResubmit",
]);
/* Actions SAP cannot hold yet, by what it lacks (human, 2026-10-14: wait for SAP). Reject
   and Return left it on 2026-10-15: SAP keeps their Status, and their remarks once
   ZFS_LAS_WEB_T001 has a field (lasSanction.defaults.RemarksProperty). */
const WAITING_FOR_SAP = {};
function refusal(s, b, u) {
  if (WAITING_FOR_SAP[b.action]) return WAITING_FOR_SAP[b.action];
  if (!SAP_ACTIONS.has(b.action))
    return "Not available yet: LAS keeps no data of its own, and SAP has no service to keep this.";
  const payload = b.payload || {};
  // A drawdown's Reject is kept once LasDrawdown has a status (lasDrawdown.defaults.StatusProperty).
  if (b.action === "requestDecide" && payload.decision !== "Approve" && !statusPropertyOf(sapService("lasDrawdown")))
    return "Rejecting a drawdown is not available yet: SAP's LasDrawdown has no status field to record it.";
  // Once the checker has approved, nothing is returned to the maker or rejected (human, 2026-11-22).
  if (b.action === "agreementWithdraw")
    return "An approved application cannot be returned to the maker or rejected, so the agreement cannot be withdrawn.";
  if (b.action === "proposalAdvance") {
    const p = s.proposals.find((x) => x.id === payload.id);
    // SAP holds only the checker's sanction approval of a pending application (Status 01 → 02). The maker's
    // send to the checker (10 or 20 → 30) is local; the checker's Approve is taken at 30 only.
    if (payload.approve === true) {
      if (!can(u, "proposalApprove") || (p && p.stage !== 30))
        return "The checker approves an application at sanction approval (stage 30) only.";
    } else if (!can(u, "proposalSubmit") || (p && ![10, 20].includes(p.stage))) {
      return "Only the maker can send an application to the checker, from Application created or Credit assessment.";
    }
  }
  return "";
}

/* What an approval SAP did not finish already made there (security deals, the facility, a
   drawdown's TRM deal), by application or drawdown id: kept in this process's memory so
   the next Approve reuses it instead of making it twice (facility.mjs, irate.mjs). */
const unfinished = new Map();

/* The Notification Center's notice of a memo email (approval-mail.mjs customerMail): keyed by the
   journey's id of the sanction or drawdown (customer-journey.mjs rowId), which opens its document.
   One notice of type "memo" per approval email: it is the email and carries its memo. */
export const memoNotice = (kind, companyCode, srNo, extra) =>
  companyCode && srNo
    ? { type: "memo", source_key: `${kind}-approved:${companyCode}-${srNo}`, doc_kind: kind, doc_id: `${companyCode}-${srNo}`, ...extra }
    : null;

/* An approved prepayment posted to Finance and its invoice emailed: { posting?, email?, note?, warning? }. */
/* The maker's send of an application to the checker is recorded; the checker's approval, rejection or return clears it
   (services/sent-to-checker.mjs). SAP has no status for the send, so LAS keeps it. A failure is the maker's to see. */
async function recordSendOf(action, payload, u) {
  const id = payload?.id;
  if (!id) return;
  const sends = action === "proposalAdvance" && payload.approve !== true;
  const decides = (action === "proposalAdvance" && payload.approve === true) || action === "proposalReject" || action === "proposalReverse";
  if (!sends && !decides) return;
  try {
    await markSentToChecker(id, u.username, sends);
  } catch (e) {
    throw new DomainError(`The application was not sent to the checker: ${e.message}`, e.status || 500);
  }
  invalidateWorkspace();
}

async function billPrepayment(s, p, payload, by) {
  const companyCode = String(p.companyCode || String(payload.id || "").split("/")[0] || "").trim();
  let posting;
  try {
    posting = await postPrepaymentInvoice(s, { companyCode, deal: p.deal, flows: p.mainFlows }, invoiceServices());
  } catch (e) {
    console.error(`SAP_PREPAYMENT_INVOICE_FAILED ${companyCode}/${p.deal} prepayment ${p.prepaymentNo}: ${e.message}`);
    return { warning: `Prepayment ${p.prepaymentNo} is approved, but it was not posted to Finance or invoiced: ${e.message} Post it from Invoicing (Approve Finance).` };
  }
  if (!posting) return { note: "Its flows are already posted to Finance, so no invoice was sent again." };
  const numbers = [...posting.picked, ...posting.alsoDue].map((x) => x.invoiceNo).filter(Boolean);
  const deal = lasDeals(s, companyCode).get(posting.deal);
  if (!deal) return { posting, note: `Posted to Finance${numbers.length ? ` (Invoice No. ${numbers.join(", ")})` : ""}; deal ${posting.deal} is not a LAS drawdown, so no invoice was emailed.` };
  const email = await customerMail(() => mailInvoicePosted({ posting, deal }, { bp: sapService("bp") }), undefined, () => invoiceNotice({ posting, deal }, by));
  return {
    posting,
    email: { ...email, note: mailNote(email, "invoice PDF") },
    note: [`Posted to Finance${numbers.length ? ` (Invoice No. ${numbers.join(", ")})` : ""}.`, email.sent && mailNote(email, "invoice PDF")].filter(Boolean).join(" "),
  };
}

export async function runCommand({ req, res, user: u }) {
  const b = await readJsonBody(req);
  /* Customer requests are SAP's rows (ZFS_SD_LASWEB): their commands go there, never to a
     local store (customer-request-sap.controller.mjs). */
  if (String(b.action).startsWith("customerRequest")) return sapCustomerRequestCommand({ req, res, user: u, body: b });
  /* The grant is checked before anything else: prepareCommand below writes SAP (a sanction, a drawdown, a receipt)
     before command() runs its own check, so a user without the grant must be stopped here, not after the write. */
  if (!can(u, b.action)) throw new DomainError("Your role cannot perform this action.", 403);
  const payload = b.payload || {};
  const s = await loadWorkspace();
  const refused = refusal(s, b, u);
  if (refused) throw new DomainError(refused);
  /* Collateral pledging (human, 2026-11-03): the checker decides only an application TPI has
     pledged, read from TPI now, before anything is written (pledging.controller.mjs). Not in the
     agreement flow (human, 2026-11-17): there the pledge follows the customer's signature. */
  const agreementFlow = agreementFlowOn(sapLasSanctionService());
  if (!agreementFlow) await checkPledgedForChecker(s, b.action, payload);
  /* A drawdown requested through the portal (integrations/portal-drawdowns.mjs): the checker decides it only
     once the maker has forwarded it, and one returned to the customer is the customer's to correct. */
  const held = await portalDrawdownRefusal(b.action, payload);
  if (held) throw new DomainError(held, 409);
  // Save and Initiate Pledging: the TPI body is checked before SAP is written. Not in the agreement flow.
  if (agreementFlow && b.action === "proposalCreate" && payload.initiatePledging === true)
    throw new DomainError("Collateral is pledged once the customer has signed the agreement, not when the application is saved. Save it and send it to the checker.", 409);
  const pledge = b.action === "proposalCreate" && payload.initiatePledging === true;

  const kept = unfinished.get(payload.id);
  if (kept) {
    const p = s.proposals.find((x) => x.id === payload.id && !x.sanctionNo);
    if (p) p.sapApproval = kept;
    const r = s.requests.find((x) => x.id === payload.id && x.status === "Pending");
    if (r) r.sapInstrument = kept;
  }

  // A portal application with the customer for correction is not decided or advanced meanwhile (portal-loan-pushback.mjs).
  await assertLoanNotWithCustomer(b.action, payload);

  // A checker's pushback is logged in SAP's return tables first; undone if the status write below fails (pushback-commands.mjs).
  const undoPushback = await pushbackBefore(b.action, payload, u);
  let pre;
  try {
    pre = ADDITION_ACTIONS.has(b.action)
      ? await prepareCollateralAddition(s, u, b.action, payload)
      : await prepareCommand(s, u, b.action, payload, undefined, pledge ? { beforeSave: pledgingPreflight(s, u, payload) } : undefined);
  } catch (e) {
    console.error(`${e.audit || "SAP_COMMAND_FAILED"} ${b.action} ${payload.id || ""}: ${e.message}`);
    if (e.sapProgress) unfinished.set(payload.id, e.sapProgress);
    if (undoPushback) await undoPushback();
    throw e;
  }
  unfinished.delete(payload.id);
  // A maker's resubmission closes the checker's open pushback round.
  await pushbackAfter(b.action, payload);

  // The business rules on the workspace as SAP holds it; the change itself is not kept.
  const result = command(s, u, b.action, payload, pre) ?? {};
  // The maker's send to the checker, and the checker's decision on it, are kept by LAS (sent-to-checker.mjs, 2026-11-23).
  await recordSendOf(b.action, payload, u);
  /* A record the action created is known by SAP's key (company code / SrNo), the id the
     next read gives it; the id command() made up for it is never seen again. */
  if (b.action === "proposalCreate" && pre?.lasSanction) result.id = `${pre.lasSanction.companyCode}/${pre.lasSanction.srNo}`;
  if (b.action === "drawdownRequest" && pre?.lasDrawdown) result.id = `${pre.lasDrawdown.companyCode}/${pre.lasDrawdown.srNo}`;
  if (b.action === "receiptSubmit" && pre?.receipts) result.id = pre.receipts.map((k) => `${k.companyCode}/${k.srNo}`).join(", ");
  /* A receipt recorded, decided, corrected or allocated is told to the customer's portal at once
     (portal-events.mjs, 2026-11-19): in the background, kept and retried by the outbox, and never
     part of this command's outcome. */
  void announceCommand({ action: b.action, s, pre, payload, by: u.username });

  /* A resubmission sets the application's SAP row back to pending (Status 01); the
     checker's Reject sets it to 03 and Return to 04, with the remarks when SAP has a field
     for them. An approval updated the row itself (facility.mjs), and every other action
     wrote SAP already. The rules ran first (command), so SAP gets only a valid decision. */
  const DECIDED = { proposalResubmit: "resubmission", proposalEdit: "changes", proposalReject: "rejection", proposalReverse: "return to the maker" };
  if (DECIDED[b.action]) {
    const p = s.proposals.find((x) => x.id === payload.id);
    const service = sapLasSanctionService();
    try {
      await syncApplicationSanction(p, service);
    } catch (e) {
      console.error(`SAP_LAS_SANCTION_SYNC_FAILED ${b.action} application=${payload.id}: ${e.message}`);
      if (undoPushback) await undoPushback();
      throw new DomainError(`SAP did not take the ${DECIDED[b.action]} (Request Id ${p?.sapSrNo}): ${e.message}`, e.status || 502);
    }
    if (b.action === "proposalEdit")
      return sendJson(res, 200, {
        ok: true,
        ...result,
        srNo: p.sapSrNo,
        message: `Successfully updated — Request Id ${p.sapSrNo}`,
      });
    if (b.action !== "proposalResubmit") {
      const kept = remarksPropertyOf(service)
        ? "The remarks are kept with it."
        : "The remarks are not kept in SAP: ZFS_LAS_WEB_T001 has no field for them yet.";
      return sendJson(res, 200, {
        ok: true,
        ...result,
        message:
          b.action === "proposalReject"
            ? `Application rejected. SAP holds it as rejected (Status 03, Request Id ${p.sapSrNo}). ${kept}`
            : `Application returned to the maker. SAP holds it as returned (Status 04, Request Id ${p.sapSrNo}). ${kept}`,
      });
    }
  }

  /* Collateral added to an approved sanction, and the checker's decision on it. */
  if (ADDITION_ACTIONS.has(b.action)) {
    const p = s.proposals.find((x) => x.id === payload.id);
    const message =
      b.action === "collateralAddition"
        ? `Collateral added to Sanction No. ${p?.sanctionNo} and sent to TPI for pledging (Initiated). The checker approves it once TPI marks it Pledged.`
        : payload.decision === "Approve"
          ? `Added collateral approved — Sanction No. ${p?.sanctionNo}: purchase deal${pre.securityDeals?.length === 1 ? "" : "s"} ${(pre.securityDeals || []).map((d) => d.number).join(", ")}.`
          : `Added collateral rejected — removed from Sanction No. ${p?.sanctionNo} in SAP. TPI keeps its pledging record (TPI has no delete).`;
    return sendJson(res, 200, { ok: true, ...result, message });
  }
  /* The agreement flow: the checker's Approve offered the agreement (no facility yet). The customer
     is e-mailed it and, on the portal, told to sign it; neither undoes the approval. */
  if (pre?.agreementOffer) {
    const p = s.proposals.find((x) => x.id === payload.id);
    const offer = pre.agreementOffer;
    const email = await customerMail(
      () => mailAgreementOffered({ p, offer, file: pre.agreementFile }, { bp: sapService("bp") }),
      undefined,
      agreementNotice(p, offer, u.username),
    );
    // Contract v2: tell the portal an agreement is ready to sign (kept and retried until it answers; never undoes the approval).
    if (offer.portalCustomerId)
      await notifyAgreementSent({ customerId: offer.portalCustomerId, agreementId: offer.agreementId, version: offer.version, reissue: offer.reissue }).catch((e) =>
        console.error(`PORTAL_AGREEMENT_NOTICE_NOT_QUEUED ${offer.agreementId}: ${e.message}`),
      );
    else console.error(`PORTAL_AGREEMENT_NOTICE_SKIPPED ${offer.agreementId}: the customer has no PORTAL-<id> in SAP, so it is not a portal customer.`);
    return sendJson(res, 200, {
      ok: true,
      ...result,
      agreement: { agreementId: offer.agreementId, version: offer.version, expiresOn: offer.expiresOn },
      email: { ...email, note: mailNote(email, "Loan Agreement") },
      message: `Approved — the loan agreement is sent to the customer for signature (Request Id ${p?.sapSrNo}). The facility is created once the customer signs and TPI pledges the collateral.`,
    });
  }
  if (pre?.agreementWithdrawn)
    return sendJson(res, 200, { ok: true, ...result, message: "Agreement withdrawn. The application is back with the maker (Reversed)." });
  /* The maker recorded the customer's signed copy: pledging is initiated with TPI at once. A TPI
     failure is said, never folded into the success; LAS's job initiates it again (sanction-pipeline.mjs). */
  if (pre?.agreementSigned) {
    const p = s.proposals.find((x) => x.id === payload.id);
    const pledging = await initiateAfterSignature(p);
    const done = pre.agreementSigned.duplicate ? "This signed agreement was already recorded." : "Signed agreement saved.";
    return sendJson(res, 200, {
      ok: true,
      ...result,
      pledging,
      message: pledging.initiated ? `${done} Collateral pledging initiated with TPI.` : done,
      ...(!pledging.initiated && {
        warning: `TPI did not take the pledging request: ${pledging.error} LAS tries again automatically; you can also choose Initiate Pledging on the application.`,
      }),
    });
  }
  /* A facility SAP created goes back with the result, so the screen can name it. */
  /* An approval that went through in SAP emails the customer its memo (approval-mail.mjs);
     the email's outcome is told, never undoes the approval. */
  if (pre?.facility) {
    const p = s.proposals.find((x) => x.id === payload.id);
    const email = await customerMail(
      () =>
        mailSanctionApproved(
          { p, sanctionNo: pre.facility.number, productName: s.products?.find((x) => x.id === p?.productId)?.name || "", by: u.username },
          { bp: sapService("bp"), master: sapService("trmMaster") },
        ),
      undefined,
      memoNotice("sanction", p?.companyCode, p?.sapSrNo, { sanction_no: pre.facility.number, application_ref: `${p?.companyCode}-${p?.sapSrNo}`, sent_by: u.username }),
    );
    return sendJson(res, 200, {
      ok: true,
      ...result,
      facility: { number: pre.facility.number, companyCode: pre.facility.companyCode },
      sanctionNo: pre.facility.number,
      // The collateral lines not stamped with the Sanction No (facility.mjs stage 4): said, not failed.
      ...(pre.collateralWarning && { warning: pre.collateralWarning }),
      email: { ...email, note: mailNote(email, "Sanction Memo") },
      // Only the outcome and SAP's number (human, 2026-10-29); anything that went wrong
      // beside it is `warning` or the email's note, shown in red by the screen.
      message: `Successfully approved — Sanction No. ${pre.facility.number}`,
    });
  }
  /* Saved in SAP, then sent to TPI for pledging: a TPI failure is said plainly (warning), never
     folded into a success, and the save stands; the maker initiates again from the application. */
  if (pre?.lasSanction && pre.pledgingDraft) {
    const { srNo } = pre.lasSanction;
    const pledging = await initiateAfterSave(pre.lasSanction, pre.pledgingDraft);
    const outcome = pledging.initiated ? initiationOutcome(srNo, pledging) : null;
    return sendJson(res, 200, {
      ok: true,
      ...result,
      srNo,
      pledging,
      message: pledging.initiated
        ? `Successfully created — Request Id ${srNo}. ${outcome.message}`
        : `Saved in SAP — Request Id ${srNo}. Collateral pledging was NOT initiated.`,
      ...(pledging.initiated
        ? outcome.warning && { warning: outcome.warning }
        : {
            warning: `TPI did not take the pledging request: ${pledging.error} The application is saved in SAP (Request Id ${srNo}) but will not reach the Sanction Checker until its collateral is pledged. Open it and choose Initiate Pledging to try again.`,
          }),
    });
  }
  /* An application saved or deleted names its SAP row. */
  if (pre?.lasSanction)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      srNo: pre.lasSanction.srNo,
      message:
        b.action === "proposalDelete"
          ? `Application deleted, with its SAP row ${pre.lasSanction.srNo} (company code ${pre.lasSanction.companyCode}).`
          : `Successfully created — Request Id ${pre.lasSanction.srNo}`,
    });
  /* A drawdown approved names its TRM deal. */
  if (pre?.instrument) {
    const r = s.requests.find((x) => x.id === payload.id);
    const email = await customerMail(
      () =>
        mailDrawdownApproved(
          { r, p: s.proposals.find((x) => x.id === r?.proposalId), dealNo: pre.instrument.number, by: u.username },
          { bp: sapService("bp"), master: sapService("trmMaster") },
        ),
      undefined,
      memoNotice("drawdown", s.proposals.find((x) => x.id === r?.proposalId)?.companyCode, r?.sapSrNo, {
        drawdown_no: pre.instrument.number,
        sanction_no: String(s.proposals.find((x) => x.id === r?.proposalId)?.sanctionNo ?? "").trim(),
        application_ref: `${s.proposals.find((x) => x.id === r?.proposalId)?.companyCode}-${s.proposals.find((x) => x.id === r?.proposalId)?.sapSrNo}`,
        sent_by: u.username,
      }),
    );
    /* The fees the disbursement posted are invoiced automatically: the customer is emailed their
       invoice PDF too, with SAP's invoice number (human, 2026-11-09; disbursement.mjs). Its
       outcome is told, and never undoes the approval. */
    const d = pre.instrument.disbursement;
    const p = s.proposals.find((x) => x.id === r?.proposalId);
    // The loan amount was posted to Finance just now (not an earlier posting, not one still waiting for its due date): Payment of Loan,
    // told to the customer's Notification Center with its Loan Payment Advice (event-notices.mjs). The settler tells the later ones.
    if (d?.disbursed && !d.already && p)
      void tellCustomer(p.partner, loanPaidNotice({ companyCode: p.companyCode, srNo: r?.sapSrNo, dealNo: pre.instrument.number, sanctionNo: p.sanctionNo, amount: r?.amount, currency: p.currency, paidOn: d.dueDate, customerName: p.partnerDesc }, u.username));
    const feeInvoice = d?.feeInvoices?.length
      ? {
          posting: { companyCode: String(p?.companyCode ?? "").trim(), deal: pre.instrument.number, dueDate: d.dueDate, picked: d.feeInvoices, alsoDue: [] },
          deal: {
            deal: pre.instrument.number,
            sanctionNo: String(p?.sanctionNo ?? "").trim(),
            customer: String(p?.partner ?? "").trim().replace(/^0+(?=\d)/, ""),
            customerName: p?.partnerDesc || "",
            rate: r?.terms?.rate ?? null,
            applicationRef: p?.companyCode && p?.sapSrNo ? `${p.companyCode}-${p.sapSrNo}` : "",
          },
        }
      : null;
    const feeEmail = feeInvoice
      ? await customerMail(() => mailInvoicePosted(feeInvoice, { bp: sapService("bp") }), undefined, () => invoiceNotice(feeInvoice, u.username))
      : null;
    const feeNote = [
      feeEmail && mailNote(feeEmail, "fee invoice PDF"),
      d?.invoiceErrors?.length && `Fee invoice: ${d.invoiceErrors.join("; ")}.`,
    ].filter(Boolean).join(" ");
    return sendJson(res, 200, {
      ok: true,
      ...result,
      transactionNo: pre.instrument.number,
      email: { ...email, note: mailNote(email, "Drawdown Memo") },
      ...(feeEmail && { feeInvoiceEmail: { ...feeEmail, note: mailNote(feeEmail, "fee invoice PDF") } }),
      ...(feeNote && { feeInvoiceNote: feeNote }),
      ...(d?.feeInvoices?.length && { feeInvoices: d.feeInvoices.map((f) => ({ flowType: f.flowType, dueDate: f.dueDate, amount: f.amount, invoiceNo: f.invoiceNo })) }),
      message: `Successfully approved — Drawdown No. ${pre.instrument.number}`,
      // The deal's settlement and disbursement: a failure is a warning (red); the rest a note.
      ...(!pre.instrument.settled
        ? {
            warning: `Drawdown ${pre.instrument.number} is approved, but SAP did not settle it: ${pre.instrument.settleError || "SAP did not settle it."} Its flows stay blocked for posting until the deal is settled; LAS settles and disburses it automatically once SAP allows.`,
          }
        : pre.instrument.disburseError
          ? { warning: `Drawdown ${pre.instrument.number} is approved and settled. ${disbursedText(pre.instrument)}` }
          : { note: `Deal settled. ${disbursedText(pre.instrument)}`.trim() }),
    });
  }
  /* The checker's decision named as it was (human, 2026-11-03): a Reject or a Pushback was
     announced as "approved". */
  /* The checker's decision on a drawdown request, as SAP now holds it: the message says which. */
  if (pre?.lasDrawdownStatus) {
    const no = pre.lasDrawdownStatus.srNo;
    const said = {
      Approve: `Successfully approved — Drawdown Request No. ${no}`,
      Reject: `Drawdown Request No. ${no} rejected`,
      Pushback: `Drawdown Request No. ${no} returned to the maker for correction`,
    };
    return sendJson(res, 200, { ok: true, ...result, message: said[payload?.decision] || said.Approve });
  }
  /* The maker's edit of a pending drawdown: the same SAP row, still with the checker. */
  if (pre?.drawdownEdition)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      srNo: pre.drawdownEdition.srNo,
      message: `Successfully updated — Drawdown Request No. ${pre.drawdownEdition.srNo}`,
    });
  /* The maker's correction, back in SAP as Pending for the checker. */
  if (pre?.drawdownResubmission)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      srNo: pre.drawdownResubmission.srNo,
      message: `${
        { Approve: "Successfully resubmitted", Reject: "Rejected", Pushback: "Pushed back to the maker" }[payload.decision] || "Saved"
      } — Drawdown Request No. ${pre.drawdownResubmission.srNo}`,
    });
  /* A pushed-back drawdown corrected by the maker: Pending again, with the checker. */
  if (pre?.drawdownResubmission)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      message: `Successfully resubmitted — Drawdown Request No. ${pre.drawdownResubmission.srNo}`,
    });
  /* A drawdown request names SAP's number for it. */
  if (pre?.lasDrawdown)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      srNo: pre.lasDrawdown.srNo,
      message: `Successfully created — Drawdown Request No. ${pre.lasDrawdown.srNo}`,
    });
  /* Receipts name the numbers SAP gave them (ZFS_LAS03). */
  if (pre?.receipts)
    return sendJson(res, 200, {
      ok: true,
      ...result,
      receiptNos: pre.receipts.map((k) => k.srNo),
      message:
        `${pre.receipts.length} receipt${pre.receipts.length === 1 ? "" : "s"} submitted for approval. Receipt No. ${pre.receipts.map((k) => k.srNo).join(", ")}.` +
        // A sale's proceeds whose number SAP did not record on the sale (customer.mjs submitReceipts).
        (pre.saleLinkWarning ? ` But ${pre.saleLinkWarning}.` : ""),
    });
  /* An approval names the accounting document SAP posted for it. */
  if (pre?.receiptDecision) {
    const { srNo, document: doc } = pre.receiptDecision;
    // A sale's proceeds are allocated on approval (integrations/sap/customer.mjs allocateSaleProceeds).
    const a = pre.autoAllocation;
    const allocated = !a
      ? ""
      : a.status === "S"
        ? ` Sale proceeds allocated automatically: ${Number(a.allocated || 0).toFixed(2)}${a.allocationNo ? `, Allocation No. ${a.allocationNo}` : ""}; ${Number(a.remaining || 0).toFixed(2)} left on the receipt.`
        : ` The sale proceeds were not allocated automatically (${a.message}); allocate the receipt on the allocation screen.`;
    // The sale its proceeds settle (sap/sale-settlement.mjs), before the allocation.
    const st = pre.saleSettlement;
    const settled = !st
      ? ""
      : st.status === "S"
        ? ` ${st.message}`
        : ` Sale request ${st.saleReqNo ? String(st.saleReqNo).replace(/^0+(?=\d)/, "") + " " : ""}was not settled (${st.message}); Update from Depository on Sale of Securities settles it.`;
    return sendJson(res, 200, {
      ok: true,
      ...result,
      ...(doc && { documentNo: doc.number, fiscalYear: doc.fiscalYear }),
      ...(a && { allocationRun: { results: [a] } }),
      message:
        (doc
          ? `Receipt ${srNo} approved. Accounting document ${doc.number}${doc.fiscalYear ? ` (fiscal year ${doc.fiscalYear})` : ""}${doc.reused ? ", posted by an earlier attempt," : ""} is recorded on it.`
          : `Receipt ${srNo} ${b.action === "receiptApprove" ? "approved" : "rejected"}.`) +
        settled +
        allocated,
    });
  /* An allocation names, per receipt, the Allocation No. SAP gave it. */
  }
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
          ? `Allocation posted: ${total.toFixed(2)} from ${ok.length} receipt${ok.length === 1 ? "" : "s"}. Allocation No. ${ok.map((r) => r.allocationNo).join(", ")}.`
          : `Allocation partly posted: ${ok.length} of ${results.length} receipts, ${total.toFixed(2)} in all. See the result for what was not allocated.`,
    });
  }
  /* A prepayment names its request number and, once approved, the flows SAP posted. */
  if (pre?.prepayment) {
    const p = pre.prepayment;
    let message;
    if (pre.prepaymentAction === "prepaymentSubmit") message = `Prepayment ${p.prepaymentNo} submitted for approval.`;
    else if (pre.prepaymentAction === "prepaymentReject") message = `Prepayment ${p.prepaymentNo} rejected.`;
    else if (pre.prepaymentAction === "prepaymentPushBack") message = `Prepayment ${p.prepaymentNo} pushed back to the maker.`;
    else if (pre.prepaymentAction === "prepaymentResubmit") message = `Prepayment ${p.prepaymentNo} resubmitted for approval.`;
    else {
      const flows = p.mainFlows.map((m) => `${m.amount.toFixed(2)} on ${m.date}`).join(", ");
      const receipts = (p.receipts || []).map((r) => `${r.srNo} (${r.amount.toFixed(2)}, ${r.balanceAfter.toFixed(2)} left)`).join(", ");
      message = p.reused
        ? `Prepayment ${p.prepaymentNo} approved. Its flows were already on deal ${p.deal} from an earlier attempt (${flows}); only the approval was recorded.`
        : `Prepayment ${p.prepaymentNo} approved: ${Number(p.postedAmount).toFixed(2)} posted on deal ${p.deal} as ${p.mainFlows.length} flow${p.mainFlows.length === 1 ? "" : "s"} ${p.mainFlows[0]?.flowType || ""} (${flows}). Receipts used: ${receipts}.`;
    }
    if (pre.prepaymentAction !== "prepaymentApprove") return sendJson(res, 200, { ok: true, ...result, prepayment: p, message });
    /* Billed at once (human, 2026-11-12): the approved prepayment's flows posted to Finance and
       the customer emailed the invoice PDF, as Approve Finance on Invoicing does. Neither ever
       undoes the approval: what did not happen is told, and Invoicing can still post it. */
    const bill = await billPrepayment(s, p, payload, u.username);
    return sendJson(res, 200, {
      ok: true,
      ...result,
      prepayment: p,
      message: [message, bill.note].filter(Boolean).join(" "),
      ...(bill.posting && { invoicePosting: bill.posting }),
      ...(bill.email && { email: bill.email }),
      ...(bill.warning && { warning: bill.warning }),
    });
  }
  /* A closure names SAP's number for it, and the checker's decision says what it now is. */
  if (pre?.closureInitiated) {
    const p = s.proposals.find((x) => x.id === payload.id);
    return sendJson(res, 200, {
      ok: true,
      ...result,
      closureNo: pre.closureInitiated.closureNo,
      message: `Loan closure ${pre.closureInitiated.closureNo} started for Facility ${String(p?.sanctionNo ?? "").replace(/^0+/, "")}. It is with the checker for approval.`,
    });
  }
  if (pre?.closureDecision) {
    const { closureNo, decision } = pre.closureDecision;
    // The approved closure's steps start now, not at the next tick (closure-processor.mjs).
    if (decision === "Approve") kickClosureProcessor();
    const said = {
      Approve: `Loan closure ${closureNo} approved. Its steps now run on their own.`,
      Reject: `Loan closure ${closureNo} rejected.`,
      Pushback: `Loan closure ${closureNo} returned to the maker for correction.`,
    };
    return sendJson(res, 200, { ok: true, ...result, closureNo, message: said[decision] });
  }
  /* A collateral master write names the security class SAP numbered or changed. */
  if (pre?.record)
    return sendJson(res, 200, { ok: true, ...result, securityClass: pre.record.securityClass, message: pre.message });
  return sendJson(res, 200, { ok: true, ...result });
}
