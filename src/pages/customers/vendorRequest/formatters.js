/*
 * Small display helpers for the Request customer account screen.
 */
import { aadhaarDigits } from "../../../../server/services/vendor-request-rules.mjs";

/* Aadhaar numbers are shown as three groups of four digits: "1234 5678 9012". */
export const formatAadhaar = (value = "") =>
  aadhaarDigits(value).replace(/(\d{4})(?=\d)/g, "$1 ");

/* Re-formats a text input in place as the user types and keeps the caret beside the digit it
   was after (assigning .value would otherwise throw it to the end). Returns the new text. */
export function maskAadhaarInput(input) {
  const caret = input.selectionStart ?? input.value.length;
  const digitsBeforeCaret = input.value.slice(0, caret).replace(/\D/g, "").length;
  input.value = formatAadhaar(input.value);
  let position = 0;
  let seen = 0;
  while (position < input.value.length && seen < digitsBeforeCaret) {
    if (/\d/.test(input.value[position])) seen += 1;
    position += 1;
  }
  input.setSelectionRange(position, position);
  return input.value;
}

export const maskAccountNumber = (value = "") => (value ? `•••• •••• ${value.slice(-4)}` : "—");
export const displayValue = (value) => {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  return value || "—";
};

export function formatFileSize(bytes) {
  if (!bytes) return "0 KB";
  const units = ["B", "KB", "MB", "GB"];
  let size = bytes;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? size : size.toFixed(1)} ${units[unit]}`;
}
