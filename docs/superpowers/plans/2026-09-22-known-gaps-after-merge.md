# Known gaps after the customer-code / SAP-customer / operations-approval work

Recorded 2026-09-22, at the end of the branch `feat/customer-code-sap-onboarding`
(commits `0b2bfa5..0c4919e`). The whole-branch review found two Critical and five Important
issues; all were fixed and verified. What follows is what was deliberately **not** fixed,
with the reasoning, so the next person does not have to rediscover it.

None of these is a Critical or Important defect. They are listed in the order I would
address them.

## 1. The regression guard for the migration fix is at the wrong seam

**What.** `server/index.mjs:202` passes `migrate(read())` into `prepareCommand`. Without
that `migrate(` call, any workspace saved before `POLICY_VERSION` 3 deterministically
creates a real SAP business partner and then rolls the local transaction back, orphaning it
— because the stored status is still `"Verified"` when `prepareCommand` reads it, and
`migrate()` promotes it to `"Ops approved"` inside the transaction, failing the status gate.

**The gap.** The test that covers this (`tests/sap-customer.test.mjs`) calls
`prepareCommand(migrate(s), …)` itself. It guards the *semantics* but not the *fix site*:
delete `migrate(` from `server/index.mjs:202` and the entire suite still passes.

**To close it.** Add a spawned-server test (the pattern is in `tests/api.test.mjs`) that
starts the server against a workspace written with `policyVersion: 2` and a `"Verified"`
customer, in live mode against the fake gateway, and asserts the approval is refused with
zero writes.

**Why it was left.** The fix itself is correct and was verified by review; only its guard is
incidental. Closing it needs a new spawned-server harness, which is more than a fix-wave
edit.

## 2. The four-eyes predicate is duplicated

`u.username !== c.createdBy && u.username !== c.verifiedBy` now exists twice in
`server/domain.mjs` — at `:663-666` inside `checkOpsApprovalAllowed`, and at `:886-889`
inside the `customerOpsApprove` case. This was forced: the fix brief required `command()`
stay byte-identical, so the pre-transaction check had to restate the rule.

The dangerous half is *not* duplicated — both sites index the same `permissions` object, so
the role list cannot drift. But if someone later tightens the four-eyes rule in `command()`
alone, the pre-check becomes the more permissive of the two, and the authorisation hole that
finding C1 closed silently returns in a weaker form: SAP is written, then the transaction
refuses.

**To close it.** Have the `customerOpsApprove` case call `checkOpsApprovalAllowed(u, c)`
instead of restating the predicate.

## 3. Smaller accuracy items

- **The UI offers an action the server will refuse, in one case.** An `admin` who is the
  customer's own `createdBy` or `verifiedBy` is shown "Approve for operations" and is then
  refused on four-eyes. Unreachable for a plain `operations` user, and it matches the
  pre-existing convention of the checker button, which likewise does not encode `own()` in
  the UI. Fix by encoding four-eyes in the modal's gate, ideally for the checker button too.

- **`SAP_CUSTOMER_FAILED` is written for a pure authorisation refusal.** In live mode, a
  user without the operations role triggers an audit row whose action reads as though SAP
  failed, when SAP was never contacted. The row is correct and wanted; only its label is
  misleading. Consider a distinct action name for the refusal case.

- **`SAP_SERVICES_CONFIG` is undocumented outside `.env.example`.** It overrides the path to
  `config/sap-services.json`. It was added so a spawned live-mode server could be pointed at
  a fake gateway, without which the orphan path had no end-to-end test. It is not a new
  redirect primitive — setting it requires the same host control as editing the config file,
  and anyone with that already controls `SAP_MODE` and the password variable. But a
  redirected gateway would receive customer PII and the real Basic auth header, so it
  belongs in `docs/SAP-INTEGRATION.md` next to the other operational warnings.

- **"DSA" survives in about ten comments and in CSS files under `src/`**, plus one comment at
  `server/customer-sap.mjs:17`. These are references to the sibling application this code was
  ported from. The two user-facing strings that named the wrong application were fixed; the
  comments were left deliberately, since they document provenance.

## 4. A visible consequence of the requested change, not a defect

The customers table now scrolls horizontally, with the Dedupe and KYC status columns clipped
at a 1280px viewport. This is the direct cost of adding Customer Code and SAP Customer as
separate columns, which was an explicit requirement. The app already scrolls wide tables, and
both clipped columns are reachable another way — dedupe as a badge in the detail modal,
status through the table's own filter.

If it needs to change, the cheapest option is to drop `sapCustomer` from the directory
listing (`cc` in `src/main.jsx`) or move it after the customer name: nobody quotes an SAP
business partner number from a list, and it already appears as a chip in the detail modal and
as a column in the Customer master report.
