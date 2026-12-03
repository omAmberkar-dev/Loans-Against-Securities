/*
 * The workflow of a drawdown a customer requested on the Customer Onboarding portal (human,
 * 2026-11-16). The drawdown itself is SAP's LasDrawdown row (ZFS_LAS_WEB_T004), raised by the same
 * drawdownRequest command as the maker's own; what SAP has no field for is kept here, as
 * portal-loan-origin-store.mjs and collateral-monitoring-store.mjs keep theirs:
 *
 *   file     data/portal-drawdowns.json (gitignored with data/); PORTAL_DRAWDOWN_STORE names another
 *   shape    { version: 1, drawdowns: { "<companyCode>-<SrNo>": { portalId, partner, sanctionId,
 *            sanctionNo, stage, round, submittedAt, terms, history: [{ at, by, action, remark, round }] } } }
 *            stage: "maker" (with the LAS maker), "checker" (verified and forwarded), "returned" (sent
 *            back to the customer with the maker's remark). Approved and rejected are SAP's Status.
 *   write    read, changed and written whole under <file>.lock: a temporary file beside it, flushed,
 *            then renamed over it (a rename OneDrive or an antivirus holds for a moment is tried again)
 *   read     a missing file is an empty store; one that cannot be parsed is refused, never replaced
 */
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import path from "node:path";
import { rootDir, sapPortalDrawdowns } from "../config.mjs";
import { sapService } from "../integrations/sap/customer.mjs";
import { readPortalDrawdownsFromSap, updatePortalDrawdownInSap } from "../integrations/sap/portal-drawdowns.mjs";
import { DomainError } from "../services/errors.mjs";

export const STORE_VERSION = 1;
export const portalDrawdownFile = () => process.env.PORTAL_DRAWDOWN_STORE || path.join(rootDir, "data", "portal-drawdowns.json");
/* The store's key, and the portal's id, of a LasDrawdown row; the workspace's id is "<companyCode>/<SrNo>". */
export const portalDrawdownKey = (companyCode, srNo) => `${String(companyCode ?? "").trim()}-${String(srNo ?? "").trim()}`;
export const keyOfRequestId = (id) => String(id ?? "").replace("/", "-");
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/* { "<companyCode>-<SrNo>": record } as on disk now. */
export function readPortalDrawdowns(file = portalDrawdownFile()) {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8")).drawdowns || {};
  } catch (e) {
    throw new DomainError(`The portal drawdown store ${file} could not be read (${e.message}). It was left as it is.`, 500);
  }
}

/* The lock, waited for a little (two saves at once queue); one older than a minute is a crashed save's. */
async function lock(file) {
  const held = `${file}.lock`;
  for (let attempt = 1; ; attempt++) {
    try {
      closeSync(openSync(held, "wx"));
      return () => rmSync(held, { force: true });
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      let since = Date.now();
      try {
        since = statSync(held).mtimeMs;
      } catch {
        // Released meanwhile.
      }
      if (Date.now() - since > 60000) rmSync(held, { force: true });
      else if (attempt >= 50) throw new DomainError("The portal drawdown store is busy. Try again.", 503);
      else await pause(100);
    }
  }
}

/* change(current record or undefined) → the new record; under the lock, so a check made in it holds. */
export async function updatePortalDrawdownFile(key, change, file = portalDrawdownFile()) {
  mkdirSync(path.dirname(file), { recursive: true });
  const release = await lock(file);
  try {
    const drawdowns = readPortalDrawdowns(file);
    const next = await change(drawdowns[key]);
    drawdowns[key] = next;
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    const fd = openSync(tmp, "w");
    try {
      writeSync(fd, JSON.stringify({ version: STORE_VERSION, drawdowns }, null, 2));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    for (let attempt = 1; ; attempt++) {
      try {
        renameSync(tmp, file);
        return next;
      } catch (e) {
        if (attempt >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) {
          rmSync(tmp, { force: true });
          throw new DomainError(`The portal drawdown store could not be saved (${e.code || e.message}).`, 500);
        }
        await pause(100 * attempt);
      }
    }
  } finally {
    release();
  }
}

/* What the integration uses: with LAS_SAP_STORES=on and LAS_SAP_PORTAL_DRAWDOWNS=on the workflow is on the drawdown's own T004 row (integrations/sap/portal-drawdowns.mjs), else
   the file above. loadPortalDrawdowns gives { "<companyCode>-<SrNo>": record }; updatePortalDrawdown(key, change) saves what change returns. */
export const loadPortalDrawdowns = async () => (sapPortalDrawdowns() ? readPortalDrawdownsFromSap(sapService("lasDrawdown")) : readPortalDrawdowns());
export const updatePortalDrawdown = async (key, change, file) =>
  sapPortalDrawdowns() ? updatePortalDrawdownInSap(sapService("lasDrawdown"), key, change) : updatePortalDrawdownFile(key, change, file);
