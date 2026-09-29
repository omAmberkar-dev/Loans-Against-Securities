/*
 * Shorthand for one field of a form definition: name, label and any options.
 */
export const nf = (name, label, extra = {}) => ({ name, label, ...extra });
