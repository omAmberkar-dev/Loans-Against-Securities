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
/* A log stamp (created, approved, rejected, returned) in the bank's time zone, not the
   server's UTC: the date and time beside "Approved on / at" are the ones on the user's
   clock. An instant before 05:30 IST would otherwise carry the previous day's date. */
export const TIME_ZONE = process.env.LAS_TIME_ZONE || "Asia/Kolkata";
const stampFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
export const localStamp = (at = new Date()) => {
  const v = Object.fromEntries(stampFormat.formatToParts(at).map((x) => [x.type, x.value]));
  return { date: `${v.year}-${v.month}-${v.day}`, time: `${v.hour}:${v.minute}:${v.second}` };
};
/* Dates are stored and compared as ISO so string ordering stays correct; text that a
   customer reads shows DD/MM/YYYY. `date` above is the ISO validator, hence the name. */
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
/* An optional remark (human, 2026-10-26: approving and requesting need none; rejecting and
   reversing use text(), which requires one): trimmed, at most 2,000 characters, "" if absent. */
export const optionalText = (v, label) => {
  if (v == null || v === "") return "";
  check(typeof v === "string" && v.length <= 2000, `${label} must be text of at most 2,000 characters.`);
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
