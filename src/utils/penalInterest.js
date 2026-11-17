/*
 * A sanction's Penal interest (% p.a., ZFS_LAS_WEB_T001 PenalInterest; the DPD amounts are worked out
 * at it, services/dpd-charges.mjs). 18% unless the LAS maker sets another (2026-11-17): it is the
 * maker's to change on the New / Edit / Edit & Resubmit application form; nobody else changes it (the
 * checker sees it read-only, and an application from the Customer Onboarding portal always takes the
 * default: integrations/portal-las-forms.mjs). One rule for the server and the screens.
 */
export const DEFAULT_PENAL_INTEREST = 18;
export const MAX_PENAL_INTEREST = 50;
/* The form's text for a rate: "18%". */
export const penalText = (rate) => `${rate}%`;
