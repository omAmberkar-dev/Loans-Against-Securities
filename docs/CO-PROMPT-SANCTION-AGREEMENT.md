# Prompt for the Customer Onboarding team: the sanction agreement, signed on the portal

> **SUPERSEDED (2026-11-18).** The integration is now contract v2: LAS Central is the system of record and
> the portal is stateless. The contract is `LAS-Customer-Onboarding/docs/LAS-AGREEMENT-INTEGRATION.md`
> (Central pushes an HMAC-signed `las.agreement.sent.v1`; the portal reads and posts at
> `/api/integrations/customer-portal/v1` with X-Integration-Key; agreement ids are `<company>-<srNo>-<version>`;
> no decline). The `/api/customer-portal/agreements*` routes described below no longer exist. Kept for history.

> Hand this to the Customer Onboarding (portal) team as it is. It describes only the portal's side.
> LAS builds its own side (docs/LAS-PROMPT-SANCTION-AGREEMENT.md); nothing here asks the portal to
> change LAS or SAP.

---

## Context: the new sanction flow (2026-11-17)

The Loans Against Securities (LAS) sanction process changes:

1. **Application.** The customer applies on the portal (as today: `POST /api/customer-portal/loan-applications`
   on LAS), or the LAS maker raises it. The LAS maker completes it, adds the fees and charges, and
   sends it to the LAS checker.
2. **Checker approval.** The checker sees the **Dossier** (customer details, sanction details,
   collateral details, fees) and approves. No facility is created yet, and no collateral is pledged
   yet.
3. **Agreement to the customer.** On that approval LAS makes the **loan agreement** (a PDF) and
   offers it to the customer on the portal.
4. **The customer signs it on the portal.** The portal sends the signed agreement back to LAS.
   **This is the portal's new work.**
5. **LAS then:**
   - saves the signed agreement and the Dossier;
   - starts the collateral pledging with TPI at once;
   - creates the facility (the Sanction No) in SAP once TPI has pledged the collateral.
   The customer can draw down only after that.

The portal is only the place where the customer reads, signs or declines the agreement. LAS keeps
the record of it: the portal stores nothing of the loan beyond what it needs to show the screen.

## What the portal must build

### 1. Read the customer's agreements from LAS (pull)

LAS serves them, with the same `X-Portal-Key` header as every other `/api/customer-portal/*` call,
scoped to one portal customer:

```
GET  {LAS}/api/customer-portal/agreements?portalId=<portal customer id>
→ 200 {
    agreements: [{
      agreementId,          // LAS's id: "<companyCode>/<srNo>/<version>", e.g. "1000/10000123/1"
      applicationRef,       // the Request Id the customer already sees on "My loans"
      status,               // "awaiting_signature" | "signed" | "declined" | "expired" | "withdrawn"
      offeredAt, expiresAt, // ISO date-times; LAS refuses a signature after expiresAt
      summary: {            // for the portal's card, not for signing
        sanctionAmount, currency, startDate, endDate, penalInterest,
        fees: [{ name, amount }], collateral: [{ security, isin, quantity, value }]
      },
      reference,            // "AGR/LAS/1000/10000123/V1", printed on every page of the PDF
      documentSha256,       // SHA-256 (hex) of the PDF as LAS offers it
      signatureBlock,       // { page, x, y, width, height }: the EMPTY signing area reserved for the
                            // customer, in PDF points with the origin at the page's bottom-left
      signedAt, declinedAt, declineReason
    }]
  }

GET  {LAS}/api/customer-portal/agreements/content?portalId=&agreementId=&disposition=inline|attachment
→ 200 application/pdf     (the agreement to sign; the signed copy once signed)
```

- Poll the list when the customer opens **My loans** and when the portal receives the notice below.
  Do not cache the PDF longer than the customer's session.
- A customer only ever sees their own agreements: always send the logged-in customer's portal id;
  LAS refuses another customer's agreement with 404.

### 2. Tell the customer: the notice LAS sends

LAS sends a Notification Center notice through the existing push (`POST {portal}/las/notifications`,
deduplicated on `source_key`), as it already does for other events:

| source_key                          | When                       | Text (LAS writes it)                                    |
| ----------------------------------- | -------------------------- | ------------------------------------------------------- |
| `agreement-offered:<agreementId>`   | the checker approved       | "Your loan agreement is ready to sign"                  |
| `agreement-signed:<agreementId>`    | LAS took the signature     | "Agreement received. We are pledging your securities."  |
| `facility-created:<companyCode>/<srNo>` | SAP created the facility | "Your loan is active: Sanction No …"                    |

The offer's notice reaches the existing notification route. It has:

- `type: "agreement"`;
- `doc_kind: "agreement"`;
- `doc_id: <agreementId>`;
- `application_ref: "<companyCode>-<srNo>"`;
- the agreement PDF in `attachments`, as other notices carry their memo.

The portal must:

- accept `type: "agreement"`;
- link a notice with `doc_kind: "agreement"` to the signing screen below for `doc_id`.

The facility's notice is the existing `type: "memo"` notice, with `doc_kind: "sanction"`. It is
sent when SAP creates the facility.

The **My loans** journey (`GET /api/customer-portal/journey`) now also returns these stages:

| Stage               | Meaning                                    |
| ------------------- | ------------------------------------------ |
| `agreement_to_sign` | the agreement is waiting for the signature |
| `pledging`          | signed; the securities are being pledged   |
| `activating`        | pledged; the facility is being created     |

It also returns these steps:

- `agreement_offered`
- `agreement_signed`
- `pledged`

Each has its own label, so the portal shows `stageLabel` / `label` as given.

### 3. The signing screen

On **My loans**, an application with an agreement `awaiting_signature` shows **Review and sign**:

1. Show the PDF in full (inline viewer, with Download). The **Sign** button stays disabled until
   the customer has scrolled to the end, and has ticked "I have read and agree to the terms of this
   agreement".
2. **The customer's signature** is made as the DSA app's partner signing does
   (DSA-APP `src/signature-input.jsx`), in one of three ways:
   - **Draw** it;
   - **Type** the name, in a choice of script styles;
   - **Upload** an image (PNG or JPEG, up to 400 KB).
   Every way gives a transparent PNG, cropped to the ink.
3. **Sign** asks for an OTP, sent to the customer's registered mobile, using the portal's existing
   OTP service:
   - 6 digits, valid for 10 minutes, resend after 60 seconds;
   - at most 5 attempts;
   - the mobile is the one on the customer's record, never one the browser supplies.
   A wrong or expired OTP signs nothing.
4. On a correct OTP the portal:
   - recomputes the SHA-256 of the PDF it showed and checks it equals `documentSha256`. On a
     mismatch, it signs nothing and asks the customer to reload;
   - **stamps the signature into `signatureBlock`**: on that page, scaled to fit the box, keeping
     its aspect ratio, and changing nothing else on any page. This is as DSA-APP
     `engine/pdfsign.py` stamps the partner's signature into its reserved area;
   - **appends one certificate page** at the end. It shows:
     - the agreement `reference` and id;
     - the customer's name and portal id;
     - "Signed electronically: drawn / typed / uploaded signature, verified by OTP";
     - the masked mobile and the OTP reference;
     - the date and time (IST);
     - the IP address and user agent;
     - the SHA-256 of the original PDF.
   - **There is no countersignature.** The agreement has one signing area, the Borrower's. The
     Lender does not sign it: its sanction is its acceptance (the Execution clause). Do not add
     the DSA app's internal countersign step.
   - Aadhaar eSign or DocuSign can replace the OTP later without changing LAS's API: only `method`
     changes;
   - sends it to LAS (section 4) and shows "Signed. We will let you know when your loan is active."
5. **Decline** (with a reason from a short list plus free text) sends the decline to LAS (section 4).
6. When the agreement has expired, been withdrawn or already been signed, the portal shows that
   state and no button.

### 4. Send the signature (or the decline) to LAS

```
POST {LAS}/api/customer-portal/agreements/sign        (X-Portal-Key)
{
  portalId, agreementId,
  originalSha256,             // must equal documentSha256 from the list
  signedPdf,                  // base64 of the stamped PDF (≤ 10 MB)
  signedPdfSha256,
  signer: { name, mobileMasked, emailMasked },
  method: "draw" | "type" | "upload",   // how the signature was made, verified by OTP (later "aadhaar-esign")
  otpReference, signedAt,     // ISO date-time
  ip, userAgent
}
→ 200 { status: "signed", agreementId, pledging: "initiated" | "pending" }
→ 409 already signed / declined / expired / withdrawn, or originalSha256 does not match
→ 404 not this customer's agreement
→ 422 a field is missing or the PDF is not a PDF

POST {LAS}/api/customer-portal/agreements/decline     (X-Portal-Key)
{ portalId, agreementId, reason, remarks }
→ 200 { status: "declined" }
```

- **Idempotent.** Retry a sign that did not get an answer with the same body. LAS answers `200`
  with the existing result when the same agreement was already signed with the same
  `signedPdfSha256`, and never takes a second signature.
- On `409`, re-read the list and show its state. Do not resend.
- Treat a `5xx` or a timeout as "not yet received". Keep the signed PDF in the customer's session
  and retry, up to 3 times with backoff, then show "We could not send your signature; please try
  again". Do not keep the signed PDF after a `200`.
- Never put the PDF, the OTP or the signer's details in logs. Log only `agreementId`, the status
  and the HTTP code.

### 5. What the portal must not do

- It must not create, change or read anything in SAP or TPI. LAS does both.
- It must not generate the agreement text. LAS generates the PDF, and the portal only shows and
  stamps it.
- It must not start pledging. LAS starts it when it receives the signature.

## Acceptance checks

1. When the LAS checker approves, the customer sees the notice and the agreement within a minute.
2. Sign stays disabled until the customer has scrolled to the end and ticked the box, and a wrong
   OTP signs nothing.
3. The signed PDF opens in a PDF reader:
   - the customer's signature sits inside `signatureBlock` on its page;
   - nothing else on the original pages moved;
   - the certificate page is the last page;
   - there is no Lender signature and no second signing step.
4. A sign retried after a timeout gives one signature in LAS.
5. After the agreement expires, the portal shows Expired and LAS refuses the sign with 409.
6. A decline shows as Declined, and the LAS checker sees the reason.
7. A second customer cannot list or open the first customer's agreement.
