/*
 * SAP's ALPHA conversion on the server (src/utils/sapNumber.js holds the same rules for
 * the screens): alphaIn pads a number of digits only to its SAP field length before LAS
 * sends it as a key or a partner; alphaOut drops the zeros for a message a user reads.
 */
export { alphaIn, alphaOut } from "../../../src/utils/sapNumber.js";
