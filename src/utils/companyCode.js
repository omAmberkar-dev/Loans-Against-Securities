/*
 * The company code LAS lends in (human, 2026-10-28): every Company Code list opens on it
 * for a new record, when SAP's list offers it. A record being edited keeps its own.
 * server/integrations/sap/customer.mjs books onboarded customers in the same code.
 */
export const DEFAULT_COMPANY_CODE = "9990";

/* The code a new record's list opens on: 9990 when SAP lists it, else the first, else none. */
export const defaultCompanyCode = (codes) =>
  codes.some((c) => String(c.code ?? c.value ?? c) === DEFAULT_COMPANY_CODE)
    ? DEFAULT_COMPANY_CODE
    : String(codes[0]?.code ?? codes[0]?.value ?? "");
