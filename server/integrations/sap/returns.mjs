/*
 * Field-wise returns in SAP, one table set for every review (no-database plan, 2026-11-27): ZFS_SD_LASRETURN (service "lasReturn"),
 * entity LasReturn (T024, one round of a return: key entity_type + entity_key + round_no) with its items LasReturnItem (T025, the
 * composition `_Items`: ... + item_no). Properties are the table columns, snake_case; round_no and item_no are strings like "001".
 * A loan application is entity_type LOAN_APP, entity_key "<companyCode>/<srNo>"; the other types are in the plan's section 5.2.
 *
 *   readRounds(service, type, key)         the rounds of an entity, oldest first
 *   openRound(service, type, key)          the round that is open (status 01, 02 or 05), or null
 *   readItems(service, type, key, round)   the flagged fields of a round
 *   createReturn(service, input)           a new round with its items (deep create: SAP numbers the round and the items, counts them,
 *                                          sets the status and the customer's portal status, and refuses a second open round)
 *   resubmitReturn / withdrawReturn        the bound actions of a round (no parameters)
 *
 * Status values: 02 with the customer, 05 with an internal role, 03 resubmitted, 06 withdrawn. Every item needs a remark (the plan's
 * free-text reason). SAP's events: return.created and return.withdrawn go to the portal, return.resubmitted to LAS.
 * deps.mode "flat" is the older way, before the composition was live: header, then each item, round_no sent by the caller (max + 1),
 * a refused item taking the written rows back out. Kept as a fallback.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readAll } from "./security-class.mjs";

export const RETURN_SET = "LasReturn";
export const ITEM_SET = "LasReturnItem";
export const RETURN_STATUS = { withCustomer: "02", withInternal: "05", resubmitted: "03", withdrawn: "06" };
export const OPEN_STATUSES = ["01", "02", "05"];

const quote = (v) => String(v ?? "").replace(/'/g, "''");
const pad = (n, width = 3) => String(n).padStart(width, "0");
const ok = (res) => res.status >= 200 && res.status < 300;
const cut = (v, max) => String(v ?? "").trim().slice(0, max);

export const roundPath = (type, key, round) => `${RETURN_SET}(entity_type='${quote(type)}',entity_key='${quote(key)}',round_no='${pad(round)}')`;
export const itemPath = (type, key, round, item) =>
  `${ITEM_SET}(entity_type='${quote(type)}',entity_key='${quote(key)}',round_no='${pad(round)}',item_no='${pad(item)}')`;
const forEntity = (type, key) => `$filter=${encodeURIComponent(`entity_type eq '${quote(type)}' and entity_key eq '${quote(key)}'`)}`;

/* SAP's refusal in words; SAP's own codes for the two rules it enforces become the statuses they mean. */
function refused(what, res) {
  const why = odataErrorMessage(res.body, `HTTP ${res.status}.`);
  if (res.status === 502) return new DomainError(`SAP could not be reached, so ${what}: ${why}`, 503);
  if (/ROUND_OPEN/.test(why)) return new DomainError(`That record already has an open return: ${why}`, 409);
  if (/MISSING_REQUIRED/.test(why)) return new DomainError(`The return is incomplete: ${why}`, 400);
  if (/UNANSWERED_ITEMS|ROUND_CLOSED|STALE_VERSION/.test(why)) return new DomainError(`SAP refused ${what}: ${why}`, 409);
  return new DomainError(`SAP refused ${what}: ${why}`, 502);
}

export async function readRounds(service, type, key, deps = {}) {
  const rows = await (deps.readAll || readAll)(service, RETURN_SET, forEntity(type, key), "returns of the record");
  return rows.sort((a, b) => String(a.round_no).localeCompare(String(b.round_no)));
}

export async function openRound(service, type, key, deps = {}) {
  return (await readRounds(service, type, key, deps)).find((r) => OPEN_STATUSES.includes(String(r.status))) || null;
}

export async function readItems(service, type, key, round, deps = {}) {
  const filter = `$filter=${encodeURIComponent(`entity_type eq '${quote(type)}' and entity_key eq '${quote(key)}' and round_no eq '${pad(round)}'`)}`;
  const rows = await (deps.readAll || readAll)(service, ITEM_SET, filter, "flagged fields of a return");
  return rows.sort((a, b) => String(a.item_no).localeCompare(String(b.item_no)));
}

/* The caller's input, checked and cut to SAP's lengths: { type, key, overall, items }. */
function checked(input) {
  const type = cut(input.entityType, 30);
  const key = cut(input.entityKey, 60);
  if (!type || !key) throw new DomainError("A return needs the record's type and key.", 400);
  const items = input.items || [];
  const overall = cut(input.overallRemark, 1000);
  if (!items.length && !overall) throw new DomainError("A return needs a remark or at least one flagged field.", 400);
  const seen = new Set();
  for (const i of items) {
    if (!cut(i.fieldKey, 40)) throw new DomainError("A flagged field has no key.", 400);
    if (seen.has(i.fieldKey)) throw new DomainError(`${i.fieldLabel || i.fieldKey} is flagged twice.`, 400);
    seen.add(i.fieldKey);
    if (!cut(i.remark, 255)) throw new DomainError(`Say what to correct in ${i.fieldLabel || i.fieldKey}: every flagged field needs a remark.`, 400);
  }
  return { type, key, overall, items };
}
const itemBody = (i) => ({
  field_key: cut(i.fieldKey, 40),
  field_label: cut(i.fieldLabel, 100),
  field_group: cut(i.fieldGroup, 30),
  remark: cut(i.remark, 255),
  value_shown: cut(i.valueShown, 255),
  fixed: false,
  confirmed_unchanged: false,
});

/*
 * input: { entityType, entityKey, fromRole (MAKER|CHECKER), toRole (MAKER|CHECKER|CUSTOMER), byUser, entityRound?, overallRemark?,
 *          items: [{ fieldKey, fieldLabel, fieldGroup?, remark, valueShown? }] }
 * Resolves { entityType, entityKey, roundNo (a number), status, items: [item_no, ...] }. 409 while a round is open, 400 for no remark or
 * no field.
 */
export async function createReturn(service, input, deps = {}) {
  const request = deps.request || sapRequest;
  const { type, key, overall, items } = checked(input);
  const at = (deps.now || (() => new Date().toISOString()))();
  const header = {
    entity_type: type,
    entity_key: key,
    returned_from_role: cut(input.fromRole, 10),
    returned_to_role: cut(input.toRole, 10),
    returned_by_user: cut(input.byUser, 100),
    returned_at: at,
    entity_round: Number(input.entityRound) || 0,
    overall_remark: overall,
  };
  if (deps.mode === "flat") return createFlat(service, request, { type, key, items, header, toRole: input.toRole, at, deps });

  // Deep create: SAP assigns round_no and item_no, counts the items, sets the status and refuses a second open round.
  const res = await request(service, "POST", RETURN_SET, "", { ...header, _Items: items.map(itemBody) });
  if (!ok(res)) throw refused(`the return of ${type} ${key}`, res);
  const body = res.body && typeof res.body === "object" ? res.body : {};
  const sent = Array.isArray(body._Items) ? body._Items : [];
  return {
    entityType: type,
    entityKey: key,
    roundNo: Number(body.round_no) || 0,
    status: String(body.status || (input.toRole === "CUSTOMER" ? RETURN_STATUS.withCustomer : RETURN_STATUS.withInternal)),
    items: sent.length ? sent.map((i) => Number(i.item_no)) : items.map((_, n) => n + 1),
  };
}

/* The round's bound actions: resubmit (open round to 03; refused with UNANSWERED_ITEMS while an item is neither fixed nor confirmed)
   and withdraw (to 06). Both read the round for its ETag first. */
async function act(service, action, type, key, round, deps) {
  const request = deps.request || sapRequest;
  const path = roundPath(type, key, round);
  const held = await request(service, "GET", path);
  if (held.status === 404) throw new DomainError(`${type} ${key} has no return round ${Number(round)}.`, 404);
  if (!ok(held)) throw refused(`the return round ${Number(round)} of ${type} ${key}`, held);
  const res = await request(service, "POST", `${path}/SAP__self.${action}`, "", {}, { "If-Match": held.body?.["@odata.etag"] || "*" });
  if (!ok(res)) throw refused(`the ${action} of round ${Number(round)} of ${type} ${key}`, res);
  return res.body && typeof res.body === "object" ? res.body : {};
}
export const resubmitReturn = (service, type, key, round, deps = {}) => act(service, "resubmit", type, key, round, deps);
export const withdrawReturn = (service, type, key, round, deps = {}) => act(service, "withdraw", type, key, round, deps);

/* The fallback: header first, then each item; round_no and item_no are sent; a refused item takes the written rows back out. */
async function createFlat(service, request, { type, key, items, header, toRole, at, deps }) {
  const rounds = await readRounds(service, type, key, deps);
  const open = rounds.find((r) => OPEN_STATUSES.includes(String(r.status)));
  if (open) throw new DomainError(`${type} ${key} already has an open return (round ${Number(open.round_no)}).`, 409);
  const roundNo = (rounds.length ? Math.max(...rounds.map((r) => Number(r.round_no))) : 0) + 1;
  if (roundNo > 999) throw new DomainError("A record can have at most 999 returns.", 409);
  const status = toRole === "CUSTOMER" ? RETURN_STATUS.withCustomer : RETURN_STATUS.withInternal;
  const head = await request(service, "POST", RETURN_SET, "", { ...header, round_no: pad(roundNo), status, reply: "", sent_at: at, item_count: pad(items.length) });
  if (!ok(head)) throw refused(`the return of ${type} ${key}`, head);
  const written = [];
  const undo = async () => {
    for (const no of [...written].reverse()) await request(service, "DELETE", itemPath(type, key, roundNo, no), "", undefined, { "If-Match": "*" }).catch(() => {});
    await request(service, "DELETE", roundPath(type, key, roundNo), "", undefined, { "If-Match": head.body?.["@odata.etag"] || "*" }).catch(() => {});
  };
  for (const [index, i] of items.entries()) {
    const itemNo = index + 1;
    const res = await request(service, "POST", ITEM_SET, "", { entity_type: type, entity_key: key, round_no: pad(roundNo), item_no: pad(itemNo), ...itemBody(i) });
    if (!ok(res)) {
      await undo();
      throw refused(`the flagged field ${i.fieldLabel || i.fieldKey} (the return was taken back out)`, res);
    }
    written.push(itemNo);
  }
  return { entityType: type, entityKey: key, roundNo, status, items: written };
}
