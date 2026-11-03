/*
 * LAS's own email (human, 2026-10-19): sent straight through SMTP, with the Fourth Signal logo
 * attached inline (cid, so it shows without being hosted anywhere). Set in .env:
 *
 *   SMTP_HOST, SMTP_PORT (465), SMTP_SECURE (true for 465), SMTP_USER, SMTP_PASS
 *   MAIL_FROM   the sender's display name ("LAS Central"); the address is SMTP_USER
 *   MAIL_BCC    optional, comma-separated: a copy of every email
 *
 * Without SMTP_HOST, SMTP_USER and SMTP_PASS it is off (smtpConfigured() is false). Nothing is
 * logged but the failure's reason: never the content, which carries customer details.
 */
import nodemailer from "nodemailer";
import { fileURLToPath } from "node:url";
import { LOGO_CID } from "../services/customer-emails.mjs";

const LOGO = fileURLToPath(new URL("../../src/assets/fs-logo.png", import.meta.url));
const env = (name) => String(process.env[name] ?? "").trim();
const list = (v) =>
  String(v || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export const smtpConfigured = () => Boolean(env("SMTP_HOST") && env("SMTP_USER") && env("SMTP_PASS"));
export const mailMode = () => (env("MAIL_TRANSPORT").toLowerCase() === "json" ? "json" : "smtp");

let transport;
function transporter() {
  if (!transport) {
    if (mailMode() === "json") transport = nodemailer.createTransport({ jsonTransport: true });
    else {
      const port = Number(env("SMTP_PORT") || 465);
      transport = nodemailer.createTransport({
        host: env("SMTP_HOST"),
        port,
        secure: env("SMTP_SECURE") ? env("SMTP_SECURE").toLowerCase() === "true" : port === 465,
        auth: { user: env("SMTP_USER"), pass: env("SMTP_PASS") },
        connectionTimeout: 20000,
        greetingTimeout: 20000,
        socketTimeout: 30000,
      });
    }
  }
  return transport;
}

/* Sends { subject, html, text } to `to` (one or more addresses). Throws an Error saying why. */
export async function sendMail(to, message) {
  const options = message === undefined && to && typeof to === "object" && !Array.isArray(to) ? to : { ...message, to };
  const recipients = [...new Set((Array.isArray(options.to) ? options.to : [options.to]).map((s) => String(s || "").trim().toLowerCase()).filter(Boolean))];
  if (!recipients.length) throw new Error(`No recipient for the email "${options.subject}".`);
  const name = env("MAIL_FROM").replace(/^"|"$/g, "") || "LAS Central";
  try {
    const result = await transporter().sendMail({
      ...(env("SMTP_USER") && { from: { name, address: env("SMTP_USER") } }),
      ...options,
      to: recipients,
      ...(list(env("MAIL_BCC")).length && { bcc: list(env("MAIL_BCC")) }),
      attachments: options.attachments || [{ filename: "fs-logo.png", path: LOGO, cid: LOGO_CID }],
    });
    if (mailMode() === "json") {
      return {
        mode: "json",
        to: recipients[0],
        bcc: list(env("MAIL_BCC")),
        messageId: result.messageId || "",
        message: JSON.parse(result.message.toString()),
      };
    }
    // Accepted by the mail server (its message id and reply), which is not delivery.
    return { mode: "smtp", to: recipients[0], bcc: list(env("MAIL_BCC")), messageId: result.messageId || "", response: String(result.response || "") };
  } catch (e) {
    throw new Error(`The email "${options.subject}" could not be sent (${e.code || e.responseCode || ""} ${e.message}).`.replace(/\(\s+/, "("));
  }
}
