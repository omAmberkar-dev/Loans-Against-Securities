/*
 * Every call the frontend makes to the server, by name. Pages and forms use these rather
 * than building URLs, so the API surface is readable in one file (server/routes/index.mjs
 * is its other half).
 */
import { request } from "./client.js";

// Session
export const getHealth = () => request("/health");
export const getCurrentUser = () => request("/me");
export const signIn = (username, password) =>
  request("/login", { username, password });
export const signOut = () => request("/logout", {});

// Workspace
export const getWorkspace = () => request("/state");
export const getScenario = (shock) => request(`/scenario?shock=${shock}`);
export const getSanctions = () => request("/sanctions");
// SAP pick lists for the loan application (ZFS_LAS_SANC_2026_SRV).
export const getCompanyCodes = () => request("/sap/company-codes");
export const getBusinessPartners = () => request("/sap/business-partners");
// Collateral master maintenance (ZFS_SD_TRMSECCLASS); writes go through runCommand.
export const getProductTypes = () => request("/sap/product-types");
export const getSanctionCollateralTypes = () => request("/sap/sanction-collateral-types");
export const getDrawdownProductTypes = () => request("/sap/drawdown-product-types");
export const getDrawdowns = () => request("/sap/drawdowns");
export const getFeeFlowTypes = () => request("/sap/fee-flow-types");
export const getCollateralMaster = () => request("/sap/collateral-master");
// The dues of a month (T008) for the checker's allocation; the month (YYYY-MM) is required.
export const getAllocationDues = ({ month, customer = "", sanction = "", disbursement = "" }) =>
  request(`/sap/allocation-dues?${new URLSearchParams({ month, customer, sanction, disbursement })}`);
// Request customer account (Customer onboarding → New customer); nothing it sends is stored.
const VENDOR = "/vendor-request";
export const sendEmailVerification = (email) =>
  request(`${VENDOR}/email-verification/send`, { email });
export const verifyEmailOtp = (verificationId, otp) =>
  request(`${VENDOR}/email-verification/verify-otp`, { verification_id: verificationId, otp });
export const getEmailVerificationStatus = (verificationId) =>
  request(`${VENDOR}/email-verification/status?id=${encodeURIComponent(verificationId)}`);
export const verifyGstin = (gstin) =>
  request(`${VENDOR}/gstin?gstin=${encodeURIComponent(gstin)}`);
export const lookupPincode = (pin) => request(`${VENDOR}/pincode?pin=${encodeURIComponent(pin)}`);
export const submitVendorRequest = (payload) => request(`${VENDOR}/submit`, payload);
// The open dues (T008) of a company code up to a key date, for the allocation waterfall.
export const getAllocationBook = (companyCode, keyDate) =>
  request(`/sap/allocation-book?${new URLSearchParams({ companyCode, keyDate })}`);
export const runCommand = (action, payload) =>
  request("/command", { action, payload });

