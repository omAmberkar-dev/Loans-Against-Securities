/*
 * Collateral pledging, as TPI holds it (human, 2026-11-03): the one place the screens and the
 * server read an application's pledging status from TPI's records. Plain data, safe in both
 * (the server imports it as it does lasStatus.js).
 *
 * The stage sits between the Sanction Maker and the Sanction Checker: the maker's save sends the
 * application's collateral to TPI (Save and Initiate Pledging); TPI pledges it; only then does the
 * checker see it. Approval happens in TPI, never in LAS, and a pledging approval never approves
 * the sanction. It is NOT the SAP sanction Status (ZDE_LAS_STATUS, lasStatus.js), and nothing of
 * it is written to SAP.
 *
 * TPI keeps a status PER COLLATERAL LINE, and pledging has only two: "01" Initiated and "02"
 * Pledged (human, 2026-11-03: there is no rejected status). Any other code is unexpected: it
 * reads as TPI's StatusDesc and never counts as pledged. The application's status follows from
 * its lines:
 *
 *   none         no TPI record for it                     "Not initiated" (the maker initiates)
 *   initiated    any line 01                              "Initiated"     amber
 *   pledged      every line 02                            "Pledged"       green
 *   other        an unexpected code, none 01              TPI's StatusDesc, not pledged
 *   changed      pledged, but the application's securities or quantities are no longer the
 *                ones TPI pledged (an Edit or Resubmit)  not pledged
 *   unavailable  TPI could not be read                    not pledged
 *
 * The key (human, 2026-11-03, decided): TPI requires a SanctionNo, but SAP's Sanction No exists
 * only after the checker's approval, so LAS sends the application's SAP SrNo (the T001 key the
 * screens show as Request Id) in SanctionNo, and matches a TPI record on CompanyCode + that SrNo,
 * compared without leading zeros.
 */
/* TPI's line statuses: 01 Initiated, 02 Pledged; 03 / 04 TPI's unpledging (its FS NSDL screen's Unpledge);
   05 Ownership Transferred (human, 2026-11-17): every share of the line moved to the lender by TPI's
   Transfer Ownership button (docs/TPI-PROMPT-OWNERSHIP-TRANSFER.md). */
export const PLEDGING_LINE = { initiated: "01", pledged: "02", transferred: "05" };

const text = (v) => String(v ?? "").trim();
const unpadded = (v) => text(v).replace(/^0+(?=\d)/, "");

/* "9990/42": an application's key in TPI (company code + SrNo) and a TPI record's alike. */
export const pledgingKey = (companyCode, no) => `${text(companyCode).toUpperCase()}/${unpadded(no)}`;
// Only an application SAP has numbered (its SrNo) can be in TPI: "" for one SAP does not hold.
export const keyOfApplication = (p) => (text(p?.sapSrNo) ? pledgingKey(p?.companyCode, p?.sapSrNo) : "");
export const keyOfRecord = (r) => pledgingKey(r?.companyCode, r?.sanctionNo);

/* TPI's records of one application (TPI may hold more than one under a key). */
export const recordsOf = (pledging, p) => {
  const key = keyOfApplication(p);
  return key ? (pledging?.records || []).filter((r) => keyOfRecord(r) === key) : [];
};

/* The securities and quantities, as a comparable text: the application's lines, or TPI's. */
const holding = (pairs) =>
  pairs
    .map(([security, quantity]) => `${unpadded(security)}=${Math.round(Number(quantity) * 1000) / 1000}`)
    .sort()
    .join(";");
// An approved sanction's added collateral awaiting the checker is pledged in TPI too (human, 2026-11-04).
export const collateralChanged = (p, lines) =>
  holding([...(p?.collateralLines || []), ...(p?.pendingCollateralLines || [])].map((l) => [l.securityClass || l.securityId, l.quantity])) !==
  holding(lines.map((l) => [l.security, l.quantity]));

/* The TPI line of each of the application's lines (held, then awaiting the checker): by LineNo
   (T003's line number) first, else by security and quantity; each TPI line used once. null when one
   of the application's lines has no TPI line. */
export function matchedLines(p, lines) {
  const left = [...lines];
  const qty = (v) => Math.round(Number(v) * 1000) / 1000;
  const out = [];
  for (const l of [...(p?.collateralLines || []), ...(p?.pendingCollateralLines || [])]) {
    const sec = unpadded(l.securityClass || l.securityId);
    let i = text(l.lineNo) ? left.findIndex((t) => text(t.lineNo) && unpadded(t.lineNo) === unpadded(l.lineNo)) : -1;
    if (i < 0) i = left.findIndex((t) => unpadded(t.security) === sec && qty(t.quantity) === qty(l.quantity));
    if (i < 0) return null;
    out.push(left.splice(i, 1)[0]);
  }
  return out;
}

const latest = (values) => values.filter(Boolean).sort().at(-1) || "";
const earliest = (values) => values.filter(Boolean).sort()[0] || "";

/* An application's pledging: { code, label, tone, lines, records, submittedAt, pledgedAt, incomplete }.
   `pledging` is what the server sends ({ records, truncated, error }). */
export function pledgingOf(p, pledging) {
  if (pledging?.error)
    return { code: "unavailable", label: "TPI not readable", tone: "grey", lines: [], records: [], message: pledging.error };
  const records = recordsOf(pledging, p);
  const lines = records.flatMap((r) => r.lines || []);
  const at = { lines, records, submittedAt: earliest(lines.map((l) => l.createdAt)) };
  if (!lines.length)
    // A truncated list may simply not reach it: said, not taken as proof there is none.
    return { code: "none", label: "Not initiated", tone: "grey", ...at, incomplete: !!pledging?.truncated };
  const codes = lines.map((l) => text(l.status));
  if (codes.includes(PLEDGING_LINE.initiated)) return { code: "initiated", label: "Initiated", tone: "amber", ...at };
  if (codes.every((c) => c === PLEDGING_LINE.pledged)) {
    if (collateralChanged(p, lines)) {
      /* Every line of the application is pledged and TPI holds more besides (an addition the
         checker rejected stays in TPI, which has no delete): "Extra pledged" (human, 2026-11-16),
         pledged as far as the application goes; `matched` its own lines. Otherwise changed. */
      const matched = matchedLines(p, lines);
      if (matched && matched.length < lines.length)
        return { code: "extra", label: "Extra pledged", tone: "green", ...at, matched, pledgedAt: latest(matched.map((l) => l.updatedAt || l.createdAt)) };
      return { code: "changed", label: "Collateral changed after pledging", tone: "red", ...at };
    }
    return { code: "pledged", label: "Pledged", tone: "green", ...at, pledgedAt: latest(lines.map((l) => l.updatedAt || l.createdAt)) };
  }
  const odd = lines.find((l) => ![PLEDGING_LINE.initiated, PLEDGING_LINE.pledged].includes(text(l.status)));
  return { code: "other", label: text(odd.statusDesc) || `TPI status ${text(odd.status) || "(blank)"}`, ...at };
}

// "Extra pledged" is pledged too: every line of the application is.
export const PLEDGED_CODES = new Set(["pledged", "extra"]);
export const isPledged = (p, pledging) => PLEDGED_CODES.has(pledgingOf(p, pledging).code);
/* A line's status as it reads: TPI's own words, else its code. */
export const lineStatusText = (l) =>
  text(l?.statusDesc) ||
  { [PLEDGING_LINE.initiated]: "Initiated", [PLEDGING_LINE.pledged]: "Pledged", [PLEDGING_LINE.transferred]: "Ownership Transferred" }[text(l?.status)] ||
  text(l?.status);
export const lineTone = (l) =>
  ({ [PLEDGING_LINE.initiated]: "amber", [PLEDGING_LINE.pledged]: "green", [PLEDGING_LINE.transferred]: "grey" })[text(l?.status)];

/*
 * Collateral added to approved sanctions (human, 2026-11-12: the Limit Monitoring e-mail's
 * Pledge Extra Collateral opens a tab of "all the extra pledged collaterals"). A sanction's own
 * pledge is sent once, all its lines together; an addition is sent later. So its TPI lines made
 * more than ADDED_AFTER_MS after its first are its additions, whether TPI keeps them in records
 * of their own or beside the first pledge (collateral-addition.controller.mjs). Each with where it
 * stands in SAP:
 *   awaiting   still a pending line (no purchase deal): the checker has not decided
 *   approved   one of the sanction's held lines
 *   removed    on neither: the checker rejected it (TPI has no delete, so its record stays)
 * A pending line TPI does not show (yet) is listed too. One row per line:
 *   { key, proposal, security, isin, quantity, unitValue, value, ltv, maxLoanAmount, tpiStatus,
 *     tpiStatusDesc, addedAt, state }
 */
export const ADDED_STATE = { awaiting: "Awaiting checker", approved: "Approved", removed: "Removed (rejected)" };
const ADDED_AFTER_MS = 5 * 60 * 1000;
const timeOf = (v) => {
  const t = Date.parse(text(v));
  return Number.isFinite(t) ? t : null;
};
export function addedCollateral(proposals = [], pledging) {
  const rows = [];
  for (const p of proposals) {
    if (!p?.sanctionNo && !(p?.pendingCollateralLines || []).length) continue;
    const tpiLines = recordsOf(pledging, p).flatMap((r) => r.lines || []);
    const start = timeOf(earliest(tpiLines.map((l) => l.createdAt)));
    const laterLines = tpiLines.filter((l) => start != null && timeOf(l.createdAt) != null && timeOf(l.createdAt) - start > ADDED_AFTER_MS);
    const pending = new Map((p.pendingCollateralLines || []).map((l) => [unpadded(l.securityClass), l]));
    const held = new Map((p.collateralLines || []).map((l) => [unpadded(l.securityClass || l.securityId), l]));
    const seen = new Set();
    for (const t of laterLines) {
        const sec = unpadded(t.security);
        /* By TPI's LineNo first (T003's line number, human 2026-11-16): the same security pledged
           again is a line of its own; a line without one by its security, as before. */
        const no = unpadded(t.lineNo);
        const pendingNo = no && (p.pendingCollateralLines || []).find((l) => unpadded(l.lineNo) === no);
        const heldNo = no && (p.collateralLines || []).find((l) => unpadded(l.lineNo) === no);
        const own = pendingNo || heldNo || pending.get(sec) || held.get(sec);
        const state = pendingNo ? "awaiting" : heldNo ? "approved" : pending.has(sec) ? "awaiting" : held.has(sec) ? "approved" : "removed";
        seen.add(sec);
        rows.push({
          key: `${p.id}/${t.id ?? sec}/${t.createdAt}`,
          proposal: p,
          security: sec,
          name: own?.name || sec,
          isin: t.isin || own?.isin || "",
          quantity: t.quantity ?? own?.quantity ?? null,
          unitValue: t.collateralValue ?? own?.unitValue ?? null,
          value: t.totalValue ?? own?.value ?? null,
          ltv: t.ltv ?? own?.ltvPercent ?? null,
          maxLoanAmount: t.maxLoanAmount ?? own?.maxLoanAmount ?? null,
          tpiStatus: text(t.status),
          tpiStatusDesc: text(t.statusDesc),
          addedAt: t.createdAt,
          state,
        });
      }
    for (const [sec, l] of pending)
      if (!seen.has(sec))
        rows.push({
          key: `${p.id}/${sec}/pending`,
          proposal: p,
          security: sec,
          name: l.name || sec,
          isin: l.isin || "",
          quantity: l.quantity ?? null,
          unitValue: l.unitValue ?? null,
          value: l.value ?? null,
          ltv: l.ltvPercent ?? null,
          maxLoanAmount: l.maxLoanAmount ?? null,
          tpiStatus: "",
          tpiStatusDesc: "",
          addedAt: "",
          state: "awaiting",
        });
  }
  return rows.sort((a, b) => (a.addedAt < b.addedAt ? 1 : a.addedAt > b.addedAt ? -1 : 0));
}
