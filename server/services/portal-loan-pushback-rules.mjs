/*
 * Pushback to Customer on a loan application the customer made on the Customer Onboarding portal: what the
 * maker or checker may ask the customer to correct, and the words of its states. Plain data, shared by the
 * server (integrations/portal-loan-pushback.mjs) and the screens (modals/details/PortalPushback.jsx).
 *
 * The fields are the ones the customer gave on the portal's loan form (portal-loan-applications.mjs
 * checkedApplication); the item shape is the one the portal's return-for-correction already uses
 * (`field_key`, `remark`; PortalActionDialogs.jsx).
 */
export const PUSHBACK_FIELDS = [
  { key: "requestedAmount", label: "Loan amount" },
  { key: "tenureMonths", label: "Tenure" },
  { key: "startDate", label: "Start date" },
  { key: "purpose", label: "Purpose" },
  { key: "collateral", label: "Securities offered" },
  { key: "remarks", label: "Remarks" },
];
export const PUSHBACK_MIN = 10;
export const PUSHBACK_MAX = 1000;
export const PUSHBACK_ITEM_MAX = 300;

/* The pushback's state on the application's origin record (origin.pushback.status). */
export const PUSHBACK_STATUS = { returned: "Returned to Customer", resubmitted: "Resubmitted by Customer" };
