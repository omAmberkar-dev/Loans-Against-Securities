/*
 * The PAN, GSTIN and Aadhaar checks of the Request customer account form (human, 2026-10-16).
 * Each field has a Verify button: the backend (POST /api/verification) runs the number through
 * the verification service and answers whether it holds an active record. Only a verified
 * GSTIN fills the form (human, 2026-10-16); a PAN or an Aadhaar check says whether the number
 * is on record and fills nothing. From the GSTIN's record:
 *
 *   name     → Customer legal name      filled, shown as it is, stays editable
 *   pan      → PAN                      filled (the PAN is then verified on its own)
 *   type     → Customer type            Individual, or else Organization
 *   address  → Address                  locked
 *   pincode  → Postal / PIN code        locked
 *   state    → State                    locked, when it is one of the form's states
 *   city     → City                     filled, stays editable (the PIN code also fills it)
 *
 * A locked field belongs to the GSTIN check that filled it; once the GSTIN is changed, those
 * fields are cleared and unlocked, to be filled again by checking the new one. Kept by the
 * screen, so a check survives moving between steps.
 *
 * The PAN verifies itself (human, 2026-10-27): as soon as it reads as a complete PAN, typed or
 * filled from the GSTIN, it is checked once, and a verified PAN cannot be edited (the screen
 * locks it). One the GSTIN filled is cleared with the GSTIN's other fields when the GSTIN
 * changes. A PAN that fails stays editable, to be corrected (and checked again) or retried.
 *
 * The Udyam registration number and the bank account number have a Verify too (human, 2026-11-23).
 * Both stay optional, and one that is entered must verify before the request can be sent. Each
 * answers only whether it verified: the server compares what it must with the record (the Udyam's
 * PAN; the account's IFSC, holder name and PAN), so those values go with the number as its
 * context, and a check stands only while the number and that context are as they were checked.
 * Neither fills or locks anything.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { verifyIdentity } from "../../../api/endpoints.js";
import { INDIAN_STATES, PAN_PATTERN, VENDOR_TYPES, legalEntityFromProvider, panFromGstin } from "../../../../server/services/vendor-request-rules.mjs";

/* Each check's field, the number as the service takes it, and how it is named. */
export const CHECKS = {
  PAN: {
    field: "pan",
    label: "PAN",
    normalize: (v) =>
      String(v ?? "")
        .trim()
        .toUpperCase(),
  },
  GSTIN: {
    field: "gstin",
    label: "GSTIN",
    normalize: (v) =>
      String(v ?? "")
        .trim()
        .toUpperCase(),
  },
  AADHAAR: { field: "aadhaar", label: "Aadhaar", normalize: (v) => String(v ?? "").replace(/\s/g, "") },
  UDYAM: {
    field: "udyamNumber",
    label: "Udyam registration number",
    normalize: (v) => String(v ?? "").replace(/\s/g, "").toUpperCase(),
    // The values the server compares with the record, besides the number.
    context: (values) => ({ pan: upper(values.pan) }),
  },
  BANK: {
    field: "accountNumber",
    label: "Bank account",
    normalize: (v) => String(v ?? "").replace(/\D/g, ""),
    context: (values) => ({ ifsc: upper(values.ifsc), accountHolderName: String(values.accountHolderName ?? "").trim().replace(/\s+/g, " "), pan: upper(values.pan) }),
  },
};
const upper = (v) =>
  String(v ?? "")
    .trim()
    .toUpperCase();
/* The one check whose record fills the form; the PAN's and the Aadhaar's records fill nothing. */
const FILLED_BY = "GSTIN";
/* What the GSTIN fills and locks; the name, PAN, city and type it fills stay editable. */
const LOCKED = { address: "registeredAddress1", pincode: "registeredPostalCode", state: "registeredState" };
const idle = () => ({ loading: false, number: "", context: "", verified: false, failed: false, message: "" });
const idleChecks = () => Object.fromEntries(Object.keys(CHECKS).map((type) => [type, idle()]));
const stateOf = (s) => INDIAN_STATES.find((x) => x.toLowerCase() === String(s).trim().toLowerCase()) || "";

export function useIdentityChecks(form) {
  const [checks, setChecks] = useState(idleChecks);
  // field → { type: the check that filled it, masked: what is shown instead, if it is hidden }
  const [locks, setLocks] = useState({});
  const numberOf = (type) => CHECKS[type].normalize(form.values[CHECKS[type].field]);
  // What UDYAM and BANK are checked against besides the number, as it is now: the form's values the server compares.
  const contextOf = (type) => CHECKS[type].context?.(form.values);
  const contextKey = (type) => JSON.stringify(contextOf(type) ?? "");
  // Whether a check was made for the number and context as they are now.
  const current = (c, type) => c.number === numberOf(type) && c.context === contextKey(type);
  const setCheck = (type, patch) => setChecks((c) => ({ ...c, [type]: { ...c[type], ...patch } }));

  /* A GSTIN carries its holder's PAN (characters 3–12; human, 2026-11-02): with no PAN typed
     yet, a GSTIN with a correct check digit fills it, whatever the verification service holds.
     The PAN then verifies itself, as any complete PAN does. One it filled follows the GSTIN
     when that is corrected; one the maker typed is left alone. The PAN filled, or "". */
  const fromGstin = useRef("");
  const panFromTheGstin = (gstin) => {
    const pan = panFromGstin(gstin);
    const current = numberOf("PAN");
    if (!pan) return "";
    if (current === pan) return pan;
    // A PAN the maker typed (not one this filled) is theirs: left as it is.
    if (current && current !== fromGstin.current) return "";
    fromGstin.current = pan;
    form.setMany({ pan });
    form.clearErrors(["pan"]);
    return pan;
  };

  async function verify(type) {
    const { field, label } = CHECKS[type];
    const number = numberOf(type);
    const context = contextKey(type);
    if (!number || checks[type].loading) return;
    setCheck(type, { ...idle(), loading: true });
    form.clearErrors([field]);
    try {
      const result = await verifyIdentity(type, number, contextOf(type));
      if (!result.verified) {
        // Not on record, but a well-formed GSTIN still gives its PAN.
        const pan = type === "GSTIN" ? panFromTheGstin(number) : "";
        const message = (result.message || `This ${label} could not be verified.`) + (pan ? ` Its PAN, ${pan}, is filled in from the GSTIN.` : "");
        setCheck(type, { ...idle(), number, context, failed: true, message });
        form.setError(field, message);
        return;
      }
      // The number as it was verified: a PAN or GSTIN typed in lower case is kept in capitals,
      // as the form's own rule wants it (an Aadhaar keeps its spaces, which that rule allows).
      if ((type === "PAN" || type === "GSTIN") && form.values[field] !== number) form.setMany({ [field]: number });
      if (type !== FILLED_BY) {
        form.clearErrors([field]);
        // An Aadhaar record's date of birth is kept, to check an Individual's against (human, 2026-11-02).
        setCheck(type, { ...idle(), number, context, verified: true, message: `${label} verified.`, birthDate: result.fill?.birthDate || "" });
        return;
      }
      const f = result.fill || {};
      const hidden = new Set(result.hidden || []);
      const patch = {};
      const owned = {};
      for (const [key, name] of Object.entries(LOCKED)) {
        const value = key === "state" ? stateOf(f.state || "") : f[key];
        if (!value) continue;
        patch[name] = value;
        owned[name] = { type, ...(hidden.has(key) && { masked: result.masked?.[key] || "" }) };
      }
      if (f.name) patch.vendorLegalName = f.name;
      // The record's PAN, else the one inside the GSTIN itself.
      const pan = f.pan || panFromGstin(number);
      if (pan) {
        patch.pan = pan;
        owned.pan = { type };
      }
      if (f.city) patch.registeredCity = f.city;
      /* The address tab whole (human, 2026-11-15: "the GSTIN should fetch even the address details
         ... so that the customer gets the data prefilled"): a GSTIN is India's, so its country is too. */
      if (f.address || f.state || f.pincode) patch.registeredCountry = "India";
      if (f.entityType) patch.vendorType = /individual/i.test(f.entityType) ? VENDOR_TYPES[0] : VENDOR_TYPES[1];
      // The legal entity type the record names, when it is one we know and none is chosen yet (editable).
      const legal = legalEntityFromProvider(f.entityType);
      if (legal && !String(form.values.legalEntityType ?? "").trim()) patch.legalEntityType = legal;
      form.setMany(patch);
      form.clearErrors([field, ...Object.keys(patch)]);
      setLocks((l) => ({ ...l, ...owned }));
      setCheck(type, { ...idle(), number, context, verified: true, message: `${label} verified. Its details are filled in.` });
    } catch (e) {
      // The service out of reach: a well-formed GSTIN still gives its PAN.
      const pan = type === "GSTIN" ? panFromTheGstin(number) : "";
      const message = (e.message || `The ${label} could not be verified. Try again.`) + (pan ? ` Its PAN, ${pan}, is filled in from the GSTIN.` : "");
      setCheck(type, { ...idle(), number, context, failed: true, message });
      form.setError(field, message);
    }
  }

  // A complete GSTIN typed in fills the PAN at once, before any Verify (only when none is typed).
  const gstin = numberOf("GSTIN");
  useEffect(() => {
    panFromTheGstin(gstin);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gstin]);

  // A verified number (or, for UDYAM and BANK, what it was checked against) changed: its check no longer stands, and the fields it locked are released.
  const numbers = Object.keys(CHECKS).map((type) => numberOf(type) + contextKey(type)).join("|");
  useEffect(() => {
    for (const type of Object.keys(CHECKS)) {
      const c = checks[type];
      if (!c.number || c.loading || current(c, type)) continue;
      const mine = Object.keys(locks).filter((name) => locks[name].type === type);
      if (mine.length) {
        form.setMany(Object.fromEntries(mine.map((name) => [name, ""])));
        setLocks((l) => Object.fromEntries(Object.entries(l).filter(([name]) => !mine.includes(name))));
      }
      setCheck(type, idle());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [numbers]);

  // A complete PAN checks itself, once per number (a failed one is not retried by itself).
  const pan = numberOf("PAN");
  useEffect(() => {
    const c = checks.PAN;
    if (!PAN_PATTERN.test(pan) || c.loading || c.number === pan) return;
    const t = setTimeout(() => verify("PAN"), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pan, checks.PAN.loading, checks.PAN.number]);

  return useMemo(
    () => ({
      checks,
      verify,
      /* Whether the field's number, as it is now (and, for UDYAM and BANK, what it was checked against), has been verified. */
      isVerified: (type) => checks[type].verified && current(checks[type], type),
      /* The date of birth on the verified Aadhaar record, or "" (not verified, or none given). */
      aadhaarBirthDate: () => (checks.AADHAAR.verified && checks.AADHAAR.number === numberOf("AADHAAR") ? checks.AADHAAR.birthDate || "" : ""),
      locked: (name) => Boolean(locks[name]),
      /* What a hidden field shows instead of its value, or undefined. */
      masked: (name) => (locks[name] && "masked" in locks[name] ? locks[name].masked : undefined),
      lockHint: (name) => (locks[name] ? `Filled from ${CHECKS[locks[name].type].label} verification${"masked" in locks[name] ? "; hidden on screen" : ""}` : undefined),
      maskedValues: Object.fromEntries(
        Object.entries(locks)
          .filter(([, l]) => "masked" in l)
          .map(([name, l]) => [name, l.masked]),
      ),
      reset: () => {
        setChecks(idleChecks());
        setLocks({});
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [checks, locks, form.values],
  );
}

/*
 * The Verify beside the Demat ID (human, 2026-10-16): the Demat ID typed is sent to the demat
 * service (POST /api/verification, type DEMAT). Only an account found under that Demat ID fills
 * the DP ID, BO ID and depository (all still editable); otherwise nothing is filled and the
 * reason is said. One check at a time; an answer for a Demat ID since changed is dropped.
 * Changing the Demat ID afterwards undoes the check, not the values filled.
 */
const dematIdle = () => ({ loading: false, dematId: "", verified: false, failed: false, message: "" });
const dematKey = (v) => String(v ?? "").replace(/\s/g, "").toUpperCase();

export function useDematLookup(form) {
  const [check, setCheck] = useState(dematIdle);
  const dematId = dematKey(form.values.dematId);
  const inFlight = useRef(false);
  const current = useRef(dematId);
  current.current = dematId;

  async function verify() {
    if (inFlight.current || !dematId) return;
    inFlight.current = true;
    setCheck({ ...dematIdle(), dematId, loading: true });
    form.clearErrors(["dematId"]);
    try {
      const result = await verifyIdentity("DEMAT", dematId);
      if (current.current !== dematId) return setCheck(dematIdle());
      if (!result.verified) return setCheck({ ...dematIdle(), dematId, failed: true, message: result.message || "No Demat details found for this Demat ID." });
      const patch = { ...result.fill, ...(form.values.dematId !== dematId && { dematId }) };
      form.setMany(patch);
      form.clearErrors(["dematId", ...Object.keys(patch)]);
      setCheck({ ...dematIdle(), dematId, verified: true, message: result.message });
    } catch (e) {
      setCheck(current.current === dematId ? { ...dematIdle(), dematId, failed: true, message: e.message || "The Demat ID could not be verified. Try again." } : dematIdle());
    } finally {
      inFlight.current = false;
    }
  }

  // The Demat ID changed after a check: it no longer stands.
  useEffect(() => {
    if (!check.loading && check.dematId && check.dematId !== dematId) setCheck(dematIdle());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dematId]);

  return { ...check, verified: check.verified && check.dematId === dematId, verify, reset: () => setCheck(dematIdle()) };
}
