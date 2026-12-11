/*
 * The e-mail a user gets when an administrator changes their roles (human, 2026-12-11: automatic on every role
 * change, e-mail only). A change is any difference in the roles or their valid dates. The mail goes to the user's
 * own address from SAP. A mail that cannot be sent does not undo the change; the caller is told it was not sent.
 */
import { sendMail } from "./mailer.mjs";

const OPEN_ENDED = "9999-12-31";
const keyOf = (a) => `${a.roleId}|${a.validFrom}|${a.validTo}`;

/* True when the two lists of role assignments differ in any role or its valid dates. */
export function rolesChanged(before = [], after = []) {
  const a = new Set(before.map(keyOf));
  const b = new Set(after.map(keyOf));
  return a.size !== b.size || [...a].some((k) => !b.has(k));
}

/* "11 Dec 2026", written for people, from a YYYY-MM-DD date. */
export function longDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
  if (!m) return String(iso || "");
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/* The role's name as SAP describes it, e.g. "Maker: raises and edits requests (MAKER)". */
const roleName = (a, names) => {
  const description = (names && names[a.roleId]) || "";
  return description ? `${description} (${a.roleId})` : a.roleId;
};

const validity = (a) => (a.validTo === OPEN_ENDED ? `from ${longDate(a.validFrom)}, until further notice` : `from ${longDate(a.validFrom)} to ${longDate(a.validTo)}`);

/* Sends the notice. `names` maps a role id to its SAP description. Returns "sent", "no-email" or the error text. */
export async function notifyRoleChange({ email, name, userId, after = [], names = {}, created = false }, { send = sendMail } = {}) {
  const to = String(email || "").trim();
  if (!to) return "no-email";
  const greeting = name || userId || "there";
  const lines = after.map((a) => `${roleName(a, names)}, ${validity(a)}`);
  const intro = created ? "An account has been created for you in LAS Central." : "An administrator has changed your access to LAS Central.";
  const subject = created ? "Your LAS Central account is ready" : "Your LAS Central access has changed";
  const text =
    `Hello ${greeting},\n\n` +
    `${intro}\n\n` +
    `Your user name for LAS Central: ${userId}\n\n` +
    (created ? `Your administrator will give you your password separately.\n\n` : "") +
    (lines.length
      ? `Your roles now:\n${lines.map((l) => "- " + l).join("\n")}\n\n`
      : `You have no roles in LAS Central now, so you cannot use its screens until an administrator assigns one.\n\n`) +
    `If this is not what you expected, contact your LAS administrator.`;
  const html =
    `<p>Hello ${escape(greeting)},</p>` +
    `<p>${intro}</p>` +
    `<p>Your user name for LAS Central: <strong>${escape(userId)}</strong></p>` +
    (created ? `<p>Your administrator will give you your password separately.</p>` : "") +
    (lines.length
      ? `<p><strong>Your roles now:</strong></p><ul>${lines.map((l) => `<li>${escape(l)}</li>`).join("")}</ul>`
      : `<p>You have no roles in LAS Central now, so you cannot use its screens until an administrator assigns one.</p>`) +
    `<p>If this is not what you expected, contact your LAS administrator.</p>`;
  try {
    await send({ to, subject, html, text });
    return "sent";
  } catch (e) {
    return e?.message || "The mail could not be sent.";
  }
}

function escape(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
