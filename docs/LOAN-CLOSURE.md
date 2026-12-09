# Loan closure (human, 2026-11-17)

Closes a whole facility (the sanction) once nothing is owed on it. The maker initiates it, one checker
approves it, and the steps after the approval run on their own. The Closure Letter and the No Dues
Certificate are **final from the maker's Initiate**: he previews both before sending, the checker sees the
same two, and the customer is emailed them unchanged.

```
Maker: Initiate closure ──▶ Checker: Approve / Reject / Pushback
   (only when no dues,            │ Approve
    no principal owed,            ▼
    nothing ahead, no excess)   1 Pledge cancellation (TPI)      LAS polls TPI until every line is Unpledged
                                2 Collateral update in SAP        simulated for now; then a sale deal (type 200) per security
                                3 Closure Letter + No Dues Cert.  issued, emailed to the customer, stored in SAP DMS
                                4 CIBIL                           marked updated (the bureau submission is to come)
                                   ▼
                                Closed (stage 90)
```

Refunding an excess, the payment file and the customer's refund notice are the Refunds feature's, not
this one's: closure is only offered once no excess is left.

## Who may close what

A facility is offered closure when it is **Active** and has, in SAP now (`services/closure-check.mjs`):

| Test | Meaning |
|---|---|
| no dues | no unpaid T008 flow due on or before today, of any type (principal, interest, fees, charges, GST); a flow of category 10 (a disbursement) is never a due |
| no principal owed | the drawdowns' principal, less what T008 shows repaid, is nil. Read beside the flows, never instead: SAP held **no flows at all** for a drawn ₹145,000 facility (2026-11-17), and "no flows" must not read as "paid" |
| nothing ahead | no unpaid flow still ahead of today. A loan with flows ahead is outside the closure flow (it shows neither a button nor a notice): it reaches closure by running to maturity, or by a Full Early Repayment, which cancels them |
| no excess | no approved receipt balance (T007 ZbAmt) held on its TRM deals or sanction. A customer-level receipt is not counted |

A facility with no drawdowns at all (an approved sanction never drawn) can be closed. Penal (DPD)
charges are posted as flow 1430 when Approve Finance posts the dues (2026-12-10), so a posted 1430 is a due
like any other in the check; one calculated but not yet posted is still not in it.

The check runs when the facility's popup opens (`GET /api/closure/check?id=`, for the button), again
inside **Initiate** (SAP is the judge, not the screen), and again at the checker's **Approve** (a charge or
receipt may have landed since; an unpledge is hard to undo). A facility that no longer passes is refused with
"push it back to the maker"; Reject and Pushback need no check.

## The Loan Closure page (sidebar)

The sidebar's **Loan closure** page (`src/pages/ClosurePage.jsx`) lists the facilities ready to close, so the
maker need not open each one. `GET /api/closure/ready?keyDate=` works the list out
(`services/closure-ready.mjs`, `readClosureReady` in `sap/loan-closure.mjs`). A row is a facility, listed when:

- it is Active with no closure under way (one that was rejected may be raised again);
- one of these holds (human, 2026-11-19), and the column **Ready Because** says which: it has **no drawdowns** at
  all (listed whatever its end date, even before maturity); **every drawdown is closed** (nothing left to repay on
  any loan, even before maturity); or it is **past maturity**: every drawdown loan of it matured *before* the
  **Key Date** (its last maturity is the facility's);
- nothing is outstanding in SAP (the same test as above: no dues, no principal, nothing ahead).

A facility whose customer holds an **excess** is listed too, highlighted with an Excess badge; its button is off
(refund first). The Key Date picker is a **testing** stand-in for today (default today). It only decides which
facilities have matured: "nothing outstanding" is the same on any date (an unpaid flow blocks closure whether
due or ahead), so Initiate and Approve still check against SAP's real clock and agree with the list. One read
of the dues per company code serves the whole list. The last column's **Initiate Closure** opens the same
document review and `closureInitiate` as the facility popup's button (makers only).

## SAP: the closure tables and service

LAS keeps no data of its own, so the closure lives in SAP (built 2026-11-17 on DS4, transport DS4K906954, package
ZFS_SLC_APP, the same RAP stack as the prepayment service):

| Object | What |
|---|---|
| `ZFS_LAS_WEB_T021` | the closure header (the SAP team's table, with the per-step notes and times, the CIBIL status, the mailed-on stamp and the second DMS reference added) |
| `ZFS_LAS_WEB_T022` | its lines, one per TPI pledge line (the SAP team's table, unchanged) |
| `ZFS_R_LASCLOSURETP`, `ZFS_R_LASCLOSURELINETP` | root and child views (lines are a composition of the header) + their access controls |
| `ZFS_C_LASCLOSURETP`, `ZFS_C_LASCLOSURELINETP` | projections |
| `ZFS_SD_LASCLOSURE` | service definition: `LasClosure` and `LasClosureLine` |
| **Not yet built** | the behaviour definitions (managed, early numbering: highest + 1 per company code), their class `ZBP_FS_LASCLOSURETP`, and the OData V4 binding `ZFS_SB_LASCLOSURE_O4_API` (the ADT tooling cannot create these: made in Eclipse) |

The service takes the table's names in SAP's Z-form, as the other LAS services do (`ZdisburseRfha`):

`LasClosure`: key **Zbukrs**, **ZclosureNo** (CHAR 10, SAP numbers it on create); Zsrno (the sanction's Request Id),
ZsanctionNo, Zcustomer, Zstatus, ZinitRemarks / ZapprRemarks (200), ZinitBy / ZinitOn, ZapprBy / ZapprOn,
Z&lt;step&gt;Status / Z&lt;step&gt;Note / Z&lt;step&gt;At for the four steps (pledge, **sale** = the collateral step, **letter** = the
documents step, cibil), ZmailedOn (the email went; a retry never repeats it), ZdmsRef (the Closure Letter's DMS
number) and ZdmsCert (the Certificate's), ZclosedOn, and the log fields (ChangedBy / ChangedDate / ChangedTime).
Status Zstatus: 01 Pending Approval · 02 Approved (In Progress) · 03 Rejected · 04 Returned to Maker · 05 Completed;
each step status: 01 Pending · 02 Running · 03 Done · 04 Failed.

`LasClosureLine` (composition `_Lines`): keys Zbukrs, ZclosureNo, **ZlineNo**; ZcollLinenum, Zsecurity, Zisin,
Zquantity, ZpurPrice, Zcurrency, ZtpiStatus, **ZsaleTransaction** (the sale deal's number: what makes a retry skip a
line that already has its deal), ZsaleStatus, ZerrorMsg.

Behaviour LAS relies on: create with the lines in one deep insert (all or nothing); PATCH of a row with `If-Match`
(a 412 is told as "someone decided first"), of a line with `If-Match: *`; an unreadable or missing service shows no
closures and refuses the actions in words, never failing the rest.

**T003** (the collateral line) gets a released marker, quantities kept (so "collateral at creation" in Limit
Monitoring still reads): `ReleasedOn` and `SaleTransaction`. Written by the real sale step (not yet).

Add the address as a SAP row (group SAP, key `lasClosure`) in the URL master (`ZFS_LAS_WEB_URLM`, see `docs/URL-CONFIG-IN-SAP.md`) once the binding is published (until then every closure action says "Loan closure is
not available yet", or runs on the simulation below). The service's other settings stay in `config/sap-services.json`:

```json
"lasClosure": {
  "table": "ZFS_LAS_WEB_T021 (LasClosure) + ZFS_LAS_WEB_T022 (LasClosureLine, _Lines)",
  "kind": "odata",
  "auth": "sap-ds4-las",
  "client": "100",
  "tlsVerify": false,
  "base": "https://vhnlqds4ap01.sap.niififl.in:44300/sap/opu/odata4/sap/zfs_sb_lasclosure_o4_api/srvd/sap/zfs_sd_lasclosure/0001",
  "description": "ZFS_SD_LASCLOSURE (OData V4) - the loan closure and its steps"
}
```

## Simulation (dev only)

To see the whole process before SAP's service is published (human, 2026-11-17), set `CLOSURE_SIMULATION=on` (server)
and `VITE_CLOSURE_SIMULATION=on` (the browser build) in `.env`, and restart. `on` yields once
the SAP registry (the URL master's SAP group, with `config/sap-services.json`) defines a real `lasClosure`; `force` simulates even then (the real service is defined but
SAP does not answer it yet, e.g. its service group is not assigned in /IWFND/V4_ADMIN). Off by default (LAS otherwise has no
simulation mode).

- The closure rows live in the LAS backend (`data/closure-simulation.json`, git-ignored), answered in the real
  service's shape (`server/integrations/sap/closure-sim.mjs`); the browser reaches them through `POST /api/svc/closure-sim`.
- The dues check, the facility and everything else stay real (read from SAP).
- The steps: TPI's unpledge is simulated (asked once; "Unpledged" `CLOSURE_SIM_UNPLEDGE_SECONDS` later, default 20); the
  email is not sent and nothing is filed in DMS (each step says "Simulated" in its note; the DMS numbers read
  `SIMDMS0001L` and `SIMDMS0001C`); the sale is simulated (`SIM…` numbers) rather than posted to TRM.
- Per step: `CLOSURE_SIM_STEPS` names which outside steps stay simulated (`tpi`, `sale`, `mail`, `dms`; `none` for none;
  unset for all). E.g. `CLOSURE_SIM_STEPS=sale,dms` runs TPI (the real `request-unpledge` and the polling of its list) and the
  customer email for real, with only the sale and DMS simulated; the email goes to the customer's address in SAP. The
  closure rows themselves are still the simulation's (`CLOSURE_SIMULATION`) while SAP's service is not answering.
- `CLOSURE_SIMULATION=steps` (2026-11-18): the closure rows are **SAP's own** (T021/T022, through the real
  `lasClosure` service; leave `VITE_CLOSURE_SIMULATION` off), while the outside steps named in `CLOSURE_SIM_STEPS`
  (default all four) stay simulated: nothing leaves SAP's two tables. Verified live: Initiate, Approve and the steps wrote
  T021 (status 01 to 05, step notes, DMS refs) and T022 (the line, its `SIM…` sale number).
- The processor runs every `CLOSURE_POLL_SECONDS` (default 60) and at once on an Approve.

## What LAS does

| Part | File |
|---|---|
| Rules, the row's shape, the facility's stage by its closure | `server/services/closure.mjs` |
| The dues check | `server/services/closure-check.mjs`, read by `integrations/sap/loan-closure.mjs` `readFacilityCheck` |
| SAP: read closures, Initiate (deep POST), the decision (PATCH with ETag) | `server/integrations/sap/loan-closure.mjs` |
| Commands `closureInitiate` (maker), `closureDecide` (checker, not the maker) | `services/commands/closure.mjs`, `integrations/sap/customer.mjs`, `controllers/command.controller.mjs` |
| Closures in the workspace; stage 85 Closing / 90 Closed | `workspace/sap-workspace.mjs` |
| Screens: the Loan Closure tab, the maker's button, the checker's buttons, the final documents | `src/modals/details/ClosureSection.jsx`, `src/utils/closure.js`, `src/pages/closure/closureDocuments.js` |

**Which T008 rows count as settled** (human, 2026-12-10; `ALLOCATED_FLOWS_FILTER` in `sap-workspace.mjs`): by
flow type. A receipt flow (1108 prepayment, 1110) is checked on its assignment `Zuonr` (`LASPP` + the
Prepayment No.; SAP leaves its `ZrecNo` at 0, and `ZrecNo` holds 8 characters, too few for the Prepayment No.);
every other flow on `ZrecNo`, the receipt that paid it. The loan's principal takes the 1108 amount off, so a
fully prepaid deal shows no principal and its facility can be listed for closure.

A facility's **Closing** stage (85, from an approved, unfinished closure) takes it out of every job that
acts on stage 80 (collateral monitoring, margin, EOD accrual, invoicing, valuation) without touching them.

Initiate is opened from the Application popup (Application lifecycle, Overview), not from a view-only popup.

## The steps after the approval

A server timer (`integrations/closure-processor.mjs`, every `CLOSURE_POLL_SECONDS`, default 60, with a run
at once on Approve; off with `CLOSURE_PROCESSOR=off`, under `node --test`, without `lasClosure`, and where
the server cannot reach SAP) takes every Approved closure through its steps, each resumable from the row.
A step that fails shows in its note (Failed) and is tried again at the next run; a failure never undoes an
earlier step.

1. **Pledge cancellation (TPI).** `POST .../api/v1/pledging/request-unpledge` `{ "SanctionNo": "<SAP SrNo>" }`
   (the TPI group of the URL master, key `UNPLEDGE`), once (the step reads Running afterwards). TPI's users
   complete it and TPI sends nothing back, so each run reads the existing pledging list
   (`readPledging({ fresh: true })`) until **every line of the record reads StatusDesc "Unpledged"**, a line
   that never pledged included. No record in TPI fails the step in words. TPI's `SanctionNo` is the SAP
   Request Id (SrNo), the number its pledged records already carry.
2. **Collateral update.** One TRM sale deal per line (`SecurityDeal`, TransactionType `trmSecDeal.defaults.SaleTransactionType`,
   `200`), at the units and price of the line's **purchase deal as SAP holds it** (read back first: its price, never the line's
   current value), so the position nets to zero; everything else (partner, product type, securities account, valuation
   class) comes from the purchase. `createSaleDeal` in `integrations/sap/security-deal.mjs`. Each deal's number goes on its
   closure line (`ZsaleTransaction`): a retry skips a line that has one and tries a failed line again; a line whose request
   got no answer from SAP ("Outcome unknown") is not tried again on its own, for operations to check in TRM. A missing
   purchase deal refuses the sale in words. The dev simulation simulates this step (`SIM…` numbers). Still to decide with the
   TRM team: whether a sale needs the Settle action. Then T003's released marker (not yet).
3. **Documents.** The same two PDFs the maker previewed (`closureDocuments`, built by
   `src/pages/closure/closureDocuments.js` for the screens and the server alike), emailed once to the
   customer's email (the business partner's, else the configured fallback; `mailClosure`), then each filed in
   SAP DMS (`integrations/sap/closure-dms.mjs`: the `lasDms` upload the customer documents use) with its
   document number kept on the closure row. Wording is a placeholder until the business supplies its templates.
4. **CIBIL.** Marked updated; the bureau submission is to be built.

Completing step 4 sets Status 05, and the facility is Closed (90).

## Customer requests from the portal (2026-11-23)

A customer can ask for a facility to be closed in the Customer Self Service Portal (Loan Closure screen). There is no second closure
process: the request only puts the facility in front of the maker, who runs the Initiate above.

```
Customer: Request Loan Closure ──▶ Maker (Loan Closure page, "Customer Closure Requests")
  LAS runs its own test now           │ Initiate Closure  (the same review of the two documents, closureInitiate)
  (checkClear: no dues, no principal, │ Decline (a reason the customer sees)
   nothing ahead, no excess)          ▼
                                   Checker: Approve / Reject / Pushback  (as above, nothing changed)
```

| Part | File |
|---|---|
| Portal API (`X-Portal-Key`) and the maker's list / decline | `server/controllers/customer-portal-closures.controller.mjs`, `server/integrations/portal-closures.mjs` |
| The request, kept until the Initiate (SAP has no row yet) | `server/workspace/portal-closure-store.mjs` → `data/portal-closure-requests.json` (`PORTAL_CLOSURE_STORE`): back it up like the other portal stores |
| Request ↔ closure link | `server/services/portal-closure-ref.mjs`: the maker's Initiate starts the closure's remark (ZinitRemarks) with `Customer request CR-XXXXXXXX`, so the link is in SAP and works in the browser build too |
| Notices to the customer | `portal-events.mjs` `closureNotice` (declined / rejected with the reason / approved), `approval-mail.mjs` `closureDocumentsNotice` (the two PDFs as emailed, pushed with `mailClosure`) |

- Customer routes: `GET /api/customer-portal/closure-options?portalId=`, `GET .../closure-requests?portalId=`, `POST .../closure-requests`
  `{ portalId, facilityId, note? }`; for the maker, checker and admin: `GET /api/portal/closure-requests`, and for the maker
  `POST /api/portal/closure-action { id, action: "decline", remark }`.
- The customer's status is read from SAP's closure row, never copied: no closure yet or Returned to Maker = Pending with Maker; Pending
  Approval = Pending with Checker; In Progress or Completed = Approved; Rejected (or declined by the maker) = Rejected, with the reason.
- One open request per facility (no second while one waits for the maker or its closure is under way); a rejected or declined one may be asked again.
- The Initiate on the Loan Closure page and on the facility's popup both look for the facility's waiting request and mark the remark; a
  closure the maker starts alone is shown to a portal customer only once approved (id `CLS-<company code>-<closure no.>`).
- The checker's Approve tells the portal at once; the Loan Closure Letter and No Dues Certificate follow with their own email when the
  steps after the approval are done (as before). A Pushback is the maker's and checker's own working and is not told.

## Open points

- TPI's idempotency: a second `request-unpledge` for the same SanctionNo is not known to be safe, so LAS asks
  once and only waits. If the answer to the first never arrived, the step fails and the next run asks again.
- The real sale deal (above), and a DMS category for closure documents: DSA's backend uploads to the same
  DMS service with no category either, and keeps the number on its own row. A category and a link row like
  T017's are the SAP team's to add if the documents are to be found by category.
- The SAP closure table and service, and T003's released marker (ABAP).
- Penal (DPD) charges before closure.
- The letters carry the day the closure was **initiated**, not the day it completes (they are final at Initiate).
- A repaid loan and a Full Early Repayment have not been seen passing the check on live data: no such
  facility existed on 2026-11-17 (the only two offered closure were never drawn).
- Maker and checker differ is checked against the name SAP keeps on the row (12 characters); where a
  technical user stamps the row, it cannot be told (as drawdowns, 2026-10-27).
