/*
 * The key individuals of the request being made (docs/KEY-INDIVIDUALS-PLAN.md, Stage 4): the partners of a firm, the
 * directors of a company, the co-parceners of a HUF, the trustees of a trust (services/key-individuals-rules.mjs).
 * They live here, in the screen, so a person verified on step 1 still stands when the maker moves between steps.
 *
 *   rows      one per person: { pan, aadhaar, name, mobile, address, panVerified, verifiedPan, proof, ... }
 *   issues    what stops each person being complete, as sentences (keyIndividualIssues)
 *   verify    the PAN's check with the verification service: the answer comes with the backend's signed proof; the row
 *             counts as verified only for the very PAN it was checked for, so an edit of the PAN invalidates it
 *   payload   what the request sends: the people with their proofs (a proof only for an unchanged, verified PAN)
 *
 * The name registered with a PAN is never filled in (the rule since 2026-10-16: it is not shown); the maker types it.
 * An edit loads the people SAP holds for the request (their Aadhaar masked, their verification as saved).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getKeyIndividuals, verifyIdentity } from "../../../api/endpoints.js";
import { emptyKeyIndividual, isVerifiedForPan, keyIndividualIssues, normalizePan, roleOf, MAX_KEY_INDIVIDUALS, PAN_PATTERN } from "../../../../server/services/key-individuals-rules.mjs";

let seq = 0;
const blank = () => ({ ...emptyKeyIndividual(), key: `ki-${++seq}`, proof: "", panVerified: false, verifiedPan: "", checking: false, message: "" });
const tenDigits = (mobile) => String(mobile ?? "").replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "");
/* A person as SAP holds them → a row: the mobile without its +91 (the field is the ten digits), verified for the saved PAN. */
const fromSap = (p) => ({
  ...blank(),
  pan: p.pan,
  aadhaar: p.aadhaar || "",
  name: p.name,
  mobile: tenDigits(p.mobile),
  address: { ...emptyKeyIndividual().address, ...p.address },
  panVerified: !!p.panVerified,
  verifiedPan: p.panVerified ? normalizePan(p.verifiedPan || p.pan) : "",
});

export function useKeyIndividuals(entityType, requestId = "") {
  const role = roleOf(entityType);
  const [rows, setRows] = useState(() => [blank()]);
  const [loading, setLoading] = useState(Boolean(requestId));
  const [loadError, setLoadError] = useState("");
  const asked = useRef(false);

  // A request being corrected or edited: its people from SAP, once.
  useEffect(() => {
    if (!requestId || asked.current) return undefined;
    asked.current = true;
    let live = true;
    getKeyIndividuals(requestId)
      .then((r) => {
        if (!live) return;
        const people = Array.isArray(r?.keyIndividuals) ? r.keyIndividuals.map(fromSap) : [];
        if (people.length) setRows(people);
      })
      .catch((e) => live && setLoadError(e?.message || "The key individuals could not be read from SAP."))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [requestId]);

  const update = useCallback((key, patch) => setRows((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r))), []);
  const add = useCallback(() => setRows((list) => (list.length >= MAX_KEY_INDIVIDUALS ? list : [...list, blank()])), []);
  const remove = useCallback((key) => setRows((list) => (list.length > 1 ? list.filter((r) => r.key !== key) : list)), []);
  const setAddress = useCallback((key, field, value) => setRows((list) => list.map((r) => (r.key === key ? { ...r, address: { ...r.address, [field]: value } } : r))), []);

  /* The PAN typed again: its earlier verification belongs to the old number and no longer counts (isVerifiedForPan). */
  const setPan = useCallback((key, value) => update(key, { pan: String(value).toUpperCase().replace(/\s/g, ""), message: "" }), [update]);

  const verify = useCallback(
    async (key) => {
      const row = rows.find((r) => r.key === key);
      const pan = normalizePan(row?.pan);
      if (!PAN_PATTERN.test(pan)) return update(key, { message: "Enter a valid PAN, e.g. ABCDE1234F." });
      update(key, { checking: true, message: "" });
      try {
        // Each person is its own check (its own row), so one result never lands on another.
        const answer = await verifyIdentity("PAN", pan);
        setRows((list) =>
          list.map((r) =>
            r.key !== key || normalizePan(r.pan) !== pan
              ? r.key === key ? { ...r, checking: false } : r
              : answer?.verified
                ? { ...r, checking: false, panVerified: true, verifiedPan: pan, proof: answer.proof || "", message: "PAN verified." }
                : { ...r, checking: false, panVerified: false, verifiedPan: "", proof: "", message: answer?.message || "This PAN could not be verified." },
          ),
        );
      } catch (e) {
        update(key, { checking: false, message: e?.message || "The PAN could not be verified. Try again." });
      }
    },
    [rows, update],
  );

  const issues = useMemo(() => keyIndividualIssues(entityType, rows), [entityType, rows]);
  const payload = useCallback(
    () =>
      rows.map((r) => ({
        pan: normalizePan(r.pan),
        aadhaar: r.aadhaar,
        name: r.name.trim(),
        mobile: r.mobile,
        address: r.address,
        // The proof only for a PAN verified now and still unchanged (A4.6); one SAP already held verified needs none.
        ...(r.proof && isVerifiedForPan(r) ? { proof: r.proof } : {}),
      })),
    [rows],
  );
  const reset = useCallback(() => setRows([blank()]), []);
  return { role, rows, loading, loadError, issues, update, add, remove, setAddress, setPan, verify, payload, reset, max: MAX_KEY_INDIVIDUALS };
}
