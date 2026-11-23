/*
 * From the signed agreement to the facility (human, 2026-11-17: "after the pledge is pledged ... then
 * only the facility is created in sap and then only shown in the maker drawdown"). Runs on the LAS
 * server, without a user: at start, every SANCTION_PIPELINE_MS (default 2 minutes), and on an admin's
 * Run now. It goes through every ZFS_LAS_WEB_T001 row in the agreement stage (SancStage 10, 20, 30):
 *
 *   10  offered   past its last day (CheckerApprovedOn + AgreementDays): Status 03, SancStage 92
 *   20  signed    TPI holds no record: pledging initiated (again); every line Pledged: SancStage 30
 *                 with PledgedOn, and on to 30 in the same run
 *   30  pledged   the facility, exactly as the checker's Approve made it before this flow
 *                 (facility.mjs approveApplication: security deals, facility, fees, settlement, T001
 *                 Status 02 with the Sanction No and SancStage 40, T003), in the name of the checker
 *                 who approved it; then the customer's Sanction Memo e-mail and portal notice
 *
 * A failed facility keeps what SAP already made (sapProgress) and the next run resumes it, never
 * making anything twice. What failed, and how often, is in pipelineStatus() (GET
 * /api/sanction-pipeline) and the server log; nothing is retried faster than the run itself.
 * Off while SAP's T001 has no SancStage (agreementFlowOn), and when SANCTION_PIPELINE=off.
 */
import { command, localStamp } from "../services/index.mjs";
import { SANC_STAGE, agreementExpiry } from "../../src/utils/sanctionAgreement.js";
import { pledgingOf } from "../../src/utils/pledging.js";
import { readPledging } from "./tpi-pledging.mjs";
import { agreementServices, approvalServices, sapService } from "./sap/customer.mjs";
import { approveApplication } from "./sap/facility.mjs";
import { LAS_SANCTION_SET, stagePropertyOf } from "./sap/loan-sanction.mjs";
import { agreementDaysOf, agreementFlowOn, expireAgreement, markPledged } from "./sap/sanction-agreement.mjs";
import { readAll } from "./sap/security-class.mjs";
import { customerMail, mailNote, mailSanctionApproved } from "./approval-mail.mjs";
import { pledgeSuccessfulNotice } from "./event-notices.mjs";
import { tellCustomer } from "./portal-tell.mjs";
import { initiateAfterSignature } from "../controllers/pledging.controller.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";

const text = (v) => String(v ?? "").trim();
const unpad = (v) => text(v).replace(/^0+(?=\d)/, "");
const EVERY_MS = () => (Number(process.env.SANCTION_PIPELINE_MS) > 0 ? Number(process.env.SANCTION_PIPELINE_MS) : 120000);

/* What SAP already made for a facility that failed part-way, by application id (facility.mjs sapProgress). */
const unfinished = new Map();
/* The last run, and the applications that failed in it: { at, ran, steps[], failures{ id: { attempts, error, at } } }. */
const status = { at: "", running: false, steps: [], failures: {}, skipped: "" };
export const pipelineStatus = () => structuredClone(status);

function fail(id, step, error) {
  const before = status.failures[id];
  status.failures[id] = { step, attempts: (before?.attempts || 0) + 1, error: String(error).slice(0, 500), at: new Date().toISOString() };
  console.error(`SANCTION_PIPELINE_FAILED application=${id} step=${step} attempt=${status.failures[id].attempts}: ${error}`);
}
const done = (id, step, detail) => {
  delete status.failures[id];
  status.steps.push({ id, step, detail });
  console.log(`SANCTION_PIPELINE application=${id} ${step}${detail ? `: ${detail}` : ""}`);
};

/* The rows in the agreement stage (10, 20, 30), by SAP's own filter. */
async function rowsInAgreement(lasSanction, prop) {
  const filter = [SANC_STAGE.offered, SANC_STAGE.signed, SANC_STAGE.pledged].map((v) => `${prop} eq '${v}'`).join(" or ");
  return readAll(lasSanction, LAS_SANCTION_SET, `$filter=${encodeURIComponent(filter)}&$select=CompanyCode,SrNo,Status,${prop},CheckerApprovedBy,CheckerApprovedOn`, "applications in the agreement stage");
}

/* The facility of application `p` (SancStage 30), as the checker's Approve made it; then the e-mail. */
async function createFacilityFor(s, p) {
  const id = p.id;
  const kept = unfinished.get(id);
  if (kept) p.sapApproval = kept;
  const u = { username: p.checkerApprovedBy || "LAS-JOB", role: "checker" };
  const b = { id, approve: true, reference: "Facility after the signed agreement and the pledge" };
  let pre;
  try {
    pre = await approveApplication(s, u, b, approvalServices());
  } catch (e) {
    if (e.sapProgress) unfinished.set(id, e.sapProgress);
    throw e;
  }
  unfinished.delete(id);
  // The LAS rules once more on the result (the audit), as the command controller does; nothing is kept.
  command(s, u, "proposalAdvance", b, pre);
  const sanctionNo = pre.facility.number;
  const productName = s.products?.find((x) => x.id === p.productId)?.name || "";
  const email = await customerMail(
    () => mailSanctionApproved({ p, sanctionNo, productName }, { bp: sapService("bp"), master: sapService("trmMaster") }),
    undefined,
    p.companyCode && p.sapSrNo
      ? { type: "memo", source_key: `sanction-approved:${p.companyCode}-${p.sapSrNo}`, doc_kind: "sanction", doc_id: `${p.companyCode}-${p.sapSrNo}`, sanction_no: sanctionNo, application_ref: `${p.companyCode}-${p.sapSrNo}`, sent_by: u.username }
      : null,
  );
  return `Sanction No ${sanctionNo}${pre.collateralWarning ? ` (${pre.collateralWarning})` : ""}; ${mailNote(email, "Sanction Memo")}`;
}

/* One run over every application in the agreement stage. */
export async function runSanctionPipeline({ today = localStamp().date } = {}) {
  const lasSanction = sapService("lasSanction");
  if (!agreementFlowOn(lasSanction)) {
    status.skipped = "SAP's ZFS_LAS_WEB_T001 has no SancStage yet (lasSanction defaults.StageProperty)";
    return pipelineStatus();
  }
  if (status.running) return pipelineStatus();
  status.running = true;
  status.skipped = "";
  status.steps = [];
  try {
    const services = agreementServices();
    const prop = stagePropertyOf(lasSanction);
    const rows = await rowsInAgreement(lasSanction, prop);
    const days = agreementDaysOf(services.documents);

    // 10: offers past their last day.
    for (const r of rows.filter((x) => text(x[prop]) === SANC_STAGE.offered)) {
      const id = `${text(r.CompanyCode)}/${text(r.SrNo)}`;
      const expires = agreementExpiry(r.CheckerApprovedOn, days);
      if (!expires || today <= expires) continue;
      try {
        await expireAgreement({ companyCode: text(r.CompanyCode), sapSrNo: text(r.SrNo) }, services, expires);
        done(id, "expired", `not signed by ${expires}`);
      } catch (e) {
        fail(id, "expire", e.message);
      }
    }

    // 20 and 30: TPI and the facility need the whole application (lines, fees, partner).
    const working = rows.filter((x) => [SANC_STAGE.signed, SANC_STAGE.pledged].includes(text(x[prop])));
    if (working.length) {
      const s = await loadWorkspace();
      let list = null;
      try {
        list = await readPledging({ fresh: true });
      } catch (e) {
        console.error(`SANCTION_PIPELINE TPI could not be read: ${e.message}`);
      }
      for (const r of working) {
        const id = `${text(r.CompanyCode)}/${text(r.SrNo)}`;
        const p = s.proposals.find((x) => x.companyCode === text(r.CompanyCode) && unpad(x.sapSrNo) === unpad(r.SrNo));
        if (!p) {
          fail(id, "read", "SAP returned the row in the agreement stage, but the application could not be read with its collateral.");
          continue;
        }
        if (p.sancStage === SANC_STAGE.signed) {
          if (!list) continue;
          const v = pledgingOf(p, list);
          if (v.code === "none") {
            const r2 = await initiateAfterSignature(p);
            if (r2.initiated) done(id, "pledging initiated", "");
            else fail(id, "pledging", r2.error);
            continue;
          }
          if (v.code !== "pledged" && v.code !== "extra") continue; // TPI still pledging: next run.
          try {
            await markPledged(p, services, today);
            p.sancStage = SANC_STAGE.pledged;
            p.pledgedOn = today;
            done(id, "pledged", "");
            // Told to the customer's Notification Center with its Pledge Confirmation (event-notices.mjs); never part of the step.
            void tellCustomer(p.partner, pledgeSuccessfulNotice(p, "LAS"));
          } catch (e) {
            fail(id, "pledged", e.message);
            continue;
          }
        }
        if (p.sancStage === SANC_STAGE.pledged) {
          try {
            done(id, "facility created", await createFacilityFor(s, p));
          } catch (e) {
            fail(id, "facility", e.message);
          }
        }
      }
    }
  } catch (e) {
    console.error(`SANCTION_PIPELINE_RUN_FAILED: ${e.message}`);
    status.steps.push({ id: "", step: "run", detail: `failed: ${e.message}` });
  } finally {
    status.running = false;
    status.at = new Date().toISOString();
  }
  return pipelineStatus();
}

/* Starts the runs (at once, then every SANCTION_PIPELINE_MS); off with SANCTION_PIPELINE=off. */
export function startSanctionPipeline({ env = process.env, log = console } = {}) {
  if (String(env.SANCTION_PIPELINE || "").toLowerCase() === "off") return null;
  const run = () => runSanctionPipeline().catch((e) => log.error(`SANCTION_PIPELINE_RUN_FAILED: ${e.message}`));
  run();
  const timer = setInterval(run, EVERY_MS());
  timer.unref();
  log.log(`Sanction agreement pipeline: on, every ${Math.round(EVERY_MS() / 60000)} min (idle until SAP's T001 has SancStage)`);
  return () => clearInterval(timer);
}
