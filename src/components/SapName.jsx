/*
 * Descriptions for SAP codes shown on their own: a company code's name and a business
 * partner's name, from the same SAP lists the forms use (/api/sap/company-codes,
 * /api/sap/business-partners). Each list is read once per page load and shared; a list SAP
 * cannot give leaves the code on its own (and is asked for again next time), never a
 * made-up name.
 */
import React, { useEffect, useState } from "react";
import { getBusinessPartners, getCompanyCodes } from "../api/endpoints.js";

const unpadded = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");
const LISTS = {
  company: [getCompanyCodes, (r) => [String(r.code ?? "").trim(), r.name]],
  partner: [getBusinessPartners, (r) => [unpadded(r.partner), r.name]],
};
const cache = {};
function load(kind) {
  const [read, entry] = LISTS[kind];
  cache[kind] ??= read()
    .then((r) => new Map((r.records || []).map(entry).filter(([k, v]) => k && v)))
    .catch(() => {
      delete cache[kind];
      return new Map();
    });
  return cache[kind];
}

/* The name SAP holds for a code ("" until the list has loaded, or if it has none). */
export function useSapName(kind, code) {
  const key = kind === "partner" ? unpadded(code) : String(code ?? "").trim();
  const [name, setName] = useState("");
  useEffect(() => {
    if (!key) return setName("");
    let live = true;
    load(kind).then((names) => live && setName(names.get(key) || ""));
    return () => {
      live = false;
    };
  }, [kind, key]);
  return name;
}

/* "9990 – XYZ Ltd": a company code with its name. */
export function CompanyCode({ code, fallback = "—" }) {
  const name = useSapName("company", code);
  if (!code) return fallback;
  return name ? `${code} – ${name}` : code;
}

/* "700000461 – UTI Mutual Fund House": a business partner with its name (`name` when the
   record already carries one). */
export function Partner({ bp, name, fallback = "—" }) {
  const looked = useSapName("partner", name ? "" : bp);
  if (!bp) return fallback;
  const shown = name || looked;
  return shown ? `${unpadded(bp)} – ${shown}` : unpadded(bp);
}
