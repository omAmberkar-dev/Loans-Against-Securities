/*
 * PIN code → city, through the server (India Post's public directory). A PIN code resolves to
 * one district, which stands for the city; it stays editable.
 */
import { useEffect, useRef, useState } from "react";
import { lookupPincode } from "../../../api/endpoints.js";
import { PIN_PATTERN } from "../../../../server/services/vendor-request-rules.mjs";

const cache = new Map();

/* { city, district }, or null when the PIN code is not in the directory. Throws if the lookup
   itself fails, so a caller can tell "unknown PIN" from "could not check". */
export async function lookupPlace(pin) {
  if (cache.has(pin)) return cache.get(pin);
  const r = await lookupPincode(pin);
  const place = r.found ? { city: r.city, district: r.district } : null;
  cache.set(pin, place);
  return place;
}

/* Looks up a complete 6-digit PIN code and hands City and District to `apply({ city?, district? })`.
   A field is only filled when it is empty or still holds what the previous lookup put there, so
   anything typed by hand is left alone. `getCurrent()` returns the current { city, district }.
   Returns 'idle' | 'loading' | 'found' | 'notfound' | 'error'. */
export function usePincodeAutofill({ pincode, getCurrent, apply }) {
  const [status, setStatus] = useState("idle");
  const lastFilled = useRef({});
  const latest = useRef({ getCurrent, apply });
  useEffect(() => {
    latest.current = { getCurrent, apply };
  });

  useEffect(() => {
    if (!PIN_PATTERN.test(pincode)) {
      setStatus("idle");
      return undefined;
    }
    let cancelled = false;
    setStatus("loading");
    lookupPlace(pincode)
      .then((place) => {
        if (cancelled) return;
        if (!place) return setStatus("notfound");
        const current = latest.current.getCurrent();
        const fill = {};
        for (const field of ["city"]) {
          const value = String(current[field] ?? "").trim();
          if (!value || value === lastFilled.current[field]) fill[field] = place[field];
        }
        lastFilled.current = { ...lastFilled.current, ...fill };
        if (Object.keys(fill).length) latest.current.apply(fill);
        setStatus("found");
      })
      .catch(() => !cancelled && setStatus("error"));
    return () => {
      cancelled = true;
    };
  }, [pincode]);

  return status;
}

export const pincodeStatusHint = {
  loading: "Looking up the city…",
  notfound: "PIN code not found. Enter the city manually.",
  error: "Could not look up this PIN code. Enter the city manually.",
};
