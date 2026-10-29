/*
 * The Request customer account form's state: the values, each field's error, and which fields
 * have been left. Errors follow the rules in vendor-request-rules.mjs, and show the way the
 * original form's did: a field is checked when first left, then on every change; a step's
 * Continue checks all of its fields at once.
 */
import { useMemo, useReducer, useRef } from "react";
import { emptyRequest } from "../../../../server/services/vendor-request-rules.mjs";
import { CONFIRM_FIELD, validateOnScreen } from "./accountConfirm.js";
import { flagField } from "../../../utils/fieldFocus.js";

/* Moves keyboard focus to a field's control (a text input or a pick list's button). */
const focusField = (name) => flagField(name);

/* `initial` starts the form from a saved request's values (the maker correcting a returned one). */
export function useVendorForm(initial) {
  /* A saved request's account number counts as confirmed already; changing it asks for the
     confirmation again (accountConfirm.js). */
  const start = () => ({ ...emptyRequest(), [CONFIRM_FIELD]: "", ...initial, ...(initial && { [CONFIRM_FIELD]: initial.accountNumber || "" }) });
  // The source of truth is a ref, so an action can read what the one before it just set.
  const state = useRef({ values: start(), errors: {}, touched: {} });
  const [, render] = useReducer((n) => n + 1, 0);

  const actions = useMemo(() => {
    const commit = (patch) => {
      state.current = { ...state.current, ...patch };
      render();
    };
    /* The errors of `names` against the current values: a failing field gets its message, a
       passing one loses its error. */
    const check = (names, values = state.current.values, errors = state.current.errors) => {
      const found = validateOnScreen(values);
      const next = { ...errors };
      for (const n of names) {
        if (found[n]) next[n] = found[n];
        else delete next[n];
      }
      return next;
    };
    return {
      /* Sets a field. `check: true` validates it straight away (a value the screen filled in);
         otherwise it is re-checked only once it has been left, or already has an error. */
      set(name, value, { check: now = false } = {}) {
        const { values, errors, touched } = state.current;
        const next = { ...values, [name]: value };
        const watched = new Set([...Object.keys(touched), ...Object.keys(errors)]);
        if (now) watched.add(name);
        commit({ values: next, errors: check(watched, next) });
      },
      setMany(patch) {
        const { values, errors, touched } = state.current;
        const next = { ...values, ...patch };
        const watched = new Set([...Object.keys(touched), ...Object.keys(errors), ...Object.keys(patch)]);
        commit({ values: next, errors: check(watched, next) });
      },
      blur(name) {
        const { touched } = state.current;
        commit({ touched: { ...touched, [name]: true }, errors: check([name]) });
      },
      /* Checks `names` now and returns whether they are all valid; the first bad one takes focus. */
      trigger(names) {
        const touched = { ...state.current.touched, ...Object.fromEntries(names.map((n) => [n, true])) };
        const errors = check(names);
        commit({ touched, errors });
        const bad = names.find((n) => errors[n]);
        if (bad) setTimeout(() => focusField(bad), 0);
        return !bad;
      },
      setError(name, message) {
        commit({ errors: { ...state.current.errors, [name]: message } });
      },
      clearErrors(names) {
        const errors = { ...state.current.errors };
        for (const n of names) delete errors[n];
        commit({ errors });
      },
      reset() {
        commit({ values: start(), errors: {}, touched: {} });
      },
    };
  }, []);

  return { values: state.current.values, errors: state.current.errors, ...actions };
}
