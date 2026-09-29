/* Input validation and small value helpers shared by every command. */
import { randomUUID } from "node:crypto";
import { DomainError } from "./errors.mjs";
export const check = (v, m) => {
  if (!v) throw new DomainError(m);
};
export const number = (v, min = 0, max = 1e12) => {
  const n = Number(v);
  check(
    v !== "" &&
      v !== null &&
      v !== undefined &&
      Number.isFinite(n) &&
      n >= min &&
      n <= max,
    `Enter a number between ${min} and ${max}.`,
  );
  return n;
};
export const round = (v) => Math.round((v + Number.EPSILON) * 100) / 100;
export const id = (p) => `${p}-${randomUUID().slice(0, 8).toUpperCase()}`;
export const today = () => new Date().toISOString().slice(0, 10);
/* Dates are stored and compared as ISO so string ordering stays correct; text that a
   customer reads shows DD-MM-YYYY. `date` above is the ISO validator, hence the name. */
export const shown = (iso) => String(iso).split("-").reverse().join("-");
export const date = (v) => {
  check(
    /^\d{4}-\d{2}-\d{2}$/.test(v || "") &&
      !Number.isNaN(Date.parse(v)) &&
      new Date(v).toISOString().slice(0, 10) === v,
    "Enter a valid date.",
  );
  return v;
};
export const find = (a, k) => {
  const x = a.find((v) => v.id === k);
  check(x, "Record not found.");
  return x;
};
export const text = (v, label) => {
  check(
    typeof v === "string" && v.trim().length > 0 && v.length <= 2000,
    `${label} is required (maximum 2,000 characters).`,
  );
  return v.trim();
};
export const own = (u, r) =>
  check(
    u.username !== r.createdBy,
    "Maker and checker must be different users.",
  );
/* Gates that only care whether KYC is done accept "Ops approved" too: it is a later
   stage than "Verified" for the same customer (see `migrate`), never a different or
   lesser one, so nothing that already passed the KYC gate should be blocked by it. */
export const kycDone = (status) => status === "Verified" || status === "Ops approved";
