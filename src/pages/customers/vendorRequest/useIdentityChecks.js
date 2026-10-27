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
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { verifyIdentity } from "../../../api/endpoints.js";
import { INDIAN_STATES, PAN_PATTERN, VENDOR_TYPES } from "../../../../server/services/vendor-request-rules.mjs";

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
};
/* The one check whose record fills the form; the PAN's and the Aadhaar's records fill nothing. */
const FILLED_BY = "GSTIN";
/* What the GSTIN fills and locks; the name, PAN, city and type it fills stay editable. */
const LOCKED = { address: "registeredAddress1", pincode: "registeredPostalCode", state: "registeredState" };
const idle = () => ({ loading: false, number: "", verified: false, failed: false, message: "" });
const stateOf = (s) => INDIAN_STATES.find((x) => x.toLowerCase() === String(s).trim().toLowerCase()) || "";

export function useIdentityChecks(form) {
  const [checks, setChecks] = useState(() => ({ PAN: idle(), GSTIN: idle(), AADHAAR: idle() }));
  // field → { type: the check that filled it, masked: what is shown instead, if it is hidden }
  const [locks, setLocks] = useState({});
  const numberOf = (type) => CHECKS[type].normalize(form.values[CHECKS[type].field]);
  const setCheck = (type, patch) => setChecks((c) => ({ ...c, [type]: { ...c[type], ...patch } }));

  async function verify(type) {
    const { field, label } = CHECKS[type];
    const number = numberOf(type);
    if (!number || checks[type].loading) return;
    setCheck(type, { ...idle(), loading: true });
    form.clearErrors([field]);
    try {
      const result = await verifyIdentity(type, number);
      if (!result.verified) {
        setCheck(type, { ...idle(), number, failed: true, message: result.message });
        form.setError(field, result.message || `This ${label} could not be verified.`);
        return;
      }
      // The number as it was verified: a PAN or GSTIN typed in lower case is kept in capitals,
      // as the form's own rule wants it (an Aadhaar keeps its spaces, which that rule allows).
      if (type !== "AADHAAR" && form.values[field] !== number) form.setMany({ [field]: number });
      if (type !== FILLED_BY) {
        form.clearErrors([field]);
        setCheck(type, { ...idle(), number, verified: true, message: `${label} verified.` });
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
      if (f.pan) {
        patch.pan = f.pan;
        owned.pan = { type };
      }
      if (f.city) patch.registeredCity = f.city;
      if (f.entityType) patch.vendorType = /individual/i.test(f.entityType) ? VENDOR_TYPES[0] : VENDOR_TYPES[1];
      form.setMany(patch);
      form.clearErrors([field, ...Object.keys(patch)]);
      setLocks((l) => ({ ...l, ...owned }));
      setCheck(type, { ...idle(), number, verified: true, message: `${label} verified. Its details are filled in.` });
    } catch (e) {
      setCheck(type, { ...idle(), number, failed: true, message: e.message });
      form.setError(field, e.message || `The ${label} could not be verified. Try again.`);
    }
  }

  // A verified number changed: its check no longer stands, and the fields it locked are released.
  const numbers = Object.keys(CHECKS).map(numberOf).join("|");
  useEffect(() => {
    for (const type of Object.keys(CHECKS)) {
      const c = checks[type];
      if (!c.number || c.loading || c.number === numberOf(type)) continue;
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
      /* Whether the field's number, as it is now, has been verified. */
      isVerified: (type) => checks[type].verified && checks[type].number === numberOf(type),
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
        setChecks({ PAN: idle(), GSTIN: idle(), AADHAAR: idle() });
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
