/*
 * The documents checklist of a customer (docs/KEY-INDIVIDUALS-PLAN.md, Stages 5 and 6; the guide's B5 and A7): a pure function
 * of what the customer is, its key individuals and the documents it holds. The lists are configuration
 * (document-requirements.mjs). Shared by the screens and the server, so both place a document in the same group.
 *
 * Every document has a HOLDER: "" (the customer itself, banking and tax, and every document from before holders), "signatory",
 * or "ki:<PAN>" (one key individual). A document is told by its type and holder together, so the same type (a PAN card)
 * can stand once per person. The groups, in order: the entity's own, one per key individual, the signatory's (an Individual's
 * and a proprietor's own kit: id "individual", holder ""), banking and tax, the bank's field investigation, and "Other
 * Documents" for what fits nowhere, so nothing disappears.
 *
 * Counting: a file counts toward a group only for a holder the group accepts, so one PAN card never satisfies two people;
 * "" and "signatory" are one slot for the signatory's kit. LAS keeps no per-file approval, so a slot is Provided or Missing.
 * The checklist informs (the checker's popup, the maker's list): only the customer type's identity card still blocks a request.
 */
import {
  BANKING_ITEMS,
  ENTITY_DOCUMENTS,
  FIELD_INVESTIGATION_ITEMS,
  HOLDER_MAX,
  HOLDER_PATTERN,
  IDENTITY_KIT,
  UNMAPPED_NOTE,
  isKnownType,
  labelOfType,
} from "./document-requirements.mjs";
import { roleOf } from "./key-individuals-rules.mjs";

const text = (v) => String(v ?? "").trim();
const KIT_TYPES = [...IDENTITY_KIT.mandatory, ...new Set(IDENTITY_KIT.attributes.flatMap((a) => a.options))];

/* One group's definition: { id, kind, title, holder, accepts: [holders a file may carry], mode, items?, need?, kit? }. */
function groupsFor({ entityType, vendorType, keyIndividuals = [], gstRegistered = false, registered = false }) {
  const organization = text(vendorType) !== "Individual";
  const type = text(entityType);
  const entity = organization ? ENTITY_DOCUMENTS[type] : null;
  const role = organization ? roleOf(type) : null;
  const keep = (items) => items.filter((i) => !(i.conditional === "registered" && !registered) && !(i.conditional === "gstRegistered" && !gstRegistered));
  const groups = [];
  if (entity) groups.push({ id: "base", kind: "base", title: entity.title, holder: "", accepts: [""], mode: entity.mode, need: entity.need, items: keep(entity.items) });
  if (role)
    keyIndividuals
      .filter((k) => text(k?.pan))
      .forEach((k, i) => {
        const pan = text(k.pan).toUpperCase();
        groups.push({ id: `ki:${pan}`, kind: "keyIndividuals", title: `${role.singular} ${i + 1} KYC`, holder: `ki:${pan}`, accepts: [`ki:${pan}`], mode: "coverage", kit: IDENTITY_KIT, person: text(k.name) });
      });
  // An Individual and a proprietor are their own signatory: one kit, holder "".
  const own = !organization || type === "Sole proprietorship";
  if (own) groups.push({ id: "individual", kind: "signatory", title: organization ? "Proprietor KYC" : "Identity documents", holder: "", accepts: ["", "signatory"], mode: "coverage", kit: IDENTITY_KIT });
  // Not in this solution yet (human, 2026-12-07): a separate authorised signatory's KYC has its own mapping, never built. For
  // every other entity the identity documents are the key individuals' (Director, Partner, Trustee, Co-parcener...) above.
  // : { id: "signatory", kind: "signatory", title: "Authorised signatory KYC", holder: "signatory", accepts: ["signatory", ""], mode: "coverage", kit: IDENTITY_KIT },
  groups.push({ id: "banking", kind: "banking", title: "Banking and tax", holder: "", accepts: [""], mode: "all", items: keep(BANKING_ITEMS) });
  // Not in this solution yet (human, 2026-12-07): the field investigation report.
  // if (organization) groups.push({ id: "fieldInvestigation", kind: "fieldInvestigation", title: "Field investigation", holder: "", accepts: [""], mode: "all", items: FIELD_INVESTIGATION_ITEMS });
  return { groups, mapped: !organization || Boolean(entity), role };
}

/* The types a group offers in the upload picker (and accepts): its own, and "other" for a document with its own name. */
const typesOf = (g) => [...new Set([...(g.items ? g.items.map((i) => i.id) : []), ...(g.kit ? KIT_TYPES : []), "other"])];

/* Which group a document sits in: its holder's group when it accepts the type, else (no holder) the entity's group if it
   accepts the type, else the signatory's, banking, field investigation; a holder whose group is gone, or a type that fits
   nowhere, goes to "Other Documents". Returns a group id or "other". */
function placement(doc, groups) {
  const holder = text(doc.holder);
  const typeId = text(doc.typeId);
  const takes = (g) => typesOf(g).includes(typeId);
  if (holder) {
    const own = groups.find((g) => g.holder === holder);
    return own && takes(own) ? own.id : "other";
  }
  // A free-named document with no holder is "Other Documents"; any other type goes to the first group that takes it.
  if (typeId === "other") return "other";
  for (const id of ["base", "individual", "signatory", "banking", "fieldInvestigation"]) {
    const g = groups.find((x) => x.id === id);
    if (g && takes(g)) return g.id;
  }
  return "other";
}

/* A group with its slots filled from `held` (the documents placed in it): items, attributes, satisfied, missing slots. */
function evaluate(g, held) {
  const has = (typeId) => held.filter((d) => d.typeId === typeId);
  const slot = (typeId) => {
    const found = has(typeId);
    return { type: typeId, label: labelOfType(typeId), status: found.length ? "Provided" : "Missing", docNumbers: found.map((d) => d.docNumber) };
  };
  const out = { id: g.id, kind: g.kind, title: g.title, holder: g.holder, mode: g.mode, person: g.person || "", items: [], attributes: [], satisfied: false, documents: held, missing: [] };
  if (g.mode === "coverage") {
    out.items = g.kit.mandatory.map(slot);
    out.attributes = g.kit.attributes.map((a) => {
      const options = a.options.map((typeId) => ({ type: typeId, label: labelOfType(typeId), provided: has(typeId).length > 0 }));
      const by = options.filter((o) => o.provided).map((o) => o.type);
      return { id: a.id, label: a.label, options, status: by.length ? "Provided" : "Missing", coveredBy: by };
    });
    out.satisfied = out.items.every((i) => i.status === "Provided") && out.attributes.every((a) => a.status === "Provided");
    out.missing = [
      ...out.items.filter((i) => i.status === "Missing").map((i) => ({ type: i.type, label: i.label })),
      ...out.attributes.filter((a) => a.status === "Missing").map((a) => ({ attribute: a.id, label: `${a.label} (any of: ${a.options.map((o) => o.label).join(", ")})` })),
    ];
  } else if (g.mode === "anyOf") {
    out.items = g.items.map((i) => slot(i.id));
    const got = out.items.filter((i) => i.status === "Provided").length;
    out.need = g.need;
    out.satisfied = got >= g.need;
    out.missing = out.satisfied ? [] : [{ attribute: `any_${g.need}`, label: `Any ${g.need - got}${got ? " more" : ""} of: ${out.items.filter((i) => i.status === "Missing").map((i) => i.label).join(", ")}` }];
  } else {
    out.items = g.items.map((i) => slot(i.id));
    out.satisfied = out.items.every((i) => i.status === "Provided");
    out.missing = out.items.filter((i) => i.status === "Missing").map((i) => ({ type: i.type, label: i.label }));
  }
  return out;
}

/*
 * `ctx`: { entityType, vendorType, keyIndividuals: [{ pan, name }], gstRegistered, registered, documents: [{ docNumber, typeId, holder }] }.
 * Returns { groups, typeGroups, missing, missingSlots, satisfied, mapped, note, otherDocuments }:
 *   groups        each group evaluated (items, attributes, satisfied, the documents placed in it)
 *   typeGroups    [{ id, kind, title, holder, types }]: what each group's upload picker may offer (and "Other Documents")
 *   missing       display sentences, prefixed with the group title where the same document is asked per person
 *   missingSlots  [{ groupId, holder, kind, groupTitle, type | attribute, label }], so no screen parses a sentence
 */
export function checklist(ctx) {
  const { groups: defs, mapped, role } = groupsFor(ctx);
  const docs = (ctx.documents || []).map((d) => ({ ...d, typeId: text(d.typeId), holder: text(d.holder) }));
  const placed = new Map(defs.map((g) => [g.id, []]));
  const strays = [];
  for (const d of docs) {
    const id = placement(d, defs);
    (placed.get(id) || strays).push(d);
  }
  const groups = defs.map((g) => evaluate(g, placed.get(g.id)));
  const prefixed = (g) => g.kind === "keyIndividuals" || g.kind === "signatory";
  const missingSlots = groups.flatMap((g) => g.missing.map((m) => ({ groupId: g.id, holder: g.holder, kind: g.kind, groupTitle: g.title, ...m })));
  return {
    groups,
    typeGroups: [
      ...defs.map((g) => ({ id: g.id, kind: g.kind, title: g.title, holder: g.holder, types: typesOf(g) })),
      { id: "other", kind: "other", title: "Other Documents", holder: "", types: ["other"] },
    ],
    otherDocuments: strays,
    missingSlots,
    missing: groups.flatMap((g) => g.missing.map((m) => (prefixed(g) ? `${g.title}: ${m.label}` : m.label))),
    satisfied: groups.every((g) => g.satisfied),
    mapped,
    note: mapped ? "" : UNMAPPED_NOTE,
    role: role ? { singular: role.singular, plural: role.plural } : null,
  };
}

/* "" when `holder` may be given to a document of `typeId`; else the refusal (guide B6): a non-empty holder must be the holder of
   a group of the checklist and that group's types must include the type. An empty holder is always valid. */
export function holderProblem(holder, typeId, list) {
  const h = text(holder);
  if (!h) return "";
  if (h.length > HOLDER_MAX || !HOLDER_PATTERN.test(h)) return "Invalid document holder";
  const group = (list.typeGroups || []).find((g) => g.holder === h && g.id !== "other");
  return group && group.types.includes(text(typeId)) ? "" : "Invalid document holder";
}
/* A type id the customer's documents may carry (the shared list). */
export const typeProblem = (typeId) => (isKnownType(typeId) ? "" : "Choose a document type from the list.");

/* An inbound document (from the portal) never fails on its holder (B6): a valid group and type is kept; "signatory" with no
   separate signatory group files as ""; anything else files with holder "" as an "other" document, flagged unmapped. A holder
   that is not in the pattern at all is refused by the caller (422). */
export function resolveInboundHolder(holder, typeId, list) {
  const h = text(holder);
  if (!HOLDER_PATTERN.test(h)) return { refused: true };
  if (!h) return { holder: "", typeId, unmapped: false };
  if (!holderProblem(h, typeId, list)) return { holder: h, typeId, unmapped: false };
  if (h === "signatory" && !(list.typeGroups || []).some((g) => g.holder === "signatory")) return { holder: "", typeId, unmapped: false };
  return { holder: "", typeId: "other", unmapped: true };
}
