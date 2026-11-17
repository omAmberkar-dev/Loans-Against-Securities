/*
 * The collateral of a Customer Onboarding portal customer (human, 2026-11-16: "Why are the
 * collateral details used for creating the sanction not shown in Onboarding? Keep both synced in
 * any condition."), for the journey (customer-journey.mjs). Nothing is kept: every figure is read
 * on the journey's own request, from the same rows the LAS screens use.
 *
 *   lines       each sanction's ZFS_LAS_WEB_T003 lines (LasSanction $expand=_Collateral, the read
 *               the journey already makes): the lines it holds and, on an approved sanction, the
 *               ones added and awaiting the checker (sap-workspace.mjs applicationFromSap). The
 *               name and ISIN from the collateral master (ZFS_LAS_WEB_T002 sets) when it can be
 *               read; else the security class
 *   pledge      from SAP alone (TPI is not called for the portal): a held line of an approved
 *               sanction is Pledged (the checker approves only what TPI shows pledged); a line
 *               added and awaiting the checker, or one of an application not yet decided, is
 *               Pending; anything else "" (unknown). LAS holds no release, so never Released
 *   summary     the approved sanctions' held lines (value, max loan) and limits; outstanding,
 *               shortfall and status from the collateral monitor's store (the daily shortfall
 *               run, collateral-monitor.mjs): its latest completed run's result for each loan
 *               and the loan's open event. Notified reads "Margin call", Pending "Shortfall",
 *               a covered loan "OK"
 *   requests    collateral added to an approved sanction and awaiting the checker (T003 lines
 *               with no purchase deal). LAS keeps no top-up or release request of its own
 *
 * A failure here never fails the journey: collateralAvailable is false and what could be read
 * is still given. Only the customer's own sanctions are passed in. Customer-safe: no remark, no
 * user, no SAP error text.
 */
import { LAS_STATUS, lasStatusLabel } from "../../src/utils/lasStatus.js";
import { readStore, storeFile } from "../workspace/collateral-monitoring-store.mjs";
import { EVENT_STATUS, statusOf } from "../services/collateral-monitoring.mjs";
import { sapService } from "./sap/customer.mjs";
import { LAS_SANCTION_SET, readLasSanctionRows } from "./sap/loan-sanction.mjs";
import { readAll, readCollateralMaster } from "./sap/security-class.mjs";

const text = (v) => String(v ?? "").trim();
const unpadded = (v) => text(v).replace(/^0+(?=\d)/, "");
const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? 0 : Number(v));
const paise = (v) => Math.round(num(v) * 100);
const sum = (values) => values.reduce((t, v) => t + paise(v), 0) / 100;
/* The workspace's stages (sap-workspace.mjs STAGE). */
const APPROVED_STAGE = 80,
  REJECTED_STAGE = 99;

export const PLEDGE = { pledged: "Pledged", pending: "Pending", released: "Released" };
export const MONITOR_STATUS = { ok: "OK", shortfall: "Shortfall", marginCall: "Margin call" };

/*
 * The sanction rows with their collateral lines. A refused $expand (SAP answering, the T003 half
 * failing) is read again without it, so the sanctions still show: their rows then carry no
 * _Collateral, which collateralRead() reports. SAP not reached fails as before.
 */
export async function readSanctionRowsWithCollateral(service) {
  try {
    return await readLasSanctionRows(service);
  } catch (e) {
    if (e.status === 503) throw e;
    console.error(`CUSTOMER_COLLATERAL_T003_FAILED ${e.message}`);
    return readAll(service, LAS_SANCTION_SET, "", "loan application list");
  }
}
/* Whether every one of these rows came with its T003 lines. */
export const collateralRead = (rows) => rows.every((r) => Array.isArray(r._Collateral));

/* The collateral master by security class (name, ISIN): an empty map when it cannot be read. */
async function masterByClass() {
  let service;
  try {
    service = sapService("trmSecClass");
  } catch {
    return new Map();
  }
  try {
    // No issuer names are needed: [] keeps it from reading the business partners.
    const rows = await readCollateralMaster(null, service, null, []);
    return new Map(rows.map((m) => [unpadded(m.securityClass), m]));
  } catch (e) {
    console.error(`CUSTOMER_COLLATERAL_MASTER_FAILED ${e.message}`);
    return new Map();
  }
}

function pledgeOf(p, pending) {
  if (p.stage === APPROVED_STAGE) return pending ? PLEDGE.pending : PLEDGE.pledged;
  if (p.stage === REJECTED_STAGE) return "";
  return PLEDGE.pending;
}

/* One T003 line (the workspace's) as the portal shows it. */
export function lineOf(l, p, { master = new Map(), pending = false } = {}) {
  const m = master.get(unpadded(l.securityClass));
  const cls = text(l.securityClass);
  return {
    lineNo: text(l.lineNo),
    security: text(m?.longName) || (text(l.name) !== cls ? text(l.name) : "") || cls,
    securityClass: cls,
    isin: text(l.isin) || text(m?.isin),
    quantity: num(l.quantity),
    unitValue: num(l.unitValue),
    value: num(l.value),
    ltvPct: num(l.ltvPercent),
    maxLoanAmount: num(l.maxLoanAmount),
    currency: p.currency || "INR",
    pledgeStatus: pledgeOf(p, pending),
    dealNo: text(l.transaction),
  };
}

/* A sanction's lines: those it holds, then those awaiting the checker. */
export const sanctionCollateral = (p, master) => [
  ...(p.collateralLines || []).map((l) => lineOf(l, p, { master })),
  ...(p.pendingCollateralLines || []).map((l) => lineOf(l, p, { master, pending: true })),
];

const monitorKey = (p) => `${text(p.companyCode).toUpperCase()}/${unpadded(p.sapSrNo)}`;
const RANK = { "": 0, [MONITOR_STATUS.ok]: 1, [MONITOR_STATUS.shortfall]: 2, [MONITOR_STATUS.marginCall]: 3 };

/* One loan as the monitor last saw it: { status, outstanding, shortfall, currentValue, asOf } or null. */
export function monitoredLoan(data, key) {
  const run = data.runs.find((r) => ["Completed", "Completed with failures"].includes(r.status) && (r.results || []).some((x) => x.loanKey === key));
  const result = run?.results.find((x) => x.loanKey === key);
  const open = data.events.find((e) => e.loanKey === key && !e.resolvedAt);
  if (!run && !open) return null;
  const state = open ? statusOf(open) : "";
  let status = "";
  if (state === EVENT_STATUS.notified) status = MONITOR_STATUS.marginCall;
  else if (state === EVENT_STATUS.pending) status = MONITOR_STATUS.shortfall;
  else if (!open && ["Sufficient", "Resolved"].includes(result?.outcome)) status = MONITOR_STATUS.ok;
  const valued = open && state !== EVENT_STATUS.failed;
  return {
    status,
    outstanding: (valued ? open.outstanding : result?.outstanding) ?? null,
    shortfall: (valued ? open.shortfall : result?.shortfall) ?? null,
    currentValue: valued ? open.currentValue ?? null : null,
    asOf: (valued ? open.valuationDate || open.monitoringDate : run?.dateKey) || null,
  };
}

/*
 * The journey's collateral: { collateralOf(p) → lines, collateralSummary, collateralAvailable,
 * collateralRequests }. `proposals`: the customer's own (the workspace's); `read`: whether their
 * T003 lines were read. `deps.store` reads the monitor's store (tests), `deps.master` the master.
 */
export async function customerCollateral(proposals, { read = true } = {}, deps = {}) {
  let available = read;
  const master = await (deps.master || masterByClass)().catch(() => new Map());
  let data = null;
  try {
    data = (deps.store || (() => readStore(storeFile())))();
  } catch (e) {
    console.error(`CUSTOMER_COLLATERAL_MONITOR_FAILED ${e.message}`);
    available = false;
  }
  const lines = new Map(proposals.map((p) => [p.id, sanctionCollateral(p, master)]));
  const approved = proposals.filter((p) => p.stage === APPROVED_STAGE);
  const held = approved.flatMap((p) => lines.get(p.id).filter((l) => l.pledgeStatus === PLEDGE.pledged));
  const monitored = data ? approved.map((p) => monitoredLoan(data, monitorKey(p))).filter(Boolean) : [];
  const known = (k) => monitored.filter((m) => m[k] != null);
  const outstanding = known("outstanding").length ? sum(known("outstanding").map((m) => m.outstanding)) : null;
  const current = monitored.length && monitored.every((m) => m.currentValue != null && m.outstanding != null) ? sum(monitored.map((m) => m.currentValue)) : null;
  const status = monitored.map((m) => m.status).reduce((a, b) => (RANK[b] > RANK[a] ? b : a), "");
  const asOf = monitored.map((m) => m.asOf).filter(Boolean).sort().at(-1) || null;
  const collateralSummary = {
    currency: approved[0]?.currency || proposals[0]?.currency || "INR",
    totalValue: sum(held.map((l) => l.value)),
    eligibleLoanAmount: sum(held.map((l) => l.maxLoanAmount)),
    sanctionedAmount: sum(approved.map((p) => p.sanction)),
    outstanding,
    ltvPct: current ? Math.round((outstanding / current) * 10000) / 100 : null,
    status,
    shortfallAmount: known("shortfall").length ? sum(known("shortfall").map((m) => m.shortfall)) : null,
    asOf,
  };
  const collateralRequests = approved
    .filter((p) => (p.pendingCollateralLines || []).length)
    .map((p) => ({
      id: `${text(p.companyCode)}-${text(p.sapSrNo)}-addition`,
      type: "Addition",
      sanctionNo: p.sanctionNo || "",
      status: lasStatusLabel(LAS_STATUS.pending),
      // T003 keeps no date of its own for a line LAS can read.
      createdAt: "",
      lines: lines.get(p.id).filter((l) => l.pledgeStatus === PLEDGE.pending),
    }));
  return { collateralOf: (p) => lines.get(p.id) || [], collateralSummary, collateralAvailable: available, collateralRequests };
}

/* The keys when nothing could be read (or there is no customer yet). */
export const NO_COLLATERAL = (available = true) => ({
  collateralSummary: { currency: "INR", totalValue: 0, eligibleLoanAmount: 0, sanctionedAmount: 0, outstanding: null, ltvPct: null, status: "", shortfallAmount: null, asOf: null },
  collateralAvailable: available,
  collateralRequests: [],
});
