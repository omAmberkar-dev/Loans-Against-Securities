/*
 * Stands in for server/integrations/mailer.mjs in the frontend build (vite.config.mjs): the e-mail
 * is composed here, in the browser, with what SAP said (approval-mail.mjs runs here), and sent by
 * the LAS backend, which alone holds the mailbox's login (POST /api/svc/mail). An empty recipient
 * is the backend's NOTIFY_CUSTOMER_EMAIL, as before.
 */
import { backend } from "./backend.js";

const base64 = (bytes) => {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
};
const asBytes = (content) => (typeof content === "string" ? new TextEncoder().encode(content) : content);

// Not known in the browser: the backend's answer says which it used.
export const mailMode = () => "";
export const smtpConfigured = () => true;

export async function sendMail(to, message) {
  const options = message === undefined && to && typeof to === "object" && !Array.isArray(to) ? to : { ...message, to };
  const attachments = options.attachments?.map(({ content, ...a }) => ({ ...a, contentBase64: base64(asBytes(content)) }));
  return backend("/svc/mail", { message: { ...options, ...(attachments && { attachments }) } });
}
