/*
 * The key individuals of a customer request (the partners, directors, co-parceners or trustees behind a firm,
 * company, HUF or trust): SAP is their only store (human, 2026-11-24). One row each of ZFS_LAS_WEB_T023 through the
 * OData V4 service ZFS_SD_LASKEYIND (service "lasKeyInd", entity set LasKeyIndividual), key RequestID (the T009
 * request) + RowNo (NUMC 2; SAP answers it without the leading zero, "1"). Built against the live $metadata and
 * tested on 2026-11-24; the spec is docs/abap/ZFS_LAS_WEB-key-individuals-and-holder.md.
 *
 *   listKeyIndividuals     the request's people, in the order entered
 *   replaceKeyIndividuals  makes SAP's list the given one: rows that exist are updated, new ones created, extra ones
 *                          deleted (in that order, so a refusal midway never loses a person)
 *
 * What is written: the PAN in capitals, the mobile as +91 and ten digits, the Aadhaar MASKED only (the full number never
 * reaches SAP), the address, and PanVerified (X) only for a PAN whose proof the backend checked (services/key-proof.mjs,
 * integrations/vendor-checks.mjs checkKeyIndividualProofs) or that SAP already held verified for the same PAN.
 * SAP does not stamp the rows: LAS writes CreatedBy/Date/Time and ChangedBy/Date/Time, as on the other LAS tables.
 * The rules are services/key-individuals-rules.mjs; this file only talks to SAP.
 */
import { DomainError, localStamp } from "../../services/index.mjs";
import { checkKeyIndividuals, maskAadhaar, normalizePan, roleOf } from "../../services/key-individuals-rules.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readAll } from "./security-class.mjs";

export const KEY_INDIVIDUAL_SET = "LasKeyIndividual";
const quote = (v) => String(v ?? "").replace(/'/g, "''");
const text = (v) => String(v ?? "").trim();
const keyPath = (requestId, rowNo) => `${KEY_INDIVIDUAL_SET}(RequestID='${quote(requestId)}',RowNo='${quote(rowNo)}')`;
const rowNoOf = (n) => String(n).padStart(2, "0");
const ok = (res) => res.status >= 200 && res.status < 300;

function refusal(res, what) {
  if (res.status === 502) return new DomainError(`SAP could not be reached, so the key individuals could not be ${what}. ${odataErrorMessage(res.body)}`, 503);
  return new DomainError(`SAP refused the key individuals (${what}): ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, 502);
}

/* A row of SAP as the screens and rules know a key individual. `verifiedPan` is the PAN SAP holds verified, else "": a
   row counts as verified only while that is still the PAN in the field. */
export function toKeyIndividual(r) {
  const verified = text(r.PanVerified) === "X";
  const at = verified && r.PanVerifiedDate ? `${r.PanVerifiedDate}T${text(r.PanVerifiedTime) || "00:00:00"}` : "";
  return {
    rowNo: Number(r.RowNo) || 0,
    sapRowNo: text(r.RowNo),
    etag: r["@odata.etag"] || "",
    pan: normalizePan(r.Pan),
    name: text(r.PersonName),
    aadhaar: text(r.Aadhaar),
    mobile: text(r.Mobile),
    address: {
      addressLine1: text(r.AddressLine1), addressLine2: text(r.AddressLine2), addressLine3: text(r.AddressLine3),
      district: text(r.District), city: text(r.City), state: text(r.StateName), pinCode: text(r.PinCode),
    },
    panVerified: verified,
    panVerifiedAt: at,
    verifiedPan: verified ? normalizePan(r.Pan) : "",
  };
}

export async function listKeyIndividuals(service, requestId) {
  const id = text(requestId);
  if (!/^[A-Za-z0-9]{1,10}$/.test(id)) throw new DomainError("Enter a valid customer request id.");
  const rows = await readAll(
    service,
    KEY_INDIVIDUAL_SET,
    `$filter=${encodeURIComponent(`RequestID eq '${quote(id)}'`)}&$orderby=RowNo`,
    "key individuals",
  );
  return rows.map(toKeyIndividual).sort((a, b) => a.rowNo - b.rowNo);
}

/* The write body of one row. `verifiedAt`: ISO time the PAN was verified, or "" (not verified). */
function body(row, verifiedAt, by, stamp) {
  const a = row.address;
  const when = verifiedAt ? new Date(verifiedAt) : null;
  const valid = when && !Number.isNaN(when.getTime());
  return {
    Pan: row.pan,
    PersonName: row.name,
    Aadhaar: row.aadhaar,
    Mobile: row.mobile,
    AddressLine1: a.addressLine1, AddressLine2: a.addressLine2, AddressLine3: a.addressLine3,
    District: a.district, City: a.city, StateName: a.state, PinCode: a.pinCode,
    PanVerified: valid ? "X" : "",
    // SAP refuses a null date or time: they are left out when not verified (the flag alone says so).
    ...(valid && { PanVerifiedDate: when.toISOString().slice(0, 10), PanVerifiedTime: when.toISOString().slice(11, 19) }),
    ChangedBy: by,
    ChangedDate: stamp.date,
    ChangedTime: stamp.time,
  };
}

/*
 * SAP's list for the request becomes `rows` (the screen's rows: { pan, aadhaar?, name, mobile, address, ... }).
 * `entityType`: the customer's legal entity type, which decides the role and whether there are any (none: the list is
 * forced empty). `verified`: { "<PAN>": time } for the PANs whose proof the backend checked. A row whose key
 * `aadhaar` is absent keeps the Aadhaar SAP already holds for that PAN; an empty one clears it. Returns SAP's list
 * after the write. A refusal names the person ("Director 2: ...") and nothing past it was written.
 */
export async function replaceKeyIndividuals(service, requestId, entityType, rows, { by = "LAS", verified = {} } = {}) {
  const id = text(requestId);
  if (!/^[A-Za-z0-9]{1,10}$/.test(id)) throw new DomainError("Enter a valid customer request id.");
  const checked = checkKeyIndividuals(entityType, rows);
  if (checked.problem) throw new DomainError(checked.problem, 400, { field: "keyIndividuals" });
  const existing = await listKeyIndividuals(service, id);
  const heldByPan = new Map(existing.map((e) => [e.pan, e]));
  const role = roleOf(entityType);
  const stamp = localStamp();
  const who = text(by).toUpperCase().slice(0, 12) || "LAS";
  const wanted = checked.rows.map((row, i) => {
    const sent = Array.isArray(rows) ? rows[i] : null;
    const held = heldByPan.get(row.pan);
    const aadhaar = sent && Object.hasOwn(sent, "aadhaar") ? maskAadhaar(sent.aadhaar) : held?.aadhaar || "";
    // Verified for this PAN: the backend checked its proof just now, or SAP already held it verified for the same PAN.
    const verifiedAt = verified[row.pan] || (held?.panVerified ? held.panVerifiedAt || new Date().toISOString() : "");
    return { row: { ...row, aadhaar }, verifiedAt };
  });
  const write = async (method, path, payload, headers, i) => {
    const res = await sapRequest(service, method, path, "", payload, headers);
    if (!ok(res)) {
      const e = refusal(res, "saved");
      throw new DomainError((role ? `${role.singular} ${i + 1}: ` : "") + e.message, e.status);
    }
  };
  // 1. rows that exist: updated (SAP's own ETag, so a change since it was read is refused, not overwritten).
  for (let i = 0; i < Math.min(existing.length, wanted.length); i++)
    await write("PATCH", keyPath(id, existing[i].sapRowNo), body(wanted[i].row, wanted[i].verifiedAt, who, stamp), { "if-match": existing[i].etag || "*" }, i);
  // 2. new rows: created, with the stamps SAP does not set.
  for (let i = existing.length; i < wanted.length; i++)
    await write(
      "POST",
      KEY_INDIVIDUAL_SET,
      { RequestID: id, RowNo: rowNoOf(i + 1), ...body(wanted[i].row, wanted[i].verifiedAt, who, stamp), CreatedBy: who, CreatedDate: stamp.date, CreatedTime: stamp.time },
      {},
      i,
    );
  // 3. extra rows: deleted last, so a refusal above never loses a person.
  for (let i = wanted.length; i < existing.length; i++) {
    const res = await sapRequest(service, "DELETE", keyPath(id, existing[i].sapRowNo), "", undefined, { "if-match": existing[i].etag || "*" });
    if (!ok(res) && res.status !== 404) throw refusal(res, "removed");
  }
  return listKeyIndividuals(service, id);
}
