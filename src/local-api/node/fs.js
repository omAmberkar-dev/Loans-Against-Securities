/*
 * node:fs for the server modules the frontend runs (src/local-api/): readFileSync of the files they
 * read beside them, bundled with the screens: config/*.json and the e-mail logo. Anything else is
 * not in the browser and says so.
 */
import { Buffer } from "buffer";
import logo from "../../assets/fs-logo.png?inline";

const configs = import.meta.glob("../../../config/*.json", { query: "?raw", import: "default", eager: true });
const files = new Map(Object.entries(configs).map(([path, text]) => [path.split("/").pop(), Buffer.from(text, "utf8")]));
files.set("fs-logo.png", Buffer.from(logo.slice(logo.indexOf(",") + 1), "base64"));

/* A bundled copy may carry a content hash (name-1a2B3c4D.json): the name before it is the file's. */
const lookup = (name) => {
  if (files.has(name)) return files.get(name);
  for (const [known, bytes] of files) {
    const dot = known.lastIndexOf(".");
    if (name.startsWith(known.slice(0, dot) + "-") && name.endsWith(known.slice(dot))) return bytes;
  }
  return null;
};

export function readFileSync(where, encoding) {
  const text = String(where?.href ?? where);
  let bytes;
  if (text.startsWith("data:")) {
    const comma = text.indexOf(",");
    const meta = text.slice(0, comma);
    bytes = meta.endsWith(";base64") ? Buffer.from(text.slice(comma + 1), "base64") : Buffer.from(decodeURIComponent(text.slice(comma + 1)), "utf8");
  } else bytes = lookup(text.split(/[?#]/)[0].split("/").pop());
  if (!bytes) throw Object.assign(new Error(`${text} is not available in the browser.`), { code: "ENOENT" });
  const enc = typeof encoding === "string" ? encoding : encoding?.encoding;
  return enc ? bytes.toString(enc) : bytes;
}
export const existsSync = (where) => {
  try {
    readFileSync(where);
    return true;
  } catch {
    return false;
  }
};
const unavailable = (what) => () => {
  throw new Error(`${what} is not available in the browser.`);
};
export const writeFileSync = unavailable("Writing a file");
export const mkdirSync = unavailable("Making a folder");
export const renameSync = unavailable("Renaming a file");
/* The JSON stores' atomic writes (server/workspace/collateral-monitoring-store.mjs and the stores built on it),
   bundled where a screen's server code reads a customer's collateral: never run in the browser. */
export const openSync = unavailable("Opening a file");
export const writeSync = unavailable("Writing a file");
export const fsyncSync = unavailable("Flushing a file");
export const closeSync = unavailable("Closing a file");
export const rmSync = unavailable("Removing a file");
export const statSync = unavailable("Reading a file's details");
/* The portal document store (server/workspace/portal-document-store.mjs) sweeps a folder after a write. */
export const readdirSync = unavailable("Listing a folder");
export default { readFileSync, existsSync, writeFileSync, mkdirSync, renameSync, openSync, writeSync, fsyncSync, closeSync, rmSync, statSync, readdirSync };
