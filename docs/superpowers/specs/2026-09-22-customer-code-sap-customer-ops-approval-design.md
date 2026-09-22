# Customer code, SAP customer creation, operations approval and DSA typography

Design, 2026-09-22. Covers change requests 1–5. Request 6 (collateral details) is
deliberately excluded and will be specified separately.

| # | Request | Section |
| --- | --- | --- |
| 1 | Keep the customer code as a separate column wherever tables show a customer | 6 |
| 2 | Customer onboarding should create an SAP customer | 3, 4 |
| 3 | Match the font and text sizes of the DSA application | 7 |
| 4 | Create the SAP customer through the standard SAP customer-creation API | 3, 4 |
| 5 | Customer onboarding should go through an operations-team approval | 5 |

Requests 2 and 4 are one requirement stated twice and are designed once.

## 1. Context

LAS Central onboards a customer through `Draft → In review → Verified`, implemented as
`customerCreate` / `customerSubmit` / `customerApprove` in `server/domain.mjs`. On approval
it stamps a simulated reference, `c.sapRef = \`SIM-BP-${c.id}\`` (`server/domain.mjs:807`).
Nothing in the repository contacts SAP; `docs/integrations.md` states this as a guarantee.

The sibling application `D:/SAP Tool/SAP - DSA Application` does contact SAP. It creates a
real FI **vendor** against `API_BUSINESS_PARTNER` on NIIF DS4 client 100, and its design,
transport, idempotency and failure handling were verified end to end against that system on
2026-09-19 (`SAP - DSA Application/docs/SAP-INTEGRATION.md`). This work ports that proven
path to LAS and changes the object from a vendor to a **customer**.

### 1.1 Probe findings

A read-only probe of `API_BUSINESS_PARTNER` on DS4 client 100 was run on 2026-09-22 for this
design. Every request was a GET; nothing was created. Findings, which replace assumption:

| Question | Answer |
| --- | --- |
| Is `A_Customer` creatable? | **No** — `sap:creatable="false"`, exactly like `A_Supplier`. A customer exists only as a deep insert on `A_BusinessPartner` through `to_Customer`. |
| Customer navigation properties | `to_Customer`, `to_CustomerCompany`, `to_CustomerSalesArea`, `to_CustomerTaxGrouping`, `to_CustomerText`, `to_CustomerDunning`, `to_CustomerUnloadingPoint` |
| Business partner role | `FLCU00`. No `FLCU01` found on any sampled customer. |
| `BusinessPartnerGrouping` (organisation) | `7000` — 194 of 200 sampled customer BPs |
| `CustomerAccountGroup` | `7000` — 193 of 200 sampled |
| Numbering under grouping 7000 | BP number equals customer number (`700000000`, `700000001`, …) |
| `CompanyCode` | `1000` — the same company code DSA uses for vendors |
| `ReconciliationAccount` | `106040` — 142 of 200 customers on company code 1000. **Not** the payables account `205000` DSA uses for vendors. |
| Tax types in use | `IN3` (GSTIN) on 195 of 200 BPs, `IN2` (PAN) on 5. DSA writes PAN as `IN2` and GSTIN as `IN3`. |
| Natural persons as customers | **None.** Of 22 natural-person BPs on DS4, zero carry a customer role. |

The last row is the only genuine unknown and is handled explicitly in section 4.5.

### 1.2 Reachability

`vhnlqds4ap01.sap.niififl.in` is internal to the NIIF network and resolves only via the
`hosts` entry `10.40.1.33`. It is reachable only while the Fortinet VPN tunnel is up. Off the
tunnel the TCP connection times out, which the transport reports as status 502. No part of
LAS may treat SAP unreachability as a failure of onboarding.

## 2. Scope

**In scope:** requests 1–5 as described above.

**Explicitly out of scope,** and not to be introduced while implementing this spec:

- Request 6, collateral details.
- Gating `proposalCreate` (or any lending action) on the new operations approval. The request
  concerns onboarding only. Adding such a gate would silently change existing behaviour.
- Any SAP call other than business-partner read and create. Journal and posting references
  stay simulated, and `docs/integrations.md` keeps saying so for those.
- Replacing the demo users with enterprise identity, and every other production-readiness
  item already listed in `README.md`.

## 3. Data model

### 3.1 New fields on a customer

| Field | Type | Meaning | Assigned |
| --- | --- | --- | --- |
| `customerCode` | string | LAS business code, e.g. `LASC-000147` | When a checker verifies KYC |
| `sapCustomer` | string | SAP customer/BP number, or `SIM-C-<id>` in simulation | When operations approves |
| `verifiedBy` | string | Username of the verifying checker | When a checker verifies KYC |
| `opsApprovedBy` | string | Username of the approving operations user | When operations approves |
| `city` | string | Address city | At creation |
| `state` | string | Address state, free text | At creation |
| `pincode` | string | Six-digit postal code | At creation |

`customerCode` and `sapCustomer` are separate values with separate lifetimes, mirroring DSA's
`dsaCode` (issued at KYC verification) and `vendorCode` (issued at the final stage). The
existing `id` (`CUS-xxxxxxxx`) remains the internal identifier and the SAP idempotency key.

`sapRef` is retired. `migrate()` copies any existing `sapRef` into `sapCustomer` and deletes
it.

### 3.2 Customer code allocation

`customerCode` is sequential, not random, because it is a business identifier people read and
quote: `LASC-` followed by a six-digit zero-padded counter. The counter lives at
`s.counters.customerCode`, created by `migrate()` at 0 and incremented inside the same
transaction that verifies the customer, so no two customers can take the same code.

This differs from the existing `id()` helper (`server/domain.mjs:32`), which is random. The
difference is intentional; `id()` is not changed.

### 3.3 Address fields

LAS holds an address as one free-text string. SAP requires `Country`, `Region`, `CityName`
and `PostalCode` as separate values, and `Region` is an SAP state key from T005S, which is
**not** the state code inside a GSTIN (Maharashtra is `13` in SAP and `27` in a GSTIN).

Therefore `city`, `state` and `pincode` are added to the customer record and to the
onboarding form, all required, with `pincode` validated as six digits. The existing `address`
string becomes the street line. This is a prerequisite of request 4, not an enhancement.

### 3.4 Migration

`POLICY_VERSION` is bumped and `migrate()` gains, per `README.md`'s rule that a workspace
saved by an earlier version will not carry new fields:

1. `s.counters.customerCode ??= 0`.
2. For each customer: `sapCustomer ??= sapRef`, then `delete c.sapRef`.
3. For each customer with `status === "Verified"`: set `status = "Ops approved"` and
   `opsApprovedBy = "migrated"`. Without this the seeded customers, which are `Verified`,
   would sit behind a gate no historical user ever passed and the demo would stall.
4. For each customer without a `customerCode`, allocate one from the counter, so existing
   records show a code rather than a dash.
5. `city`, `state` and `pincode` default to `""` on existing customers. They are required for
   *new* customers and for any live SAP creation, but an old record must not become
   unreadable. A customer with an empty `state` cannot be created in SAP and is refused at
   that point with a message naming the missing field, not at load time.

### 3.5 Seed data

`migrate()` fixes workspaces saved by an earlier version. It does not fix `server/seed.mjs`,
which builds a *fresh* workspace and must be updated in step, or a new installation and an
upgraded one would disagree.

Seeded customers currently carry `status: i < 3 ? "Verified" : "Draft"` and
`sapRef: i < 3 ? \`SIM-BP-100${i + 1}\` : ""` (`server/seed.mjs:89,94`). These become
`status: "Ops approved"`, `sapCustomer: \`SIM-C-100${i + 1}\``, an allocated `customerCode`,
`verifiedBy`/`opsApprovedBy` of `"seed-checker"` and `"seed-operations"`, and illustrative
`city`, `state` and `pincode` values. The states chosen must exist in
`config/sap-regions.json`, so that a demonstration of live mode against a seeded customer
fails on credentials, if at all, rather than on an unmapped state.

The counter `s.counters.customerCode` is seeded past the codes the seed itself allocates, so
the first customer created in the UI does not collide with a seeded one.

## 4. SAP customer creation

### 4.1 Files

| File | Origin |
| --- | --- |
| `server/sap.mjs` | Ported near-verbatim from `SAP - DSA Application/server/sap.mjs` |
| `config/sap-services.json` | New, LAS's own, one `bp` service |
| `config/sap-regions.json` | Ported from DSA |
| `server/customer-sap.mjs` | New; the customer analogue of DSA's `server/vendor.mjs` |

`server/sap.mjs` is ported rather than imported. LAS must not depend on a sibling application
directory at runtime.

### 4.2 Transport contract

Carried over from DSA unchanged, because each rule was learned from a real failure:

- CSRF token fetched before any write; exactly one refetch-and-retry on a 403, a second 403
  being a real authorisation failure.
- **502 is the only status that means the request never completed.** Every other status,
  success or failure, means SAP answered. A 400 on a bad payload is not an outage.
- A non-JSON body is an SAP logon or ICM error page carrying the hostname and possibly
  session detail. It is logged server-side and replaced with a fixed sentence; it never
  reaches the browser.
- Per-service TLS setting; DS4 presents a self-signed certificate, so `tlsVerify` is `false`
  for this service and that is recorded in the config file rather than hidden in code.
- No secret in any config file. `passwordEnv` names `SAP_DS4_100_NIIF_PASSWORD`; a service
  whose variable is unset is marked unavailable rather than crashing the server.

### 4.3 Payload

```
BusinessPartnerCategory       '1' natural person | '2' organisation
BusinessPartnerGrouping       organisation '7000' | person: see 4.5
FirstName / LastName          persons, 40 characters each
OrganizationBPName1..4        organisations, 40 characters each
SearchTerm1                   <LAS customer id>
BusinessPartnerIDByExtSystem  <LAS customer id>        idempotency key, 20 characters
CorrespondenceLanguage        'EN'
to_BusinessPartnerRole        [{ BusinessPartnerRole: 'FLCU00' }]
to_BusinessPartnerAddress     [{ Country: 'IN', Region: <T005S key from state>,
                                 CityName, PostalCode, StreetName, Language: 'EN',
                                 to_EmailAddress, to_MobilePhoneNumber }]
to_BusinessPartnerTax         [{ BPTaxType: 'IN2', BPTaxNumber: <PAN> }]
                              + [{ BPTaxType: 'IN3', BPTaxNumber: <GSTIN> }] when GST present
to_Customer                   { to_CustomerCompany: { results: [
                                 { CompanyCode: '1000',
                                   ReconciliationAccount: '106040' } ] } }
```

Deliberate omissions:

- **No `to_BusinessPartnerBank`.** LAS holds demat details (`dematBank`, `dpId`, `dematId`),
  not a bank account number or IFSC. DSA's bank-missing retry path has no analogue here and
  is not ported.
- **No `to_CustomerSalesArea`.** These are FI-only customers, matching DSA's FI-only vendors.
- **No `CustomerAccountGroup`.** SAP derives it from `BusinessPartnerGrouping` and ignores a
  sent value; DSA learned this for `SupplierAccountGroup`.
- **No `$format` on writes.** DS4 rejects it on writes and accepts it on reads.

All company-code and grouping constants live in one clearly marked block at the top of
`server/customer-sap.mjs`, each annotated as either observed in DS4 on 2026-09-22 or
confirmed by the business. None is an approved FI design, and the file says so.

### 4.4 Idempotency and failure handling

Ported from DSA without relaxation:

1. Before any POST, query
   `A_BusinessPartner?$filter=BusinessPartnerIDByExtSystem eq '<id>'`.
2. A **failed** query throws. "The query failed" must never be read as "the customer does not
   exist", because that falls through to a duplicate-creating POST.
3. More than one match is a 409 naming every business partner found. LAS does not choose
   between them.
4. One match is adopted: the customer already has an SAP customer and no POST is sent.
5. On 502 the outcome is uncertain. LAS **asks SAP what it committed** and never reposts. A
   failed reconciliation query is not read as "nothing was committed" either; it produces a
   message telling the operator to verify in SAP before retrying.

### 4.5 The open value: grouping for a natural person

No natural person on DS4 carries a customer role, so there is no observed value to copy.
Person BPs on DS4 use grouping `3000` (9 of 22), which is what DSA uses for individual
*vendors*, but that is an inference about a different role and is not good enough to write
into a real system.

Therefore:

- `PERSON_GROUPING` is a single named constant with a comment stating it is **unconfirmed**.
- In **live** mode, creating an SAP customer for a customer of type `Individual` is refused
  with a message naming the decision needed. Organisations create normally.
- In **simulation** mode individuals are unaffected.
- The refusal is removed in a one-line change once the SAP team confirms the grouping.

This is a deliberate refusal to guess. An individual customer created under the wrong
grouping takes the wrong number range and account group, and an SAP business partner can be
blocked or archived but never deleted.

### 4.6 Modes

`SAP_MODE` defaults to `simulation`.

| Mode | Behaviour |
| --- | --- |
| `simulation` | No network call. `sapCustomer = \`SIM-C-${c.id}\`` |
| `live`, service configured | Real deep insert as above |
| `live`, service missing or password unset | 503 naming what is missing. It does not silently fall back to simulation. |

`.env.example` gains `SAP_MODE=simulation` and a commented
`# SAP_DS4_100_NIIF_PASSWORD=`. No credential is committed.

### 4.7 Concurrency and transactions

`command()` is synchronous and runs inside `BEGIN IMMEDIATE … COMMIT`
(`server/index.mjs:146-153`). Holding that transaction open across a SAP call of up to 30
seconds would block every other writer, so the SAP call happens before the transaction opens:

```js
const pre = await prepare(read(), u, b.action, b.payload || {});
db.exec("BEGIN IMMEDIATE");
try {
  const s = read();
  const result = command(s, u, b.action, b.payload || {}, pre);
  ...
```

`prepare()` returns `undefined` for every action except `customerOpsApprove`, so no existing
command changes shape or behaviour.

Two consequences, both handled as DSA handles them:

- **Double submission.** An in-memory `Set` of customer ids claims a customer for the
  duration of the call; a second concurrent approval is refused with 409. It is deliberately
  in-memory, not persisted: a crash mid-call then cannot wedge a customer permanently.
- **The orphan case.** SAP may commit while the local transaction is then rejected, because
  another request moved the customer meanwhile. The command re-validates inside the
  transaction, and if it fails, a `SAP_CUSTOMER_ORPHANED` audit row is written in its own
  transaction before the error propagates. An SAP customer that exists must never be
  invisible to LAS.

### 4.8 Audit

Every attempt leaves a row, success or failure:

| Event | When |
| --- | --- |
| `SAP_CUSTOMER_CREATED` | Created, or an existing partner adopted (noted as such) |
| `SAP_CUSTOMER_FAILED` | SAP answered with a business error, or reconciliation was inconclusive |
| `SAP_CUSTOMER_ORPHANED` | SAP committed but the local transaction did not |

## 5. Operations approval

### 5.1 Flow

```
Draft  →  In review  →  Verified  →  Ops approved
          (maker)       (checker)    (operations) ── triggers SAP customer creation
```

`operations` becomes a fifth role in `server/index.mjs:20` and on the login page's role
buttons. The existing `auditor` stays read-only.

### 5.2 Commands

| Command | Roles | Effect |
| --- | --- | --- |
| `customerApprove` (existing) | checker, admin | `Verified`; sets `verifiedBy`; allocates `customerCode`. No longer sets any SAP reference. |
| `customerOpsApprove` (new) | operations, admin | Creates the SAP customer, then sets `Ops approved`, `opsApprovedBy`, `sapCustomer` |
| `customerOpsReject` (new) | operations, admin | Returns the customer to `Draft` with a required reason |

Four-eyes on `customerOpsApprove`: the approving user may be neither `createdBy` nor
`verifiedBy`. `admin` is included in the role list for consistency with every other command
but is not exempt from the four-eyes check — `README.md` already states that admin cannot
approve its own requests.

`customerOpsReject` requires a reason of at least five characters, matching DSA's evidence
rule, and the reason is recorded in the audit trail.

### 5.3 User interface

The customers screen gains an `Ops approved` filter and a summary tile counting customers
awaiting operations. The customer detail modal shows the operations decision, the approver
and the SAP customer number, and offers approve/reject to an operations user. The existing
maker and checker actions are unchanged.

## 6. Customer code columns

`customerCode` and `sapCustomer` become two columns in the `cc` column set
(`src/main.jsx:448`), between the existing `id` and `name` columns. `src/reports.jsx` reuses
this set as `customerColumns`, so the Customer master report picks them up with no further
change.

A `Customer code` column is added to every other table that currently shows a customer name
and no code. The complete set, enumerated rather than described, is the twelve `label:
"Customer"` column definitions in `src/main.jsx`:

| Line | Table |
| --- | --- |
| 412 (`mc`) | Applications |
| 448 (`cc`) | Customers — receives both columns, as above |
| 476 (`lc`) | Loan portfolio |
| 522 (`cols`) | Collateral register |
| 1026 | Approval queue (Requests) |
| 1095 | Receipts |
| 1180 | Invoices |
| 1239 | e-NACH mandates |
| 1436 | Servicing requests |
| 1497 | LTV report |
| 1550 | Margin calls |
| 3086 | Sale estimates |

The first four are shared column sets and are edited once each; the remaining eight are
inline definitions. `src/reports.jsx` builds its own `customer:` values through a local
`customerName` helper (lines 85–133); that helper is extended to resolve the code, which
covers the loan portfolio, invoice and reconciliation reports.

The value is resolved through the existing `customerName`/`customer` helpers, extended to
return the code alongside the name.

Customers with no code yet render `—`, as the existing tables already do for absent values.
CSV exports follow the column definitions and therefore gain the code without separate work.

In the customer detail modal both codes appear as chips beside the id, following DSA's
pattern: `CUS-4A2F9C11 · Code LASC-000147 · SAP 700000042`.

## 7. Typography

Measured values. DSA's are read from `SAP - DSA Application/src/styles.css`, LAS's from
`src/styles.css`.

| Rule | LAS now | DSA, and target |
| --- | --- | --- |
| `table` font-size | 11px | **12px** |
| `th` font-size | 9px | **10px** |
| `th` padding | 12px 16px | **9px 14px** |
| `td` padding | 15px 16px | **10px 14px** |
| `h1` font-size | 24px | **23px** |
| `h2` font-size | 21px | **18px** |
| `input`/`select` min-height | 36px | **32px** |

Already matching and therefore untouched: the 13px root size, the Inter family, `h3` at 13px
and `small` at 11px.

Beyond those named rules, the two applications differ by a consistent one-step shift of the
whole small-text scale. Counting every `font-size` declaration across each application's
stylesheets:

| | 8px | 9px | 9.5px | 10px | 10.5px | 11px | 11.5px | 12px |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| LAS now | 7 | 19 | 3 | **38** | 3 | 31 | 4 | 18 |
| DSA | 1 | 5 | 8 | 24 | 8 | **61** | 20 | 40 |

LAS's most common body size is 10px; DSA's is 11px. So rather than lifting "everything below
11px" — which would be wrong, since DSA legitimately uses 9px in five places and 8px in one —
the scale is shifted one step:

| LAS | Target |
| --- | --- |
| 8px, 9px | 10px |
| 9.5px | 10.5px |
| 10px | 11px |
| 10.5px | 11.5px |
| 11px and above | unchanged, apart from the named rules in the table above |

Applied across `src/styles.css`, `src/shell.css` and `src/login.css`, this yields 26 / 11 /
69 / 7 declarations at 10 / 10.5 / 11 / 11.5px against DSA's 24 / 8 / 61 / 20 — a match to
the reference distribution rather than an arbitrary rounding.

`src/reports.css` contains no declaration below 11px and needs no change.

The palette, spacing, layout and dark theme are **not** changed. This section is about font
and text size, which is what was asked.

Because this is the broadest visual change of the five and CSS cannot be verified by reading
it, it is accepted on before/after screenshots of every main screen in both light and dark
mode, not on a passing build.

## 8. Testing

`tests/helpers/fake-sap.mjs` is ported from DSA: the CSRF handshake, a filterable
`A_BusinessPartner` collection and a POST that can be told to fail in the ways DS4 actually
failed. It lives in `tests/helpers/` so `node --test tests/*.test.mjs` does not treat it as a
suite.

New coverage, in a new `tests/sap-customer.test.mjs` unless noted:

| Test | Asserts |
| --- | --- |
| Organisation payload | Category 2, grouping 7000, role FLCU00, company 1000, recon 106040, PAN as IN2, GSTIN as IN3, no bank node, no sales-area node |
| Person payload | Category 1, `FirstName`/`LastName` split, 40-character truncation |
| Individual in live mode | Refused while `PERSON_GROUPING` is unconfirmed |
| Dedupe miss | One POST sent |
| Dedupe hit | No POST sent; existing partner adopted |
| Dedupe duplicate | 409 naming both partners; no POST sent |
| Dedupe query failure | Throws; **no POST sent** |
| Timeout | Reconciles by query; never reposts |
| CSRF 403 | Refetches once and retries; a second 403 is returned as-is |
| Non-JSON body | Fixed sentence returned; hostname absent from the response |
| Unmapped state | Refused, naming the state and `config/sap-regions.json` |
| Simulation mode | No socket opened; `SIM-C-` reference written |
| Live without password | 503; no silent fallback |
| Ops role matrix (`tests/policy.test.mjs`) | Only operations and admin may call the new commands; auditor and maker may not |
| Four-eyes (`tests/policy.test.mjs`) | The maker and the verifying checker are each refused as ops approver |
| Concurrent approval | Second call refused 409; exactly one POST sent |
| Orphan path | Local rejection after an SAP commit writes `SAP_CUSTOMER_ORPHANED` |
| Migration (`tests/domain.test.mjs`) | A workspace saved before these fields loads: `sapRef` becomes `sapCustomer`, `Verified` becomes `Ops approved`, codes are allocated, no duplicate codes |
| Customer code uniqueness | Two customers verified in sequence take different codes |

`npm.cmd test` and `npm.cmd run build` must both pass. Every existing test stays green;
where a test asserts the old `Verified` end state or `sapRef`, it is updated deliberately and
the change is called out, not quietly absorbed.

No test opens a socket to DS4. The real system is exercised only by the read-only probe.

## 9. Documentation

- `docs/integrations.md`: the SAP S/4HANA row changes from "Local BP and journal SIM
  references" to state that customer creation is live under `SAP_MODE=live` while journals
  stay simulated. The opening guarantee that no code sends customer information to an
  external service is **no longer true** once this ships and must be rewritten, not left
  standing.
- `docs/requirements.md`: the LAS Process A3:C9 row currently says "simulated SAP business
  partner reference. API verification is not connected." Both clauses become false.
- A new `docs/SAP-INTEGRATION.md` recording the probe findings in section 1.1, the open
  person-grouping decision, the VPN requirement, and the fact that none of the company-code
  values is an approved FI design.
- `README.md`: the new `operations` role in the demo-user table, the new onboarding stage,
  and `SAP_MODE` in the server environment list.

## 10. Risks

| Risk | Handling |
| --- | --- |
| An SAP business partner cannot be deleted, only blocked or archived | Idempotency by external id; refusal to guess the person grouping; no test touches DS4 |
| The person grouping is wrong | Live creation of individuals is refused until confirmed (4.5) |
| `106040` is observed, not an approved FI design | Recorded as such in one constant block and in `docs/SAP-INTEGRATION.md` |
| The typography change is broad and silent | Accepted on before/after screenshots, not on a build |
| Existing workspaces predate every new field | `migrate()` plus an explicit migration test (section 3.4) |
| SAP unreachable off the VPN | 502 handled as "never completed"; onboarding is not blocked in simulation mode |
| The new pre-transaction hook touches the request path every command uses | `prepare()` returns `undefined` for all other actions; existing command behaviour is unchanged and covered by the existing suite |

## 11. Not a git repository

`D:/SAP Tool/LAS Application` is not under version control, so this design cannot be
committed. That removes the usual ability to revert the typography change or the migration in
one step. Consider `git init` before implementation begins.
