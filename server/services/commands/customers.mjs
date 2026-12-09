/*
 * Command handlers for customer onboarding: capture, documents, dedupe, KYC and
 * operations approval.
 *
 * Each handler receives the workspace (s), the signed-in user (u) and the request
 * payload (b), and mutates the workspace in place. It returns the id of the record it
 * created when that differs from b.id; commands/index.mjs audits and returns it.
 */
import { audit } from "../ledger.mjs";
import { allocateCustomerCode } from "../policy.mjs";
import { check, find, id, localStamp, own, text, today } from "../validation.mjs";
import { assertValidRequest } from "../vendor-request.mjs";
import { CORRECTION_AREAS, MIN_REASON_LENGTH, joinPhone } from "../vendor-request-rules.mjs";
/* What a Request customer account keeps beside its own id (also read by the SAP mapping). */
function requestFields(v) {
  const { accurateDeclaration, termsDeclaration, ...values } = v;
  return {
    name: String(v.vendorLegalName).trim(),
    type: v.vendorType,
    pan: String(v.pan).trim().toUpperCase(),
    email: String(v.vendorEmail).trim().toLowerCase(),
    phone: joinPhone(v.vendorPhoneCode, v.vendorPhone),
    values,
  };
}
/* The rule customerCreate already has (one customer per PAN), for requests: the same customer
   again, by a double click or a second try, is refused with the request already there. A
   Pending, Returned or Approved request blocks it; a Rejected one is final and does not. */
function assertNoOtherRequest(s, panValue, exceptId) {
  const pan = String(panValue).trim().toUpperCase();
  const same =
    (s.customerRequests || []).find((x) => x.pan === pan && x.id !== exceptId && x.status !== "Rejected") ||
    s.customers.find((c) => c.pan === pan);
  if (!same) return;
  const state =
    same.status === "Approved" ? "already approved" : same.status === "Returned" ? "already returned for correction" : same.status === "Pending" ? "already pending approval" : "already in the directory";
  check(false, `A customer request for this PAN is ${state} (${same.id}).`);
}
/* One line of a request's history, newest last: who did what, when, and why. */
function record(r, u, event, detail, at = localStamp()) {
  (r.history ||= []).push({ event, by: u.username, at: `${at.date} ${at.time}`, detail });
}
export const customerCommands = {
  customerCreate(s, u, b) {
    let entity;
    const pan = text(b.pan, "PAN").toUpperCase();
    check(
      /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan),
      "PAN must contain 5 letters, 4 digits and 1 letter.",
    );
    check(
      !s.customers.some((c) => c.pan === pan),
      "A customer with this PAN already exists.",
    );
    check(
      ["Individual", "Corporate"].includes(b.type),
      "Choose a customer type.",
    );
    check(
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email || ""),
      "Enter a valid email.",
    );
    check(/^\d{10}$/.test(b.phone || ""), "Enter a 10-digit phone number.");
    check(/^\d{6}$/.test(b.pincode || ""), "Enter a six-digit pincode.");
    const c = {
      id: id("CUS"),
      name: text(b.name, "Customer name"),
      pan,
      type: b.type,
      email: b.email,
      phone: b.phone,
      address: text(b.address, "Address"),
      city: text(b.city, "City"),
      state: text(b.state, "State"),
      pincode: b.pincode,
      gst: b.gst || "",
      tan: b.tan || "",
      lei: b.lei || "",
      dematBank: text(b.dematBank, "Demat bank"),
      dpId: text(b.dpId, "DP ID"),
      dematId: text(b.dematId, "Demat account"),
      status: "Draft",
      dedupe: "Pending",
      documents: [],
      createdBy: u.username,
      createdAt: today(),
      customerCode: "",
      sapCustomer: "",
      verifiedBy: "",
      opsApprovedBy: "",
    };
    s.customers.push(c);
    entity = c.id;
    return entity;
  },
  /*
   * Request customer account, sent by the maker: the form's values are checked again here
   * (the same rules the screen used) and kept as a Pending request for the checker. The
   * request is a record of its own, not yet a customer: nothing reaches the directory or SAP.
   */
  customerRequestSubmit(s, u, b) {
    assertValidRequest(b);
    assertNoOtherRequest(s, b.values.pan);
    const at = localStamp();
    const r = {
      id: id("CR"),
      ...requestFields(b.values),
      documents: b.documents || {},
      status: "Pending",
      createdBy: u.username,
      createdAt: today(),
      approvedBy: "",
      approvedAt: "",
      history: [],
    };
    record(r, u, "Submitted", "", at);
    (s.customerRequests ||= []).unshift(r);
    return r.id;
  },
  /*
   * The checker sends a request back to its maker for correction. Unlike a rejection it is not
   * final: the request keeps its id and data, leaves the checker's Pending list, and the maker
   * can edit and resubmit it (customerRequestResubmit). The remarks are required; the areas are
   * the form's own parts and optional.
   */
  customerRequestReturn(s, u, b) {
    const r = find(s.customerRequests || [], b.id);
    own(u, r);
    check(r.status === "Pending", "Only a pending request can be returned for correction.");
    const remarks = text(b.remarks, "Correction remarks");
    check(remarks.length >= MIN_REASON_LENGTH, `Enter correction remarks of at least ${MIN_REASON_LENGTH} characters.`);
    const items = (Array.isArray(b.items) ? b.items : []).filter((x) => CORRECTION_AREAS.includes(x));
    const at = localStamp();
    r.status = "Returned";
    r.returnRemarks = remarks;
    r.returnItems = [...new Set(items)];
    r.returnedBy = u.username;
    r.returnedAt = `${at.date} ${at.time}`;
    record(r, u, "Returned for correction", [remarks, r.returnItems.length ? `Areas: ${r.returnItems.join(", ")}` : ""].filter(Boolean).join(" · "), at);
  },
  /*
   * The checker's rejection: final. The reason is kept on the request and goes to the customer
   * by email (the controller); a rejected request can no longer be edited, returned or approved.
   */
  customerRequestReject(s, u, b) {
    const r = find(s.customerRequests || [], b.id);
    own(u, r);
    check(r.status === "Pending", "Only a pending request can be rejected.");
    const reason = text(b.reason, "Rejection reason");
    check(reason.length >= MIN_REASON_LENGTH, `Enter a rejection reason of at least ${MIN_REASON_LENGTH} characters.`);
    const at = localStamp();
    r.status = "Rejected";
    r.rejectionReason = reason;
    r.rejectedBy = u.username;
    r.rejectedAt = `${at.date} ${at.time}`;
    record(r, u, "Rejected", reason, at);
  },
  /*
   * The maker corrects a returned request and sends it again: the SAME request (same id, no
   * second record) is updated with the corrected values and goes back to Pending for the
   * checker. Only the maker who sent it can do this, and only while it is Returned. The
   * checker's remarks stay in the request's history; the active return is cleared.
   */
  customerRequestResubmit(s, u, b) {
    const r = find(s.customerRequests || [], b.id);
    check(u.username === r.createdBy, "Only the maker who sent this request can correct and resubmit it.");
    check(r.status === "Returned", "Only a returned request can be corrected and resubmitted.");
    assertValidRequest(b);
    assertNoOtherRequest(s, b.values.pan, r.id);
    const at = localStamp();
    Object.assign(r, requestFields(b.values));
    // New attachments replace the old ones; none attached keeps what was there.
    if (b.documents && Object.keys(b.documents).length) r.documents = b.documents;
    r.status = "Pending";
    r.returnRemarks = "";
    r.returnItems = [];
    r.returnedBy = "";
    r.returnedAt = "";
    record(r, u, "Resubmitted", "", at);
  },
  /*
   * The checker's approval. In live mode `pre` carries the SAP business partner the controller
   * created (or adopted) before this transaction opened, so the request becomes Approved only
   * once SAP has it. The SAP number is kept beside the request's own id, never in place of it.
   * In simulation there is no `pre` and a local reference is written instead.
   */
  customerRequestApprove(s, u, b, { pre } = {}) {
    const r = find(s.customerRequests || [], b.id);
    own(u, r);
    check(r.status === "Pending", "Only a pending request can be approved.");
    const at = localStamp();
    r.status = "Approved";
    r.approvedBy = u.username;
    r.approvedAt = `${at.date} ${at.time}`;
    r.sapCustomer = pre?.sapCustomer || r.sapCustomer || `SIM-C-${r.id}`;
    r.sapStatus = pre?.sapCustomer ? (pre.adopted ? "Adopted" : "Created") : "Simulated";
    r.sapAt = `${at.date} ${at.time}`;
    record(r, u, "Approved", `SAP customer ${r.sapCustomer}`, at);
    if (pre?.sapCustomer)
      audit(s, u, "SAP_CUSTOMER_CREATED", r.id, `${pre.sapCustomer}${pre.adopted ? " (existing partner adopted)" : ""}`);
  },
  documentAdd(s, u, b) {
    const c = find(s.customers, b.id);
    check(
      ["Draft", "In review"].includes(c.status),
      "Documents are locked for a verified customer.",
    );
    check(
      [
        "PAN",
        "Address proof",
        "COI",
        "MOA",
        "Agreement",
        "Collateral",
      ].includes(b.type),
      "Choose a document type.",
    );
    check(
      typeof b.content === "string" && b.content.length < 2800000,
      "Document must be below 2 MB.",
    );
    const buf = Buffer.from(b.content, "base64");
    check(
      buf.length > 0 && buf.length <= 2 * 1024 * 1024,
      "Document must be below 2 MB.",
    );
    check(
      ["application/pdf", "image/png", "image/jpeg"].includes(b.mime),
      "Upload a PDF, PNG or JPEG.",
    );
    check(
      b.mime === "application/pdf"
        ? buf.subarray(0, 5).toString() === "%PDF-"
        : b.mime === "image/png"
          ? buf
              .subarray(0, 8)
              .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
          : buf[0] === 255 && buf[1] === 216 && buf[2] === 255,
      "Document contents do not match its file type.",
    );
    c.documents.push({
      id: id("DOC"),
      name: text(b.name, "File name"),
      type: b.type,
      mime: b.mime,
      content: b.content,
      uploadedAt: today(),
    });
  },
  customerDedupe(s, u, b) {
    const c = find(s.customers, b.id);
    check(
      c.status === "Draft",
      "Dedupe is only available for draft customers.",
    );
    c.dedupe = s.customers.some(
      // A customer linked from SAP starts with no PAN or demat id; blanks are not a match.
      (x) =>
        x.id !== c.id &&
        ((c.pan && x.pan === c.pan) || (c.dematId && x.dematId === c.dematId)),
    )
      ? "Duplicate"
      : "Clear";
  },
  customerSubmit(s, u, b) {
    const c = find(s.customers, b.id);
    check(
      c.status === "Draft" && c.dedupe === "Clear",
      "Complete the local dedupe check first.",
    );
    const needed =
      c.type === "Corporate"
        ? ["PAN", "Address proof", "COI", "MOA"]
        : ["PAN", "Address proof"];
    check(
      needed.every((t) => c.documents.some((d) => d.type === t)),
      `Upload ${needed.join(", ")} documents first.`,
    );
    c.status = "In review";
    c.createdBy = u.username;
  },
  /*
   * The checker's approval finishes onboarding (human, 2026-12-09: the operations approval was
   * dropped; a checkerL2 step may be assigned later, docs/ROLE-BASED-USERS.md). This is the stage
   * that creates the customer in SAP; `pre` carries the result of that call, which prepareCommand in
   * controllers/command.controller.mjs made before the transaction opened, because a 30-second
   * network round trip must not be held inside BEGIN IMMEDIATE. No business partner, no approval.
   * The status is "Ops approved", the name every later gate (kycDone, the workspace) reads.
   */
  customerApprove(s, u, b, { pre } = {}) {
    const c = find(s.customers, b.id);
    own(u, c);
    check(c.status === "In review", "Customer must be in review.");
    // A customer linked from a loan application keeps the business partner it came with.
    const partner = pre?.sapCustomer || c.sapCustomer;
    check(partner, "SAP did not return a business partner, so the customer was not approved.");
    c.status = "Ops approved";
    c.verifiedBy = u.username;
    c.verifiedRole = u.role;
    c.sapCustomer = partner;
    /* The code is the customer's own commercial identifier and is allocated here,
       not at creation: a draft that never passes KYC should not consume one. */
    if (!c.customerCode) c.customerCode = allocateCustomerCode(s);
    if (pre?.sapCustomer)
      audit(
        s,
        u,
        "SAP_CUSTOMER_CREATED",
        c.id,
        `${pre.sapCustomer}${pre.adopted ? " (existing partner adopted)" : ""}`,
      );
  },
  /* The checker's rejection of a customer in review: back to the maker as a draft, with remarks.
     The rejection fields keep their old names (opsRejection…), as saved customers carry them. */
  customerReject(s, u, b) {
    const c = find(s.customers, b.id);
    own(u, c);
    check(
      c.status === "In review",
      "Only a customer in review can be rejected.",
    );
    const reason = text(b.reason, "Rejection reason");
    check(reason.length >= 5, "Enter a rejection reason of at least five characters.");
    // The remarks go back to the maker with the customer (human, 2026-10-13).
    c.opsRejectionReason = reason;
    c.opsRejectedBy = u.username;
    c.opsRejectedOn = today();
    c.status = "Draft";
    c.dedupe = "Pending";
    c.verifiedBy = "";
  },
};
