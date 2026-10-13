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
import { check, find, id, own, text, today } from "../validation.mjs";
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
  customerApprove(s, u, b) {
    const c = find(s.customers, b.id);
    own(u, c);
    check(c.status === "In review", "Customer must be in review.");
    c.status = "Verified";
    c.verifiedBy = u.username;
    /* The code is the customer's own commercial identifier and is allocated here,
       not at creation: a draft that never passes KYC should not consume one. */
    if (!c.customerCode) c.customerCode = allocateCustomerCode(s);
  },
  /*
   * The operations team's own acceptance, independent of the credit checker's KYC
   * review. This is the stage that creates the customer in SAP; `pre` carries the
   * result of that call, which prepareCommand in controllers/command.controller.mjs made before the
   * transaction opened, because a 30-second network round trip must not be held
   * inside BEGIN IMMEDIATE. No business partner from SAP, no approval.
   */
  customerOpsApprove(s, u, b, { pre }) {
    const c = find(s.customers, b.id);
    check(
      c.status === "Verified",
      "Customer must be verified by a checker first.",
    );
    check(
      u.username !== c.createdBy && u.username !== c.verifiedBy,
      "Maker, checker and operations approver must be different users.",
    );
    // A customer linked from a loan application keeps the business partner it came with.
    const partner = pre?.sapCustomer || c.sapCustomer;
    check(partner, "SAP did not return a business partner, so the customer was not approved.");
    c.status = "Ops approved";
    c.opsApprovedBy = u.username;
    c.sapCustomer = partner;
    if (pre?.sapCustomer)
      audit(
        s,
        u,
        "SAP_CUSTOMER_CREATED",
        c.id,
        `${pre.sapCustomer}${pre.adopted ? " (existing partner adopted)" : ""}`,
      );
  },
  customerOpsReject(s, u, b) {
    const c = find(s.customers, b.id);
    check(
      c.status === "Verified",
      "Only a verified customer can be rejected here.",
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
