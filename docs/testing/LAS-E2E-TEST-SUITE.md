# LAS end-to-end test suite: Sanction → Drawdown → Collections → Allocation → Prepayment → DPD → Limit Monitoring

Prepared 2026-11-11 from the repository as it stands (branch `main`, after merge `9e8101d`).
Nothing was executed against SAP and no code was changed. Every rule, field, service and message
below is traced to a file in this repository; where the repository cannot settle a fact, the
test says **VERIFY**, **CONFIGURATION REQUIRED** or **BLOCKED** instead of assuming.

Company code throughout: **9990** (the only company code LAS creates customers in:
`server/integrations/sap/customer.mjs:29`). Currency: INR.

---

## 0. What the code says, before any test is written

These findings change the scenarios as they were proposed. Each is the basis of later expected
results.

| # | Finding | Source | Effect on the tests |
|---|---|---|---|
| F1 | **Nominal Value is master data only.** It is stored on the security class and shown on Collateral Master, and is used in no calculation: not the collateral value, not the max loan, not the security deal, not limit monitoring. | `security-class.mjs:194,257`; only display uses in `CollateralMasterPage.jsx`, `SapLists.jsx` | Scenario C's "₹4,00,000 nominal reference" is not the collateral base. Every expected value uses the FSDB price. |
| F2 | **Collateral value per unit = FSDB market price for the ISIN, never typed.** Line value = quantity × price; line max loan = line value × LTV ÷ 100; application max loan = Σ lines. | `src/forms/CollateralLines.jsx` header; `applications.mjs:115` | Expected sanction headroom depends on the price on the day; tests record the price used. |
| F3 | **Requested (sanctioned) amount ≤ max loan**, else "Requested amount cannot exceed the max loan amount of …". Equal is allowed. | `applications.mjs:121-124,132-135` | Boundary tests at max loan and max loan + ₹1. |
| F4 | **Drawing power = min(sanctioned, max loan) − outstanding**; a drawdown is refused when amount + pending drawdowns exceed it: "Amount exceeds available drawing power, including pending requests." | `valuation.mjs:12-26`; `loans.mjs:174-178` | Drawdown limit tests. |
| F5 | **Checker's Approve runs SAP stages in order**: Treasury roles (TR0150, TR0151, CMMF03) → one `SecurityDeal` per collateral line → T003 line PATCH → `Facility` → fees → `Settle` → `LasSanction` PATCH (Status 02, Sanction No). A failed stage saves nothing in LAS; the next Approve reuses what SAP made. | `facility.mjs:225-260`; `bp-roles.mjs`; `docs/SAP-INTEGRATION.md:130-175` | Approval and retry tests. |
| F6 | **SI authorization (Securities, Money Market) is set only when LAS onboards a customer**, not on sanction Approve. A BP created outside LAS fails the security deal with "Partner … not authorized for selected transaction type" (seen with BP 700000000 in this project). | `customer.mjs:393`; `si-authorizations.mjs` | PRE-04 must pass for every borrower BP, or Scenario A/B/C are BLOCKED. |
| F7 | **The checker only sees an application once TPI has pledged its collateral.** | `ApplicationsPage.jsx:43`; `docs/COLLATERAL-PLEDGING.md` | Pledging step in every sanction test. |
| F8 | **Allocation is SAP's action `allocate` on the receipt**, sanction-wise: dues on or before the allocation date, ordered by due date, then priority (ZFS_LAS_WEB_T012: 1901 → 1, 1200 → 2, 1120 → 4), then disbursement, then flow sequence. **A disbursement named on the receipt is ignored.** What is left stays on the receipt (`ZbAmt`), it is no longer parked on a due (since 2026-11-06). | `allocation-queue.mjs:1-60`; `allocation.mjs:1-30` | A receipt cannot be aimed at one drawdown when several drawdowns of the sanction have dues on the same date. Scenario C staggers the due dates (§6). |
| F9 | **Only flows with a T012 priority > 0 are ever allocated.** T012's known rows: 1901, 1200, 1120. User Defined repayment creates **1110** flows; Installment 1130; EMI 1140. Their T012 priority is not in the repository. | `allocation-queue.mjs:52`; `docs/abap/ZFS_SD_LASDRAWDOWN-repayment-schedule.md` | CONFIGURATION REQUIRED (PRE-08) before any Scenario C allocation. |
| F10 | **DPD** = key date − date of the oldest due (principal or interest) unpaid as of the key date; a due on the key date is not overdue. Unpaid = Zamt − ZaAmt, but the **whole Zamt** when the due's last receipt date (`ZrecDate`) is after the key date. T008 keeps **one** receipt date per due. Bands: Standard 0, SMA-0 1–30, SMA-1 31–60, SMA-2 61–90, NPA 91+. | `dpd-report.mjs:1-60`; `config/dpd-policy.json` | Intermediate key dates on a part-paid due are overstated (C-17). |
| F11 | **Penal charges** = outstanding × rate × days ÷ 365, summed per day. A day counts when it is after the due date, on or before the key date, and the due still had something outstanding at the end of it. **A payment lowers the outstanding from its own date on, so the payment date is charged at the new balance.** Payments come from SAP's allocation history (T013), each on its receipt date. Rate = the sanction's Penal interest (%) p.a.; no rate → no amount (blank, never 0). Exact rupees, rounded only for display. | `dpd-charges.mjs:1-40,83` | Your ₹75.62 reference becomes **₹69.04** under the implemented rule (§7.4). |
| F12 | **Prepayment is funded from approved receipts' unallocated balances**, not paid directly. A partial prepayment reduces principal dues (1110/1120/1130/1140) **due strictly after** the Prepayment Date; a full one settles as of a Revised End Date. Posted: one 1108 MainFlow per principal due reduced. **Interest, charges and GST are not posted. LAS does not update the T008 dues** (VERIFY REQUIRED in the code). It is per **disbursement**. | `services/prepayment.mjs:1-40,161-165,280-325`; `sap/prepayment.mjs:1-30` | Scenario B's sequence is mapped to the two disbursements (§5.3). |
| F13 | **Limit Monitoring**: Sanctioned Amount = T001 `RequestedAmount`; Updated Max Loan = Σ T003 quantity × FSDB price × T003 LTV ÷ 100 (each line to the paisa). Breach = Sanctioned > Updated Max Loan, compared in paise (equal is no breach). The email is due when the **last three EOD trading days** were all breached; a no-market day is skipped; a missing or failed day breaks the run; one email per breach (keyed by facility + first breach day). | `services/limit-monitoring.mjs`; `integrations/limit-monitor.mjs:1-75` | Verified by running the rule on your stress data (§4.4). |
| F14 | **FSDB looks back at most 7 days**, and an EOD snapshot is captured only on the day itself; nothing is back-filled. | The MARKET/FSDB row of SAP's URL master (`ZFS_LAS_WEB_URLM`); `limit-monitor.mjs:5-12` | Historical FY2012 / FY2020 limit monitoring is BLOCKED (§4.6). |
| F15 | **Borrower BP 700000461 is the issuer BP of 400120 and 400121.** | Your collateral table; `bp-roles.mjs:3` (700000461 is LAS's working customer) | Do not use 700000461 as the borrower for Scenario B or C (self-issued collateral). Choose another BP (PRE-03). |

---

## 1. Environment and roles

| Item | Value | Source |
|---|---|---|
| Users | A maker, a checker, and a different checker where four-eyes applies. Maker and checker must be different users everywhere. | `applications.mjs:190`; receipts `collections.mjs:203` |
| All writes | `POST /api/command` with `{ action, payload }` | `command.controller.mjs:29` |
| SAP reads | `GET /api/state`, `/api/sanctions`, `/api/sap/*` | `server/routes/index.mjs` |
| Market data | FSDB, URL in the MARKET/FSDB row of SAP's URL master (the file `config/market-data-services.json` only when the URL master is off; another file via `MARKET_DATA_SERVICES_CONFIG`) | `fsdb-rates.mjs` |
| Limit alert emails | Only while `LIMIT_MONITOR_EMAILS=on` and `email.companyName` / `email.contactDetails` are set | `limit-monitor.mjs:20-25` |
| Limit monitor schedule | Once per IST day after `runTimeIst` 18:30; `LIMIT_MONITOR=off` stops it | `config/collateral-monitoring.json` `limitMonitoring` |
| Limit store | `data/limit-monitoring.json` (`LIMIT_MONITOR_STORE` names another) | `limit-monitor.mjs:47` |

**Controlled price source.** The tests that need chosen prices (Scenario A stress, B and C
sanction sizing) run in a **test environment** whose `MARKET_DATA_SERVICES_CONFIG` points at a
test FSDB endpoint returning the prices in this document. Never change the production FSDB
feed. If no such endpoint exists, those tests are BLOCKED and the automated rule tests
(§4.4, `tests/limit-monitoring.test.mjs`) stand in for them.

---

## 2. Pre-checks (run first; every later test depends on them)

| ID | Check | How | Pass when | If it fails |
|---|---|---|---|---|
| PRE-01 | SAP reachable | Settings & integrations → SAP connection; `GET /api/sap/connection` | Connected | All tests BLOCKED |
| PRE-02 | Collateral master | Collateral master maintenance; `GET /api/sap/collateral-master` | 400117–400121 listed with product type 23C, the ISINs and LTV 50% in your table | Record the actual LTV; recompute every expected value |
| PRE-03 | Choose borrower BPs | Applications & sanctions → New application → Customer list (`GET /api/sap/business-partners`, `ZFS_LAS_SANC_2026_SRV` `businessPartnerSet`) | Record **BP-A**, **BP-B**, **BP-C** (may be one BP). None may be 700000693 or 700000461 (F15) | No borrower → BLOCKED |
| PRE-04 | SI authorization of each borrower BP | SAP BP → role TR0100/SI: Authorizations (VTBSTA3), company code 9990, contract type Securities | Authorized | Security deal fails with "Partner … not authorized for selected transaction type" (F6). Ask SAP to authorize; do not change tables directly |
| PRE-05 | Payment details on each borrower BP | SAP BP role TR0151 standing instructions | Present | Facility fails "no payment details entered for transaction" (`docs/SAP-INTEGRATION.md:193`) |
| PRE-06 | FSDB prices | `GET /api/fsdb/rates?isins=…` for the five ISINs | A price dated today for each | Valuation unavailable: sanction cannot be saved (`CollateralLines.jsx` valuationProblem) |
| PRE-07 | TPI pledging reachable | Collateral pledging page | Records load | Checker never sees the application (F7): BLOCKED |
| PRE-08 | T012 priority and flow category of 1110 (User Defined), 1130, 1140 | Ask SAP team to read ZFS_LAS_WEB_T012 and ZFS_SD_TRMMASTER FlowType | Priority > 0 and category 11/12/13 | 1110 never allocated (F9) and not in DPD → Scenario C BLOCKED; use Bullet (1120) dues instead (§6.2 alternative) |
| PRE-09 | User Defined repayment active in DS4 | Raise a test User Defined drawdown; open the Drawdown No (SAP's TRM deal display) | One 1110 flow per schedule row | `docs/abap/ZFS_SD_LASDRAWDOWN-repayment-schedule.md` says "proposed, not activated" (2026-11-06) → CONFIGURATION REQUIRED |
| PRE-10 | Back-dated TRM deals | One drawdown with Start Date in the past | SAP accepts | Run Scenario C on/after its real due dates instead (§6.1) |

---

## 3. Master test-case matrix

Status column: Not Run at issue. Blocked-by names the pre-check or open item.

| Test Case ID | Module | Test Scenario | Priority | Customer BP | Security Class | Blocked-by | Actual Result | Status | Evidence | Defect |
|---|---|---|---|---|---|---|---|---|---|---|
| A-01 | Sanction | Create sanction ₹4,80,000 on 400118 at max loan | Critical | BP-A | 400118 | PRE-03..07 | | Not Run | | |
| A-02 | Sanction | Requested = max loan + ₹1 refused | High | BP-A | 400118 | PRE-06 | | Not Run | | |
| A-03 | Sanction | Penal interest > 50% refused | Medium | BP-A | 400118 | — | | Not Run | | |
| A-04 | Pledging | Checker cannot see an unpledged application | High | BP-A | 400118 | PRE-07 | | Not Run | | |
| A-05 | Approval | Approve: security deal, facility, settle, Status 02 | Critical | BP-A | 400118 | PRE-04,05 | | Not Run | | |
| A-06 | Approval | Approve retried after a failed stage: no second deal or facility | Critical | BP-A | 400118 | PRE-04 | | Not Run | | |
| A-07 | Approval | Maker cannot approve own application | High | BP-A | 400118 | — | | Not Run | | |
| A-08 | Approval | Push Back (Reverse) with reason; maker edits and resubmits | High | BP-A | 400118 | — | | Not Run | | |
| A-09 | Approval | Reject with reason | High | BP-A | 400118 | — | | Not Run | | |
| A-10 | Drawdown | One drawdown so the facility is monitored | High | BP-A | 400118 | A-05 | | Not Run | | |
| A-11 | Limit Monitoring | Report figures on sanction day (no breach) | Critical | BP-A | 400118 | A-05 | | Not Run | | |
| A-12 | Limit Monitoring | Price up: no breach, Action disabled | High | BP-A | 400118 | Controlled feed | | Not Run | | |
| A-13 | Limit Monitoring | Price down below cover: Action Required | Critical | BP-A | 400118 | Controlled feed | | Not Run | | |
| A-14 | Limit Monitoring | Missing price: unknown, never a breach | High | BP-A | 400118 | Controlled feed | | Not Run | | |
| A-15 | EOD alert | 3 consecutive breaches → one email | Critical | BP-A | 400118 | Controlled feed, SMTP | | Not Run | | |
| A-16 | EOD alert | 1 or 2 breach days → no email | High | BP-A | 400118 | Controlled feed | | Not Run | | |
| A-17 | EOD alert | Day 3 recovers → no email | High | BP-A | 400118 | Controlled feed | | Not Run | | |
| A-18 | EOD alert | Day 3 equal to sanctioned → no email | Medium | BP-A | 400118 | Controlled feed | | Not Run | | |
| A-19 | EOD alert | Weekend between breach days → still 3 trading days | Medium | BP-A | 400118 | Controlled feed | | Not Run | | |
| A-20 | EOD alert | A missing / failed EOD day breaks the run | High | BP-A | 400118 | Controlled feed | | Not Run | | |
| A-21 | EOD alert | 4th breach day: no second email | High | BP-A | 400118 | A-15 | | Not Run | | |
| A-22 | EOD alert | Emails off: recorded "Not sent", sent on a later run once on | Medium | BP-A | 400118 | A-15 | | Not Run | | |
| A-23 | Historical | FY2012 sanction search | Medium | — | — | F14 | | Blocked | | |
| A-24 | Historical | FY2020 sanction search | Medium | — | — | F14 | | Blocked | | |
| B-01 | Sanction | Sanction ₹2,40,000 on 400121 | Critical | BP-B | 400121 | PRE-03..07 | | Not Run | | |
| B-02 | Drawdown | DD1 ₹1,20,000 and DD2 ₹80,000, Bullet | Critical | BP-B | 400121 | B-01 | | Not Run | | |
| B-03 | Drawdown | DD3 exceeding drawing power refused | High | BP-B | 400121 | B-02 | | Not Run | | |
| B-04 | Collections | Receipts that fund the prepayments | Critical | BP-B | 400121 | B-02 | | Not Run | | |
| B-05 | Prepayment | Partial ₹50,000 on DD1 | Critical | BP-B | 400121 | B-04 | | Not Run | | |
| B-06 | Prepayment | Partial ₹30,000 on DD2 | Critical | BP-B | 400121 | B-05 | | Not Run | | |
| B-07 | Prepayment | Full early repayment DD1 and DD2 | Critical | BP-B | 400121 | B-06 | | Not Run | | |
| B-08 | Prepayment | Prepayment date on the due date: nothing prepayable | High | BP-B | 400121 | B-02 | | Not Run | | |
| B-09 | Prepayment | Prepayment date after the due date | High | BP-B | 400121 | B-02 | | Not Run | | |
| B-10 | Prepayment | Amount above principal ahead refused | High | BP-B | 400121 | B-04 | | Not Run | | |
| B-11 | Prepayment | Zero / blank amount refused | Medium | BP-B | 400121 | — | | Not Run | | |
| B-12 | Prepayment | Amount above available excess refused | High | BP-B | 400121 | B-04 | | Not Run | | |
| B-13 | Prepayment | Second request while one is pending | High | BP-B | 400121 | B-05 | | Not Run | | |
| B-14 | Prepayment | SAP posting failure | High | BP-B | 400121 | Test env | | Not Run | | |
| B-15 | Prepayment | Reject / Push Back / Resubmit | High | BP-B | 400121 | B-05 | | Not Run | | |
| B-16 | Prepayment | T008 dues after posting (VERIFY) | Critical | BP-B | 400121 | B-05 | | Not Run | | |
| C-01 | Sanction | Sanction ₹1,80,000 on 400117 + 400119 + 400120 | Critical | BP-C | 400117/119/120 | PRE-03..08 | | Not Run | | |
| C-02 | Drawdown | Three User Defined drawdowns with ₹10,000 dues | Critical | BP-C | as C-01 | PRE-09 | | Not Run | | |
| C-03 | Collections | Receipt maker → checker approve | Critical | BP-C | as C-01 | C-02 | | Not Run | | |
| C-04 | Collections | Duplicate UTR refused | High | BP-C | as C-01 | C-03 | | Not Run | | |
| C-05 | Allocation | DPD case 1: exact ₹10,000 | Critical | BP-C | as C-01 | PRE-08 | | Not Run | | |
| C-06 | Allocation | DPD case 2: excess ₹12,000 | Critical | BP-C | as C-01 | PRE-08 | | Not Run | | |
| C-07 | Allocation | DPD case 3: short ₹6,000 | Critical | BP-C | as C-01 | PRE-08 | | Not Run | | |
| C-08 | DPD | Report after cases 1–3 | Critical | BP-C | as C-01 | C-05..07 | | Not Run | | |
| C-09 | Allocation | Excess receipt re-selected in a later run | High | BP-C | as C-01 | C-06 | | Not Run | | |
| C-10 | DPD | No payment | High | BP-C | as C-01 | C-12 | | Not Run | | |
| C-11 | DPD | Multiple partial payments (06, 11, 16 Dec) | Critical | BP-C | as C-01 | C-12 | | Not Run | | |
| C-12 | Sanction | Second sanction C2 for C-10 / C-11 | High | BP-C | 400117 | PRE-08 | | Not Run | | |
| C-13 | DPD | Band changes over time (SMA-0 → SMA-2) | High | BP-C | as C-01 | C-10 | | Not Run | | |
| C-14 | DPD | Penal rate blank | Medium | BP-C | as C-01 | — | | Not Run | | |
| C-15 | Collections | Rejected / pushed back receipt never reduces overdue | High | BP-C | as C-01 | C-03 | | Not Run | | |
| C-16 | Allocation | Allocation failure (SAP refuses) leaves nothing half-done | High | BP-C | as C-01 | Test env | | Not Run | | |
| C-17 | DPD | Intermediate key date on a part-paid due (F10) | High | BP-C | as C-01 | C-11 | | Not Run | | |
| C-18 | DPD | Final run refused | Medium | — | — | — | | Not Run | | |
| C-19 | DPD | Same key date twice gives the same report | Medium | BP-C | as C-01 | C-08 | | Not Run | | |
| C-20 | DPD | Filters: customer and disbursement, with and without leading zeros | Medium | BP-C | as C-01 | C-08 | | Not Run | | |
| E-01 | Reports & audit | Sanction List, Collection lists, Invoice report reconcile | Medium | All | All | — | | Not Run | | |
| E-02 | Security | Every role's access to the pages and commands | High | — | — | — | | Not Run | | |

---

## 4. Scenario A: Sanction 400118 (Reliance) and Limit Monitoring

### 4.1 Inputs and calculation

Sources: LTV from T002 via collateral master (PRE-02); price `P` from FSDB for INE002A01018 on
the day of the action; quantity `Q` typed by the maker.

```
Required max loan          = 4,80,000.00
Required collateral value  = 4,80,000.00 ÷ 50% = 9,60,000.00
Minimum quantity           Q = ceil(9,60,000.00 ÷ P)
Line value                 = Q × P            (rounded to the paisa)
Line max loan              = Q × P × 50 ÷ 100 (rounded to the paisa)
Sanction allowed           when 4,80,000.00 ≤ line max loan  (F3)
```

**With the controlled feed** (recommended so the stress figures line up exactly): Q = **1,000**
units, P on sanction day = **₹960.00** → value ₹9,60,000.00, max loan ₹4,80,000.00 =
requested (allowed: equal is not more).

**With the live FSDB price**: record P, set Q = ceil(9,60,000 ÷ P). Example only: at P =
₹1,250.00, Q = 768, value = ₹9,60,000.00, max loan = ₹4,80,000.00. If Q × P × 0.5 falls a
paisa short because of rounding, raise Q by 1. Record the adjustment in the tracker.

### 4.2 Test cases

**A-01 Create sanction at max loan** (Critical)
- Preconditions: PRE-01..07 passed; BP-A recorded.
- Input: Company code 9990; Customer BP-A; Loan type LAS; Start date = execution date; Collateral line: type 23C Equity, security 400118, quantity Q; Requested amount 4,80,000; Penal interest 24%; no end date (SAP keeps 31-12-2999, `applications.mjs` SANCTION_END_DATE).
- Steps: Applications & sanctions → **New application** → fill → wait for the FSDB value under the line → Save and initiate pledging.
- OData: `ZFS_SD_LASSANCTION` `POST LasSanction` (header), then `POST LasSanction(CompanyCode='9990',SrNo='…')/_Collateral` per line (`docs/SAP-INTEGRATION.md:235-263`).
- Expected API: 201 for both; SAP returns `SrNo` (number range ZFS_LAS01); LAS stores it as `sapSrNo`.
- Expected SAP: T001 row Status `01`, `CustomerCode` BP-A without leading zeros, `RequestedAmount` 480000.00, `PenalInterest` 24, `CollateralValue` Q×P, `MaxLoanAmount` Q×P×0.5, `LtvPct` 50, `LoanType` LAS; T003 row Security 400118, Quantity Q, CollateralValue (per unit) P, LtvPct 50, MaxLoanAmount Q×P×0.5, Currency INR. No Sanction No yet.
- Expected UI: application under **Pending** with Pledging "Not initiated" then "Initiated"; no Sanction No.

**A-02 Requested = max loan + ₹1** (High): same as A-01 with requested 4,80,001 (controlled feed) → refused: "Requested amount cannot exceed the max loan amount of 4,80,000." No T001 row created (the check runs before the SAP POST; verify no orphan row in Sanctions → All).

**A-03 Penal interest 51%** (Medium): form error "Cannot be more than 50%." (`workflowForms.js:285`); server caps at 50 (`applications.mjs` `number(b.penalCharges, 0, 50)`).

**A-04 Unpledged application** (High): log in as checker before TPI pledges → the application is **not** in Pending (`ApplicationsPage.jsx:43`). After TPI reports Pledged it appears.

**A-05 Checker Approve** (Critical)
- Steps: checker opens the application → **Approve**.
- OData, in order (F5): `API_BUSINESS_PARTNER` read/POST `A_BusinessPartnerRole` (adds TR0150, TR0151, CMMF03 if missing) → `ZFS_SD_TRMSECDEAL` `POST SecurityDeal` → `ZFS_SD_LASSANCTION` `PATCH LasSanctionCollateral` (If-Match) → `ZFS_SD_TRMFAC` `POST Facility` → fee posting → `POST Facility(...)/…Settle` → `PATCH LasSanction`.
- Expected SecurityDeal payload: CompanyCode 9990, ProductType 23C's product type, SecurityClass 400118, Partner BP-A, TransactionType `100`, SecuritiesAccount `1000`, ValuationClass `7` for Stock (`ValuationClassBy.Stock`, else `3`), NumberOfUnits Q, Price P, PaymentAmount Q×P, the four dates = approval date (`config/sap-services.json` trmSecDeal.defaults; `docs/SAP-INTEGRATION.md:138-143`).
- Expected Facility payload: CompanyCode 9990, Partner BP-A, StartTerm / ContractDate / CreditLineValidFrom = start date, EndTerm 31-12-2999, CreditLineAmount 480000.00, Currency INR, ProductType LAS, TransactionType 100, ValuationClass 006.
- Expected SAP: T003 line `PurTransaction` = the deal number, `PurCoCode` 9990, `Quantity` Q; facility ActivityCategory 20 (settled); T001 Status `02`, `SanctionNo` = facility number.
- Expected UI: "Successfully Approved / Sanction No: …"; the sanction moves to **Approved**; Sanction details show the line's transaction number.
- Record: Sanction No, security deal number.

**A-06 Approve retried after a failed stage** (Critical): make the facility stage fail in a test environment (e.g. PRE-05 not met) → message "Facility creation failed" with SAP's text; LAS saves nothing. Fix, Approve again → **no second SecurityDeal** (line's `PurTransaction` already set is skipped, "deal … already recorded, skipped"), one facility. Evidence: SAP deal list for BP-A shows one deal.

**A-07 Maker approves own** (High): same user as maker → refused (four-eyes). No SAP call.

**A-08 Push Back and resubmit** (High): checker → Reverse with reason → application under **Reversed** with the reason; T001 PATCH (stage sync); maker edits quantity → Resubmit → back in Pending. Requested still capped by the recalculated max loan.

**A-09 Reject** (High): checker → Reject with reason → under **Rejected**; T001 PATCH. Approve no longer offered.

**A-10 Drawdown for monitoring** (High): one drawdown of ₹1,00,000 (any terms) approved, so the facility has an active TRM deal (§5.2 for the drawdown steps). Limit Monitoring itself needs only the approved sanction (F13); the shortfall monitor needed a drawdown.

### 4.3 Limit Monitoring report (A-11 … A-14)

Screen: **Limit monitoring**. Data: `GET /api/collateral-monitoring/live` + `GET /api/sanctions`
(`limit-monitor.mjs:5-8`). Columns include Updated Price (₹), Updated Total Amount (₹), Updated
Max Loan Amount (₹), Status, Action (`LimitTree.jsx:79-81`). Cards: Total Facilities Monitored,
Collateral Value Decreased, Action Required, No Action Required.

| ID | Controlled price P | Updated Total = 1,000 × P | Updated Max Loan = ×50% | Sanctioned | Expected Status | Action button |
|---|---:|---:|---:|---:|---|---|
| A-11 | 960.00 | 9,60,000.00 | 4,80,000.00 | 4,80,000.00 | No Action Required (equal is not a breach) | Disabled |
| A-12 | 1,000.00 | 10,00,000.00 | 5,00,000.00 | 4,80,000.00 | No Action Required | Disabled |
| A-13 | 900.00 | 9,00,000.00 | 4,50,000.00 | 4,80,000.00 | Action Required, shortfall 30,000.00 | Enabled |
| A-14 | none for INE002A01018 | blank | blank | 4,80,000.00 | "—" (unknown), never a breach | Disabled |

Rule: `limitCheck` in `src/pages/reports/limitMonitoring/model.js`: difference = max loan − sanctioned, rounded to the paisa; < 0 → action.

### 4.4 Three-consecutive-EOD alert (A-15 … A-22)

Each EOD the monitor captures the facility's figures once, after 18:30 IST, and keeps them
(`data/limit-monitoring.json` `days`). Your stress data, with Q = 1,000:

| EOD (test dates) | Controlled P | Total collateral | Updated max loan | Sanctioned > max loan? |
|---|---:|---:|---:|---|
| Mon 16-11-2026 | 940.00 | 9,40,000.00 | 4,70,000.00 | TRUE |
| Tue 17-11-2026 | 920.00 | 9,20,000.00 | 4,60,000.00 | TRUE |
| Wed 18-11-2026 | 900.00 | 9,00,000.00 | 4,50,000.00 | TRUE |

The rule (`alertDue`) was run on these and the variants below on 2026-11-11; these are its outputs,
so they are the expected results:

| ID | Days captured | Expected on the last day | Breach key |
|---|---|---|---|
| A-15 | Mon 4,70,000 · Tue 4,60,000 · Wed 4,50,000 | **Email due** | `9990/<facility>|2026-11-16` |
| A-16 | Mon 4,90,000 · Tue 4,60,000 · Wed 4,50,000 | No email: "Below the Sanctioned Amount on 2 consecutive EOD days of 3." | — |
| A-17 | Mon 4,70,000 · Tue 4,60,000 · Wed 4,80,000 (recovered) | No email: "The Updated Max Loan Amount is not below the Sanctioned Amount." | — |
| A-18 | Wed exactly 4,80,000 | No email (equal is FALSE) | — |
| A-19 | Fri 13 breach · Sat/Sun no market · Mon 16 breach · Tue 17 breach | **Email due** on Tue (weekend skipped) | `…|2026-11-13` |
| A-20 | Mon breach · Tue not run (or failed) · Wed breach | No email: "Below … on 1 consecutive EOD day of 3." | — |
| A-21 | A-15 then Thu 19 breach (4,40,000) | Due again with the **same key** → no second email | `…|2026-11-16` |
| A-14b | Wed price missing | No email: "FSDB has no price …" (unknown is never TRUE) | — |

Expected email (A-15): to BP-A's default email in SAP (`bp-details.mjs`), never another
address; the three days' figures frozen as captured; delivery "Accepted by mail server" with
the SMTP message id, never "Delivered". With `LIMIT_MONITOR_EMAILS` off (A-22): recorded "Not
sent: limit alert e-mails are disabled (LIMIT_MONITOR_EMAILS)", and sent on a later run once on.
A failed send is retried after 30 minutes, at most 3 attempts.

Steps for each: set the controlled price for the day → after 18:30 IST trigger the run (scheduler,
or `POST /api/limit-monitoring/eod/run`) → `GET /api/limit-monitoring/eod` → Limit monitoring →
EOD alerts panel. Evidence: the `days` and `alerts` entries in the store, and the mail log.

Automated equivalent (no SAP, no feed needed): `tests/limit-monitoring.test.mjs` covers the pure
rule; run it as regression (§11).

### 4.5 Coverage of the requested price cases

| Requested case | Test |
|---|---|
| Increasing price | A-12 |
| Decreasing price | A-13 |
| Below required coverage | A-13, A-15 |
| Missing historical price | A-14, A-14b |
| No breach | A-11, A-12 |
| One or two breach days | A-16, A-20 |
| Three consecutive | A-15, A-19 |
| Third day false | A-17, A-18 |

### 4.6 Historical FY2012 / FY2020 (A-23, A-24): BLOCKED

- LAS sanctions exist only as ZFS_LAS_WEB_T001 rows, numbered from ZFS_LAS01 since 2026
  (first test row 10000004, `docs/SAP-INTEGRATION.md:270`). A TRM facility from 2012 or 2020
  has no T001/T003 rows, so neither the Sanctions tab nor Limit Monitoring lists it.
- FSDB returns at most the last 7 days (F14); EOD snapshots are only those captured on the day.
  There is no historical price source in LAS and no back-fill.
- Search to run (read-only): Sanctions → All, filter by start date; ask the SAP team for TRM
  facilities with contract dates in FY2011-12 and FY2019-20 for company code 9990.
- Approved data-preparation route, if the business needs it: SAP team migrates legacy facilities
  into T001/T003 through a reviewed migration program, and supplies a dated price history through
  a test FSDB endpoint. Not through direct table edits, and not by back-dating LAS records.

---

## 5. Scenario B: Prepayment and cash flow, 400121 (Bharti Airtel)

### 5.1 Sanction (B-01)

```
Required max loan          = 2,40,000.00
Required collateral value  = 4,80,000.00
Q = ceil(4,80,000.00 ÷ P_400121)
Controlled feed: Q = 400, P = 1,200.00 → value 4,80,000.00, max loan 2,40,000.00
```
Steps and expected results as A-01 and A-05, with BP-B and 400121. Record Sanction No.

### 5.2 Drawdowns (B-02, B-03)

Loans & drawdowns → the sanction → new drawdown. Inputs (`loans.mjs` drawdownTerms):

| Field | DD1 | DD2 |
|---|---|---|
| Amount | 1,20,000 | 80,000 |
| Start date | S (≥ sanction start) | S |
| End date | S + 12 months | S + 12 months |
| Interest category | Fixed (1) | Fixed (1) |
| Rate | r (record; 0.01–50) | r |
| Interest frequency | Monthly (01) | Monthly (01) |
| Calculation method | ACT/365 (3) | ACT/365 (3) |
| Month end | No (02) | No (02) |
| Principal repayment type | **Bullet (02)** | **Bullet (02)** |
| Fee/Charges | none | none |

Bullet keeps one principal due (1120) at the end date, so every partial prepayment before it is
prepayable (F12) and the expected principal is simple.

- OData: maker → `ZFS_SD_LASDRAWDOWN` `POST LasDrawdown` (SAP numbers SrNo, the Drawdown No);
  checker Approve → `ZFS_SD_TRMIRATE` `POST InterestRateInstrument` (FacilityCompanyCode 9990,
  Facility = Sanction No) → `ZFS_SD_TRMDEALITEM` interest condition PATCH (frequency) → Settle
  → disbursement flow posting (TBB1) → `PATCH LasDrawdown` (TransactionNo).
- Expected SAP: one TRM deal per drawdown (the Disbursement No); flows 1106 (disbursement),
  1200 interest per month, 1120 at the end date; T008 one row per flow.
- Expected drawing power after both: min(2,40,000, 2,40,000) − 2,00,000 = **40,000.00**.
- **B-03**: DD3 of 40,001 → "Amount exceeds available drawing power, including pending requests."
  DD3 of 40,000 with DD1 still pending also refused (pending counts).

Expected interest per period (for checking SAP's 1200 flows, F12 does not post interest):
`interest = principal × r ÷ 100 × days ÷ 365`, days = actual days in the period (ACT/365). VERIFY
on the deal display which day the first period starts and whether the start day is counted;
record SAP's figures beside the formula and flag any difference.

### 5.3 The prepayment sequence, mapped to disbursements

A prepayment is for one disbursement (F12). Your sequence, adjusted only by splitting across DD1
and DD2:

| Step | Request | Disbursement | Principal before | Prepayment | Principal after (that DD) | Total principal |
|---|---|---|---:|---:|---:|---:|
| 1 | Drawdowns | DD1 + DD2 | — | — | 1,20,000 / 80,000 | 2,00,000 |
| 2 | Partial (03), Oldest Dues First | DD1 | 1,20,000 | 50,000 | 70,000 | 1,50,000 |
| 3 | Partial (03), Oldest Dues First | DD2 | 80,000 | 30,000 | 50,000 | 1,20,000 |
| 4a | Full Early Repayment (01) | DD1 | 70,000 | 70,000 + interest to Revised End Date | 0 | 50,000 |
| 4b | Full Early Repayment (01) | DD2 | 50,000 | 50,000 + interest to Revised End Date | 0 | 0 |

### 5.4 Receipts that fund it (B-04)

Prepayment draws on approved receipts' unallocated balance, the disbursement's own receipts first,
then the sanction's, then the customer's (`services/prepayment.mjs` header). Create, as maker,
then approve as checker (Collections → Create Receipts; `ZAPI_FS_LAS_WEB_T007_O4` `POST
LasWebReceipt`, then `PATCH` Zstatus 02):

| Receipt | Sanction | Disbursement | Amount | Receipt date | Purpose | UTR |
|---|---|---|---:|---|---|---|
| R-B1 | B | DD1 | 50,000.00 | ≤ step 2 date | 06 Full prepayment or 05 Settlement | unique |
| R-B2 | B | DD2 | 30,000.00 | ≤ step 3 date | as above | unique |
| R-B3 | B | DD1 | 70,000.00 + I₁ | ≤ step 4a date | as above | unique |
| R-B4 | B | DD2 | 50,000.00 + I₂ | ≤ step 4b date | as above | unique |

I₁, I₂ = the settlement interest the Full screen shows (record it; formula below). Do **not**
allocate these receipts while interest dues are open, or the allocation spends them on interest
first (F8). A receipt never allocated holds its whole Amount.

### 5.5 Prepayment test cases

Screen: **Prepayment** (maker), **Prepayment Approval** / Prepayment page (checker). OData:
`ZFS_SD_LASPREPAY` `POST` (T014, Zstatus 01) on maker Confirm; on checker Approve: receipts'
`ZbAmt` PATCH (T007), 1108 MainFlow posting on the TRM deal (`ZFS_SD_TRMDEALITEM`
AdditionalFlow / MainFlow, `PrepaymentFlowType` 1108), T014 Zstatus 02.

**B-05 Partial ₹50,000 on DD1** (Critical)
- Input: Company 9990; Disbursement DD1; Prepayment Type Partial Prepayment; Prepayment Date d₂ (before DD1's end date); Prepayment Amount 50,000; Charges 0; Allocation Method Oldest Dues First.
- Expected calculation: Total = 50,000 + 0 + 18% × 0 = **50,000.00**; Available Excess ≥ 50,000 (R-B1); principal ahead (1120 due after d₂) = 1,20,000 ≥ 50,000.
- Expected after Approve: one 1108 flow of 50,000.00 on the 1120 due's date; R-B1 ZbAmt 0.00; T014 Zstatus 02; outstanding principal DD1 = **70,000.00**; KPI Principal Outstanding falls by 50,000.
- Interest after the prepayment (SAP's, not LAS's): `70,000 × r ÷ 100 × days ÷ 365` per period from d₂ on. VERIFY that SAP recalculates the 1200 flows after the 1108 posting; if the deal still shows interest on 1,20,000, log a defect.

**B-06 Partial ₹30,000 on DD2** (Critical): as B-05 with DD2, R-B2 → DD2 principal **50,000.00**; total **1,20,000.00**.

**B-07 Full early repayment** (Critical)
- Input: DD1, Prepayment Type Full Early Repayment, Prepayment Date d₄, Revised End Date e (d₄ ≤ e < original end date).
- Expected settlement (`settlement()` in `services/prepayment.mjs`): every open principal due (70,000), every interest due whose period ends by e, plus the interest of the period containing e for the days up to it: `I₁ = 70,000 × r ÷ 100 × (e − period start) ÷ 365` plus unpaid earlier 1200 dues. Prepayment Amount must be ≥ settlement total, else "Prepayment Amount must cover the full settlement total (…)."
- Expected posting: 1108 for the principal only (interest is not posted, F12). Record SAP's own settlement interest and compare; any difference is a finding.
- Repeat for DD2. Expected total principal **0.00**.

**B-08 Prepayment Date = the 1120 due date** (High): prepayable dues are strictly after the Prepayment Date → nothing prepayable; "Prepayment Amount is more than the principal that can still be prepaid (0.00)." for any amount.

**B-09 Prepayment Date after the due date** (High): as B-08 (no principal due after it). For a Full repayment also "Prepayment Date must be before the original end date (dd-mm-yyyy)."

**B-10 Above principal ahead** (High): DD1 with 70,000 left, Partial 70,000.01 → "Prepayment Amount is more than the principal that can still be prepaid (70,000.00)."

**B-11 Zero / blank** (Medium): "Please enter Prepayment Amount." Nothing sent to SAP.

**B-12 Above available excess** (High): Total 60,000 with 50,000 excess → "Total Prepayment Amount exceeds Available Excess Amount."

**B-13 Duplicate / repeated submission** (High): Confirm twice, or a second request for DD1 while the first is pending → the disbursement is not eligible while a request is pending (`eligible()`), and pending requests take their share of the receipts first. Expect one T014 row. Double-click on Confirm sends one request.

**B-14 SAP posting failure** (High, test environment): make the 1108 posting fail (e.g. a closed posting period) on Approve → T014 stays 01; receipts' ZbAmt unchanged or restored; the checker sees SAP's message. VERIFY the order of writes in `sap/prepayment.mjs` approve: receipts are reduced **before** the posting, so check for a half-done state and log it if found.

**B-15 Reject / Push Back / Resubmit** (High): Reject needs 10–200 characters ("Give a rejection reason of at least 10 characters …") → Zstatus 03, nothing posted. Push Back needs 10–200 characters → Zstatus 04; maker Resubmit rewrites the same Prepayment No. → 01. The request's maker cannot decide it.

**B-16 T008 after posting** (Critical): after B-05, read the DD1 dues (`GET /api/sap/allocation-book`, DPD report). The code says LAS does not update T008 (F12, "VERIFY REQUIRED"). Expected business result: the 1120 due shows 70,000 open. If T008 still shows 1,20,000, DPD and allocation overstate DD1 → **defect**.

---

## 6. Scenario C: DPD and receipt allocation, 400117 + 400119 + 400120

### 6.1 Design adjustments, and why

1. **Collateral base is the FSDB price, not nominal value (F1).** For ₹1,80,000 at 50%, collateral value ≥ ₹3,60,000:
   `Σ Qᵢ × Pᵢ × 0.5 ≥ 1,80,000`. Controlled feed: 400117 Q=100 @ 1,200.00 (1,20,000); 400119 Q=100 @ 1,200.00 (1,20,000); 400120 Q=150 @ 800.00 (1,20,000) → value 3,60,000.00, max loan **1,80,000.00**.
2. **Staggered due dates.** A sanction-wise receipt pays the sanction's dues by due date then priority then disbursement (F8); the disbursement on the receipt is ignored. Three ₹10,000 dues on the same date cannot each be paid by "their" receipt. So: DD1's due **01-12-2026**, DD2's **02-12-2026**, DD3's **03-12-2026**, and each receipt is allocated as of its own due date.
3. **Only principal dues before the key dates.** Interest frequency **End of Term** and no Fee/Charges on the drawdowns, so no 1200 or 1901 due (priority 2 / 1) falls before the key dates and takes the receipts first.
4. **Timing.** Allocation takes dues on or before the allocation date. If SAP refuses back-dated deals (PRE-10), run C-05..C-11 on or after the due dates in real time.
5. **Separate sanction C2** for the no-payment and multi-payment cases, so their receipts cannot touch C1's dues.

### 6.2 Sanction and drawdowns (C-01, C-02, C-12)

C1 as A-01/A-05 with BP-C, three lines, requested 1,80,000, Penal interest **24%**.

Drawdowns of C1, all User Defined (04), interest End of Term (05), ACT/365, Fixed, rate r, no fees:

| DD | Amount | Start | End | User Defined schedule rows (Due Date: Principal) |
|---|---:|---|---|---|
| DD1 | 70,000 | 15-11-2026 | 15-11-2027 | 01-12-2026: 10,000 · 15-11-2027: 60,000 |
| DD2 | 60,000 | 15-11-2026 | 15-11-2027 | 02-12-2026: 10,000 · 15-11-2027: 50,000 |
| DD3 | 50,000 | 15-11-2026 | 15-11-2027 | 03-12-2026: 10,000 · 15-11-2027: 40,000 |

Expected: schedule rows sum to the amount (`checkSchedule`), written to ZFS_LAS_WEB_T018
(`ZFS_SD_LASREPAYSCH`); on Approve SAP makes one 1110 flow per row (PRE-09); T008 one row per
flow. Drawing power after all three: 1,80,000 − 1,80,000 = **0.00**.

**Alternative if PRE-08/PRE-09 fail:** Bullet drawdowns with End dates 01-12, 02-12, 03-12-2026
and amounts 10,000 each (1120 dues, priority 4 known), plus a fourth drawdown for the rest of the
limit. Same receipts and expected results; the due is the whole drawdown.

C2 (C-12): BP-C, 400117 Q=100 @ 1,200.00 → max loan 60,000; requested 20,000; penal 24%. Two
User Defined drawdowns: DD4 10,000 with one row 01-12-2026: 10,000 (no-payment case); DD5
10,000 with one row 01-12-2026: 10,000 (multi-payment case). Both end 01-12-2026.

### 6.3 Receipts (C-03, C-04, C-15)

Collections → Create Receipts (maker), Submit for Approval → checker Approve. Fields
(`services/receipts.mjs`): Company Code, Customer, Sanction (optional), Disbursement (optional,
needs its sanction), Purpose of Collection, UTR Type, UTR No. (≤ 22 characters, one receipt per
UTR), Receipt Date (future allowed), Amount ≥ 0.01.

| Receipt | Sanction | Amount | Receipt date | For |
|---|---|---:|---|---|
| R-C1 | C1 | 10,000.00 | 01-12-2026 | Case 1 exact |
| R-C2 | C1 | 12,000.00 | 02-12-2026 | Case 2 excess |
| R-C3 | C1 | 6,000.00 | 03-12-2026 | Case 3 short |
| R-C4 | C2 | 2,000.00 | 06-12-2026 | Multi, 1st |
| R-C5 | C2 | 3,000.00 | 11-12-2026 | Multi, 2nd |
| R-C6 | C2 | 5,000.00 | 16-12-2026 | Multi, 3rd |

Expected per receipt: `POST LasWebReceipt` 201, SAP `SrNo` = Receipt No. (ZFS_LAS03), Zstatus 01;
on Approve `PATCH` Zstatus 02, ChangedBy = checker. Amount travels as a two-decimal string (`"10000.00"`).

- **C-04 Duplicate UTR**: a second receipt with R-C1's UTR → refused (one UTR, one receipt); a rejected receipt's UTR may be reused.
- **C-15**: a receipt Rejected (03) or Pushed Back never reaches Allocations, never reduces T008, never counts in penal (`paymentCounts`).

### 6.4 Allocation and expected results per case

Allocations page (checker): select the receipt, Allocation Date = its due date, preview, Confirm.
SAP's `allocate` action writes T008, T007 and T013 in one LUW, all or nothing.

| ID | Receipt | Alloc. date | Due before | T008 after (ZaAmt / ZbAmt / ZaFull) | Receipt after (ZbAmt / status) | T013 rows |
|---|---|---|---:|---|---|---|
| C-05 Exact | R-C1 10,000 | 01-12-2026 | DD1 10,000 | 10,000.00 / 0.00 / X | 0.00 / **Allocated** | 1 × 10,000.00 |
| C-06 Excess | R-C2 12,000 | 02-12-2026 | DD2 10,000 | 10,000.00 / 0.00 / X | **2,000.00 / Approved** (not allocated) | 1 × 10,000.00 |
| C-07 Short | R-C3 6,000 | 03-12-2026 | DD3 10,000 | 6,000.00 / **−4,000.00** / blank | 0.00 / Allocated | 1 × 6,000.00 |

C-06's ₹2,000 stays on R-C2 (F8: no longer parked as an advance). It shows as Excess in
Prepayment and can fund a prepayment; it is not applied to any other due by itself. No negative
overdue anywhere.

**C-09 Excess re-selected**: if R-C2 is selected again in a run dated 03-12-2026 **before** C-07,
its 2,000 pays DD3's due (sanction-wise, F8), and C-07's expected values become ZaAmt 8,000 /
ZbAmt −2,000. This is correct behaviour but breaks case independence: run C-07 first, or leave
R-C2 out.

**C-16 Allocation failure** (test environment): SAP refuses the action → nothing written to T008,
T007 or T013 (one LUW); the checker sees SAP's message; the receipt stays Approved with its full
balance.

### 6.5 DPD report expected results (C-08, C-10, C-11, C-13, C-17)

Report: Reports & audit → DPD / Ageing Report; `GET /api/reports/dpd?keyDate=…&customer=…&disbursement=…&testRun=true`.
Formulas: DPD = key date − oldest unpaid due date (F10); penal = Σ outstanding × 24 × days ÷ 36,500 (F11), exact, shown to 2 decimals. Values below were produced by running `server/services/dpd-charges.mjs` on these inputs on 2026-11-11.

Key date **31-12-2026**:

| Case | DD | Due | Paid (date) | Overdue principal | DPD | Band | Penal (to date) | Penal periods |
|---|---|---|---|---:|---:|---|---:|---|
| C-05 Exact | DD1 | 01-12 · 10,000 | 10,000 (01-12) | 0.00 | 0 | Standard | 0.00 | none |
| C-06 Excess | DD2 | 02-12 · 10,000 | 12,000 (02-12) | 0.00 | 0 | Standard | 0.00 | none; excess 2,000 is not on the due |
| C-07 Short | DD3 | 03-12 · 10,000 | 6,000 (03-12) | 4,000.00 | 28 | SMA-0 | **73.64** | 04-12..31-12, 28 d × 4,000 |
| C-10 None | DD4 | 01-12 · 10,000 | — | 10,000.00 | 30 | SMA-0 | **197.26** | 02-12..31-12, 30 d × 10,000 |
| C-11 Multi | DD5 | 01-12 · 10,000 | 2,000 (06-12), 3,000 (11-12), 5,000 (16-12) | 0.00 | 0 | Standard | **69.04** | see §7.4 |

C-07 check: 4,000 × 24% × 28 ÷ 365 = 26,880 ÷ 365 = 73.6438 → 73.64. Outstanding principal column
for DD1–DD3 also includes the end-date rows if the report counts future dues as outstanding (F10
"every principal due unpaid as of the key date"): record it and VERIFY against the business definition.

**C-13 Band movement (DD4, no payment):**

| Key date | DPD | Band | Penal to date (24%) |
|---|---:|---|---:|
| 01-12-2026 | 0 (due on the key date is not overdue) | Standard | 0.00 |
| 02-12-2026 | 1 | SMA-0 | 6.58 |
| 31-12-2026 | 30 | SMA-0 | 197.26 |
| 01-01-2027 | 31 | SMA-1 | 203.84 |
| 31-01-2027 | 61 | SMA-2 | 401.10 |
| 02-03-2027 | 91 | NPA | 598.36 |

(10,000 × 0.24 × days ÷ 365: 1 → 6.5753; 31 → 203.8356; 61 → 401.0959; 91 → 598.3562.)

**C-17 Intermediate key date on DD5 (F10 limitation)**, run after all three payments:

| Key date | Expected by the code | Business expectation | Result |
|---|---|---|---|
| 10-12-2026 | ZrecDate 16-12 > key → **whole 10,000 unpaid, DPD 9**; penal 52.60 (from T013: 4 d × 10,000 + 5 d × 8,000) | 8,000 unpaid on 10-12 | Mismatch in the overdue amount: log as defect / limitation (T008 keeps one receipt date per due) |
| 31-12-2026 | 0 unpaid, DPD 0, penal 69.04 | same | Pass |

**C-14 Penal rate blank**: a sanction with no penal interest → penal columns blank with the reason, never 0.00 (`penalRate`).
**C-18 Final run**: Test Run off → refused (501, FINAL_RUN): no service writes T012/T013/asset class.
**C-19**: two runs at the same key date give identical rows and totals.
**C-20**: Customer No. and Disbursement No. with and without leading zeros select the same rows.

---

## 7. Calculation sheets

### 7.1 Collateral and max loan (all scenarios)
`line value = round2(Q × P)`; `line max loan = round2(line value × LTV ÷ 100)`; `max loan = Σ`;
`blended LTV = round2(max loan ÷ value × 100)`. P = FSDB price for the ISIN at the time of the
action (record the FSDB timestamp shown under the line). Inputs: Q typed; LTV from T002.

### 7.2 Drawing power
`drawing power = max(0, min(sanctioned, max loan) − outstanding)`; a request also subtracts pending drawdowns.

### 7.3 Interest (SAP's, checked by hand)
`interest(period) = principal × r ÷ 100 × actual days ÷ 365` (ACT/365); principal changes on the
1108 date. LAS does not compute or post interest for prepayments; SAP's deal does. VERIFY first-day /
last-day counting and rounding on the deal display, then fix the expected values.

### 7.4 Penal charges, your reference vs the implementation

Due 10,000 on 01-12-2026, 24% p.a., ACT/365, payments 2,000 (06-12), 3,000 (11-12), 5,000 (16-12):

| Period (implemented) | Days | Balance | Penal |
|---|---:|---:|---:|
| 02-12 to 05-12 | 4 | 10,000 | 26.3014 |
| 06-12 to 10-12 | 5 | 8,000 | 26.3014 |
| 11-12 to 15-12 | 5 | 5,000 | 16.4384 |
| **Total** | 14 | | **69.04** |

Your reference (₹75.62) charges each payment date at the balance before the payment (5 + 5 + 5
days from 02-12 to 16-12). The implemented rule charges the payment date at the balance after it,
and stops on 15-12. Difference ₹6.58 = one day on 10,000 at 24% (6.5753): the reference charges
10,000 for 5 days (02-12 to 06-12), the implementation for 4 (06-12 is charged at 8,000); the
later two periods are 5 days at the same balances in both. **This is a business-rule
decision, not a calculation error.** The implementation follows `Book1.xlsx` as given on
2026-11-04 (`dpd-charges.mjs` header). Log it as an open item; do not change the expected value
until the business confirms which convention applies.

### 7.5 Prepayment totals
`Total = Prepayment + Charges + round(Charges × 18 ÷ 100)`; partial principal allocated by method;
only principal is posted (1108).

### 7.6 Limit monitoring
`Updated Max Loan = Σ round2(Q × P_today × LTV ÷ 100)`; breach when `paise(Sanctioned) > paise(Updated Max Loan)`.

---

## 8. SAP / OData verification checklist (per test)

| Check | Where |
|---|---|
| Request URL, method, body | Server log `[sap]` lines (`client.mjs` logs the body sent and SAP's status and reply, never the auth header) |
| CSRF token fetched per service | Server log |
| Response status 200/201/204; error text | Server log; UI message shows SAP's own text |
| ETag / If-Match on every PATCH; one retry on 412 | Server log |
| Leading zeros: SAP returns `CustomerCode`, `SanctionNo`, `DisbursementNo` unpadded | Compare UI, T001, T007 |
| T001 / T003 rows | Sanctions → All; Sanction details |
| Security deal, facility, TRM deal | Sanction details → transaction links; Drawdown No opens SAP's TRM deal display |
| T007 receipt | Collections lists |
| T008 dues, T013 history | Allocations page; Reports → Collection lists → Allocation lines |
| T014 prepayment | Prepayment Approval |
| Audit | Reports & audit; events `SAP_SECURITY_DEAL_CREATED`, `SAP_FACILITY_CREATED`, `SAP_*_FAILED`, `SAP_*_ORPHANED` |
| Nothing written to SAP tables directly | Testers use the UI and API only (project rule: SAP is read-only to LAS testers) |

---

## 9. Execution sequence

1. PRE-01 … PRE-10. Stop at any failure and record it.
2. Scenario A: A-01 → A-04 → A-07 → A-08 → A-09 (on a second application) → A-05 → A-06 (test env) → A-10 → A-11..A-14 → A-15..A-22 over three or more trading days.
3. Scenario B: B-01 → B-02 → B-03 → B-04 → B-11, B-12, B-10 (negative, before any posting) → B-05 → B-16 → B-13 → B-15 → B-06 → B-08, B-09 → B-07 → B-14 (test env).
4. Scenario C: C-01 → C-12 → C-02 → C-03 → C-04 → C-15 → C-05 → C-07 → C-06 (C-07 before C-06's receipt could be re-selected) → C-09 (optional, separate) → R-C4..R-C6 allocated as of their dates → C-08, C-10, C-11, C-13, C-17 → C-14, C-18, C-19, C-20 → C-16 (test env).
5. E-01, E-02, then the regression checklist.

---

## 10. Dependencies, blocked tests and open items

| ID | Item | Blocks | Owner |
|---|---|---|---|
| O-1 | SI authorization not set for BPs created outside LAS (F6); sanction Approve does not set it | A, B, C if the chosen BP lacks it | SAP / LAS dev |
| O-2 | Payment details on BP (TR0151) | All facilities | SAP |
| O-3 | T012 priority and flow category of 1110 / 1130 / 1140 (F9) | C allocation, DPD | SAP |
| O-4 | User Defined repayment ABAP status (PRE-09) | C as designed | SAP |
| O-5 | Controlled FSDB endpoint for test | A-12..A-22, exact sizing | LAS / infra |
| O-6 | Historical facilities and prices (F14) | A-23, A-24 | Business / SAP |
| O-7 | Penal day convention, ₹69.04 vs ₹75.62 (§7.4) | Sign-off of C-11 | Business |
| O-8 | T008 not updated by prepayment (F12, B-16) | DPD after prepayment | LAS / SAP |
| O-9 | T008 single receipt date per due (F10, C-17) | Intermediate-date DPD | SAP |
| O-10 | Borrower must not be the collateral's issuer BP (F15) | B, C with 700000461 | Business |
| O-11 | Receipt `Amount` column typed `TB_RFHA` (13-character string) (`docs/SAP-INTEGRATION.md:294`) | Receipts ≥ ₹10,00,00,00,000 | SAP |
| O-12 | Outstanding principal definition in the DPD report (future dues or not) | C-08 sign-off | Business |

---

## 11. Defect template

| Field | Content |
|---|---|
| Defect ID | DEF-nnn |
| Test Case ID | |
| Title | One line |
| Severity | Critical / High / Medium / Low |
| Environment | URL, SAP client, date and time (IST) |
| Preconditions | BP, Sanction No, Drawdown No, Receipt No. |
| Steps | Numbered, as executed |
| Expected | With the formula and source |
| Actual | Screen value, OData response, SAP table value |
| Evidence | Screenshot, server log extract, SAP document number |
| Layer | UI / LAS server / OData service / SAP ABAP / configuration / data |
| Likely root cause | |
| Status | New / Assigned / Fixed / Retest / Closed |

---

## 12. Regression checklist

Run after any fix, and before each release:

- [ ] `npm test` passes (all `tests/*.test.mjs`), in particular `limit-monitoring`, `dpd-charges`, `dpd-report`, `prepayment`, `prepayment-excess`, `allocation-queue`, `sap-allocation`, `sap-facility`, `sap-drawdown-approve`, `receipts`, `repayment-schedule`, `sap-repayment-schedule`.
- [ ] A-01, A-05 (sanction create and approve) on a fresh BP.
- [ ] B-02 (drawdown approve creates exactly one TRM deal).
- [ ] C-03, C-05 (receipt approve and exact allocation).
- [ ] C-06 (excess stays on receipt).
- [ ] B-05 (partial prepayment posts one 1108).
- [ ] C-08 at a fixed key date matches the stored expected table.
- [ ] A-15 rule outputs (automated test) unchanged.
- [ ] Maker cannot approve own record: sanction, drawdown, receipt, prepayment.
- [ ] No "0" figures and no panel sublines on the pages (UI conventions, 2026-11-11).

## 13. UI and live SAP audit - 16 November 2026

Typography follows `D:/SAP Tool/SAP - Reporting/src/theme/alm.css` and `src/styles.css`: Inter Variable; body and form values 13px; labels and table values 12px; table headers 11px; dialog titles 15px; page titles 23px (21px below 600px); numeric KPI values 22px. Dialog spacing is roomier while retaining compact controls and the existing application colours.

Fixed during this audit:

- Crowded dialog headers, fields and detail sections; wrapping footer actions and long titles on phones.
- Clipped table layout controls and cramped pagination; controls now wrap within their toolbar.
- Dropdowns extending below the viewport; lists use the available space above the field when needed.
- Modal focus reaching hidden tab fields, stale Escape handlers and scroll locking when dialogs close out of order.
- Dark-mode dialog headers and inconsistent heading/table typography.
- The overview used the empty pledged-holdings balance instead of the sanction drawing-power total. It now uses drawing power after utilisation and pending reservations. Missing SAP pledge valuations display as unavailable, rather than creating apparent breaches and 0% LTVs. Actual lending calculations and SAP records are unchanged.

Verification:

| Check | Result |
| --- | --- |
| Browser tests with isolated API fixtures | 33 passed; 17 pages at 390, 768, 1366 and 1920px in both themes, plus customer onboarding, sanction creation/approval, receipt creation/approval/allocation, failure/retry, validation, search, sorting, CSV content, nested dialogs, keyboard focus and dropdown placement |
| Live SAP, read-only | Passed; populated pages, seven reports and record previews at desktop and mobile widths; latest data included 780 customers, 17 applications, 17 loans and 4 receipts |
| Production build | Passed; Vite still reports the existing large-chunk warning |
| Full regression suite | Latest bounded run: 784 tests, 719 passed, 60 failed, 1 timed out/cancelled, 4 skipped |
| Unchanged revision `b9f4f1c` | 781 tests: 716 passed, the same 61 failures, 4 skipped; no added failure signatures |

The live audit signs into a separate local session. It permits reads and the read-only valuation calculation, and blocks business mutations, job execution and notifications. Screenshots containing SAP records remain under the ignored local `test-results/live-sap/` directory.

Open findings:

1. **Existing regression failures:** 61 legacy checks remain nonpassing (60 failures and one timeout in the latest bounded run). Examples include organisation fixtures missing the now-required GSTIN, obsolete screen/status expectations, asynchronous request assertions and older relay-route tests. These failures must be reconciled with current requirements before declaring the entire functional suite green. Full failure names are recorded in `ui-audit-2026-11-16.json`.
2. **SAP collateral consistency:** three sanction summaries differ from their collateral line totals; three maximum-loan summaries also differ (comparison tolerance 0.02). Review the stored header and line values in SAP; the UI audit did not overwrite either source.
3. **SAP term values:** 15 sanction terms exceed 100 years. The current sanction workflow deliberately uses 31 December 2999 for an open-ended sanction (`SANCTION_END_DATE`); a long term alone is not treated as a source error.
4. **Valuation coverage:** 15 active SAP facilities have no local pledged-holdings valuation. The overview marks these as awaiting valuation; use Limit monitoring for current SAP/TPI/FSDB values.

Re-run the isolated browser checks with `npm.cmd run test:browser`. Install Chromium once with `npx.cmd playwright install chromium`.

For an explicitly authorised live read-only check on the running frontend/backend/relay:

```powershell
$env:LAS_LIVE_SAP_UI = '1'
node --env-file-if-exists=.env node_modules/@playwright/test/cli.js test live-sap --output=test-results/live-sap --reporter=list
Remove-Item Env:LAS_LIVE_SAP_UI
```

The bounded full-suite audit command is `node --test --test-force-exit --test-timeout=20000 --test-concurrency=4 tests/*.test.mjs`. Force-exit prevents failed DOM tests' leftover timers from hanging the audit; it does not turn failing assertions into passes. The ordinary `npm test` command remains unchanged.

### Playwright follow-up: wider dialogs and consistent cell text

Opened the running application in a visible Playwright browser with live SAP records and inspected the actual rendered text inside table cells. The previous cell-level font rule did not cover customer header buttons (10px), badges and loan pills (11px), allocation actions (11.5px), or cash-flow tags (10.5px). Those descendants now use the same 12px size as other table values; column headings use 11px and footer totals use 12px. Embedded form controls follow their table's type scale too.

Desktop widths were increased while retaining viewport limits:

| Dialog | Previous maximum | New maximum |
| --- | --- | --- |
| Sanction and drawdown entry | 960px | 1480px |
| Application and customer previews | 900px | 1560px |
| SAP facility display | 820px | 1560px |
| SAP transaction display | 960px | 1560px |
| Receipt preview | 780px | 1480px |
| Full allocation/invoice grids | 1080px | 1680px |
| Cash-flow side drawer | 780px | 1560px |

Re-tested 19 desktop modal/tab views with live SAP data: application, customer, six facility tabs, sanction entry and fees, drawdown entry and fees, six transaction tabs, and receipt allocation breakdown. No horizontal scrolling or table font-size mismatches were found in these desktop dialogs. The live pass also checks the pages at 390px; dense tables on phones retain contained horizontal scrolling to preserve readable values.

The isolated browser suite now has 33 passing checks, including six light/dark and desktop/mobile regressions that inspect actual text nodes, links, badges, action buttons and embedded inputs. Page traversal waits for the selected navigation item before measuring the screen. Production build passed. Business writes, notifications and scheduled job execution were blocked throughout the live inspection.

Latest typography adjustment: table data (including links, badges, controls and totals) and sidebar page labels are now 11.5px, reduced from 12px at the user's request. Table column headings remain 11px. Seven relevant browser checks and the production build passed; computed styles were also verified in the open live application.

### End-to-end follow-up: customer, sanction, receipt and report flows

The combined Playwright run passed **34/34 checks** (33 isolated browser tests and one live read-only test). The live test opens all seven report screens at desktop and phone widths, supplies the required DPD key date, generates its read-only report, applies list selections and returns to the report tiles. No browser exceptions, invalid numeric display text, page overflow or typography mismatches were found. The desktop modal views have no horizontal scroll; dense phone tables retain contained scrolling.

The additional functional journeys use the real UI, production domain commands and allocation calculations, with intercepted HTTP and simulated SAP posting responses. They never write to SAP or send email/WhatsApp messages:

- **Customer onboarding, 390/1366px:** incorrect OTP and remaining attempts, verified contacts, GSTIN/PAN, bank confirmation mismatch, mandatory PAN attachment, masked review, nested policy acceptance, one saved request, a failed DMS upload and retry of that upload without resubmitting the request.
- **Sanction:** collateral price/quantity/LTV produces a 50,000 cap; an excessive amount is rejected; a 40,000 sanction and 1,000 fee save after confirmation; an unpledged request stays out of the checker's queue; a failed facility approval stays pending and retry approves once with the returned facility number.
- **Receipts, 390/1366px:** failed submit preserves input; duplicate clicks create one record; maker cannot allocate; checker approves once; allocation preview and cancellation persist nothing; failed allocation stays approved; retry allocates 1,000 to interest and 1,500 to principal, and a refreshed maker sees the result.
- **Receipt edge cases:** case-insensitive duplicate UTR rejection, clearing dependent selections after company changes, no-invoiced-due modal and disabled submission, lookup failure and Retry.

This pass also fixed receipt-grid inputs that remained 12px because the compact-control rule overrode the shared table scale. They now inherit 11.5px with the other cell values. The complete four-width, two-theme page matrix passed after the fix.

Run all checks including live reads, with frontend 3016, backend 3017 and relay 3001 available:

```powershell
$env:LAS_LIVE_SAP_UI = '1'
node --env-file-if-exists=.env node_modules/@playwright/test/cli.js test
Remove-Item Env:LAS_LIVE_SAP_UI
```

The HTML result is `test-results/browser-report/index.html`; screenshots and traces stay under ignored `test-results/`. Live approvals, accounting postings, settlement and message delivery are not exercised against real accounts. The legacy Node regression failures above remain open; the Playwright result is not a claim that every existing automated test passes.

## 14. Populated readability review and layout correction

The earlier no-overflow checks were insufficient: a preview could pass while a business-partner name occupied three lines in a 170px field. This follow-up inventories the modal renderers in `MODAL_CASES`, renders the production components with long names, email addresses, bank details, large amounts and references, captures each tab, and measures actual text lines and clipping. The catalog imports the application's styles and Inter font. Missing live transaction states are inspected with isolated data; no actual SAP posting or notification is performed.

### Changes

- Replaced the conflicting 86vh height rule and expanded the dialog limits listed above. Short remarks/confirmations use 720px; partner/action dialogs use 1040px. Every dialog remains capped by the viewport.
- Replaced 150–170px detail tracks with 240px minimum tracks. Identity, company, customer, email, address and long narrative fields span their card's row. Cards use a single column when there is insufficient room for two readable cards. Long computed form values receive a full row.
- Increased section spacing, body padding, field gaps, table row padding and footer spacing without increasing the requested 11.5px table/sidebar type. Receipt workflow details span a full row instead of squeezing a third card beside the other two.
- Moved the separate customer/portal Reject, Pushback and Reverse frames onto the shared modal sizing and focus handling. Collateral creation and security previews now use the wider form/preview sizes.
- Reworked invoice detail from one congested table into **Flows and amounts** and **Tax, calculation and posting**. Amount, GST, rate, calculation, status and FI document fields are retained. Numeric/date cells remain on one line; the tables retain their own scrolling on phones.
- Prevented the drawdown tab bar from collapsing on phones. Enlarged onboarding bank fields and reserved a wider row for the account holder. Expanded cash-flow drawers and applied the shared table typography to their portal content.
- Preserved autofocus in customer-action remarks fields and restored focus to the actual opener. Opening a dialog no longer blurs an untouched textarea and immediately shows a required-reason error.
- Excluded generated screenshots/reports from Vite's watcher so writing a review artifact cannot reload an app being inspected.

### Evidence

| Check | Result |
| --- | --- |
| Populated modal catalog | 51 modal families / 61 tab states; 305 unique combinations across 1366, 1920, 768, 390px and 1366px dark mode, including targeted follow-up captures |
| Readability | No clipped fields, short-value wrapping or horizontal modal scrolling in the desktop catalog; phone tables retain contained scrolling |
| Existing browser workflows/layout matrix | 34 passed after the changes, including the new customer-action autofocus/validation check |
| Live screen tour | 69 captured page, tab and available-record views across all 17 navigation pages; no browser exceptions or viewport overflow |
| Live SAP page/report/modal checks | Passed; 292 SAP responses, no SAP HTTP errors; all seven reports checked |
| Relevant domain/form tests | 25 passed: receipt allocation, prepayment and sanction form behaviour |
| Production build | Passed; existing bundle-size warning remains |

The visible Playwright browser was also checked with real SAP data: the application preview's partner name and audit timestamps stayed on one line, and the sanction memo rendered in the enlarged PDF dialog. The searchable local screenshot gallery is `test-results/visual-review-index.html`. SAP captures and test business data stay under ignored `test-results/`; no business records were changed. The older Node suite/source-data review findings in section 13 remain separate and open.

## 15. Application lifecycle redesign and spacing refinement

Replaced the tall lifecycle board with four compact phase summaries and a stage filter area that appears when a phase is selected. The summary figures, phase counts and amounts, returned stages, waiting-on-you filter, record review and work queue navigation retain their existing data and rules. Empty phases now say **No applications**. Workspace links have consistent visible labels and phase-specific accessible names, avoiding wrapped footers on phones. Progress bars align across each row even when attention badges wrap.

The previous stage buttons used the generic `empty` class, which inherited the application's large empty-state padding. Short phase lists also stretched to match the longest phase. Those layouts are removed. With the same live SAP book at 1366 × 900, the register begins at **594px instead of 1073px**: 479px higher. The lifecycle uses a two-column phase layout on phones and tablets.

Modal spacing was refined while retaining the wider dialog limits and 240px minimum detail tracks. Body padding is now 16px × 20px; detail fields use 12px vertical / 20px horizontal gaps; related cards use 14px gaps. Shorter cards no longer stretch to their neighbours' height. Duplicate margins around status and summary strips are removed. Short classification fields such as Customer type share a row; names, emails and long values retain a wider row. Table values and sidebar labels remain **11.5px**, form values 13px and dialog titles 15px.

Validation:

- **44 Playwright checks passed:** all 17 pages at four widths in both themes, populated modal catalog, customer onboarding, sanction, receipt and allocation journeys, and five new lifecycle interaction/role checks.
- **305 modal/tab combinations captured:** 51 modal families / 61 states across five viewport/theme configurations. Every captured tab was reviewed for clipping, short-value wrapping and unnecessary desktop modal scrolling. No findings. Dense phone tables retain contained scrolling.
- **Two live SAP tests passed:** 69 page/tab/record captures plus the live page/report/modal audit; 292 SAP responses, no failed SAP responses, browser errors or layout findings. Seven reports exercised. Business writes, scheduled jobs and message sends were blocked.
- **Five lifecycle/portfolio Node tests passed**, production build passed, and `git diff --check` passed. The existing large-bundle warning remains.
- **Final alignment and all-tab rerun: 10 passed.** Phase progress bars align in every row at four widths; all 305 modal/tab combinations pass the stricter per-tab readability assertions.

Evidence: `.lifecycle-final-ui.log`, `.lifecycle-final-live.log`, `.lifecycle-final-domain.log`, `.lifecycle-release-build.log`, `test-results/browser-report/index.html` and `test-results/lifecycle-design-review.html`. The final alignment/catalog rerun is `.lifecycle-all-tabs.log`; its assertions check every tab, not only each modal's first state. The visible application is rebuilt at port 3016. The source-data discrepancies and legacy Node-suite failures in section 13 remain open; live financial posting is simulated in isolated functional tests.

The updated populated modal gallery is `test-results/lifecycle-modal-gallery.html` (305 captures, filterable by modal, viewport and theme).

## 16. Edit application error states and drawdown FTR correction - 17 November 2026

The earlier catalog missed populated application edits with a failing valuation service. Reproducing the supplied screenshot produced a 507px horizontal overflow: the FSDB error was drawn inside the narrow price cell. Valuation loading, error/Retry, saved-price, missing-LTV and shortfall notes now sit below the collateral grid and wrap within the form. The phone action toolbar wraps too. Business calculations and save validation are unchanged.

The drawdown FTR maximum width is reduced from 1560px to 1360px on every tab. The separate facility dialog retains its existing size. Mobile FTR labels and long values wrap instead of clipping. Readability assertions now inspect controls against their clipping ancestors and check FTR value bounds.

Verification:

- The nine new edit/FTR tests initially reproduced seven failures; all nine pass after correction. They exercise populated edits, loading, the screenshot's long failure, retry, retained quantities, missing LTV, tab switching, stable FTR width and transaction-read failure.
- The complete isolated browser suite passed 53 checks, with two opt-in live tests run separately. Its catalog covers 53 modal families and 345 modal/tab/viewport/theme combinations; the page matrix covers 17 pages at four widths in both themes.
- After the final FTR text-wrap correction, all 14 focused edit/FTR checks passed, including all six FTR tabs at five viewport/theme combinations. Screenshots were inspected as well as measured.
- The running application's actual application **10000216** was opened for editing at 1366px and 390px. The live audit passed 73 measured views and seven reports, with 292 SAP responses and no failed SAP responses, browser errors or layout findings. The separate 70-view live screen tour passed. Business writes, jobs and messages were blocked.
- All 15 related Node form/calculation tests passed. The full bounded Node run remains 719 passed, 61 failed and four skipped out of 784; all 61 nonpassing check identities were already recorded. Production build and `git diff --check` passed; the existing bundle warning remains.

The missing `FSDB_RATES_CODE` configuration still prevents live valuation. The UI fix preserves and displays that failure without breaking the grid; it does not supply a key or bypass valuation checks. SAP source-data discrepancies and the legacy Node-suite failures remain open.

Detailed results and screenshot paths: `ui-fixes-2026-11-17.json`. Final browser report: `test-results/browser-report/index.html`. Logs: `.ui-regression-final-2026-11-17.log`, `.ui-ftr-final-2026-11-17.log`, `.ui-live-final-2026-11-17.log`, `.edit-ui-domain.log`, `.ui-fixed-node-regression.log` and `.ui-final-build.log`.

## 17. Expanded page, modal and CRUD regression - 17 November 2026

This pass reconciles the source with the tests instead of treating a dialog catalog as a complete functional regression. `node tests/browser/modal-inventory.mjs --out=docs/testing/ui-modal-coverage-2026-11-17.json` inventories all 49 dialog-rendering sites (45 renderer owners) and maps each to a browser scenario or workflow. The catalog now has 79 scenarios, including populated create/edit/approval variants, the SAP facility and business-partner views, collateral pledging, both invoice reference views, memo/PDF viewers, portal documents, notifications, policy editing and saved-layout deletion. Terms, save confirmations, wizard results and discard confirmations are exercised in their actual journeys.

The page matrix covers all 17 workspace navigation pages at 390, 768, 1366 and 1920px in light and dark themes. Login/sign-out and invalid-field handling use the same eight configurations. Maker, checker, auditor and operations navigation is checked at 390 and 1366px. All 13 master-data reference views are checked in the eight viewport/theme configurations; checker loan and receipt queue tabs are checked at 390 and 1366px. The modal catalog captures every sub-tab at 1366, 1920, 768 and 390px in light mode and 1366px in dark mode. Assertions measure text wrapping and clipping, control reachability, viewport overflow, desktop modal table scrolling, browser exceptions and unexpected operations. Dense report tables and phone tables retain contained scrolling.

### Action coverage

| Page / surface | Exercised behavior |
| --- | --- |
| Login | Sign-out, username/password/captcha validation, password visibility, responsive layout; live local sign-in API |
| Overview | Populated totals and composition, KPI drill-down, viewport/theme matrix |
| Application lifecycle | Phase/stage filters, record previews, work-queue navigation, empty phases and auditor restrictions |
| Customer onboarding | Create wizard, contact verification, identity/bank validation, terms, failed document-upload retry, returned edit/resubmission with the original ID, display, approve/reject/pushback/reverse with failure/retry |
| Portal applications | Populated display, document PDF, approve/reject, returns to customer and maker, validation and refusal/retry |
| Collateral master maintenance | Display, create, edit, delete; required fields, cancellation, refused operations and retry; only the newly created test record is removed |
| Applications & sanctions | Create, collateral cap, fees, save confirmation, independent checker approval/refusal/retry; populated edit, valuation loading/failure/retry, missing LTV, update refusal/retry with original ID |
| Collateral pledging | Populated pledged-collateral preview and page/tab display; live initiation is blocked |
| Loans & drawdowns | Facility and SAP transaction display, all FTR/facility tabs, populated repayment schedule, memo PDF, create, returned edit, approve/reject/pushback, required remarks, duplicate-click protection and refusal/retry |
| Collections | Create and returned-receipt edit/resubmission, display, approve/reject/pushback, duplicate UTR and dependent-choice validation, failed lookup/retry, unsaved-row deletion |
| Allocations | Preview, cancellation, failed confirmation/retry, resulting balances/history and duplicate-click protection |
| Invoicing | Populated invoice details and both reference dialogs, PDF, finance test-run/confirmation, cancel without posting, refused posting and successful retry/result |
| Prepayment / Prepayment Approval | Create/review/back-to-edit, returned edit, original request ID, approve/reject/pushback, required remarks, refusal/retry, decided display and missing-disbursement state |
| Master data | Approved-security create and price edit, refusal/retry and saved state; checker display; reference-data navigation |
| Limit monitoring | Page, live report and action-selector modal; live jobs and notifications are blocked |
| SAP accounting | Journal display, table behavior and responsive page rendering |
| Reports & audit | All seven live reports and available record popups; DPD penal breakdown; page/tab rendering |
| Settings & integrations | Policy edit, failed save/retry, updated values and restricted non-admin editing |
| Shared document controls | Upload, view, download, replace, remove, cancellation and failed-removal retry |
| Shared table controls | Search, sorting, empty results, CSV, saved-layout create/edit/apply/reload/delete and delete cancellation |

Hard-delete actions are not exposed for customer requests, applications, loans, receipts, prepayments, accounting entries or approved securities. Their delete coverage is **not applicable**, rather than a passing simulated feature. Unsaved collateral/fee/receipt rows, supporting documents, collateral master records and saved layouts are tested where the UI provides deletion.

### Findings corrected in this pass

- Verified email/phone **Change** actions were clipped on narrow returned-customer forms. Their action group now stays together and wraps below the input when needed.
- Approved prepayment customer identities were squeezed into a narrow summary track. Customer identities and long summary values now span the available row.
- SAP facility partner names wrapped over five or six lines in narrow tracks. The shared detail renderer now reserves a full row for the Partner field.
- The Drawdown Approval company identity wrapped over three lines. It now spans its card's row.
- Populated repayment schedules exposed two compressed interest-summary fields. Due dates and the interest-amount note now have wider tracks, with a two-column arrangement on phones.

The earlier edit-application FSDB error and narrower drawdown FTR fixes are included in this regression. The overview test fixture now contains the collateral product categories needed to render the composition chart. The approval fixture uses normalized terms, fees and a populated principal schedule; it is kept separate from the first-drawdown fixture so it cannot change the behavior under test.

### Final verification

| Check | Result |
| --- | --- |
| Full browser run, including live audits | **131 passed**, zero failed, skipped or flaky |
| Additional reference / checker subpage run | **10 passed**, 118 captured states (104 reference views and 14 checker queue views) |
| Populated modal catalog | 79 scenarios, 105 modal/tab states, **525** viewport/theme combinations; no readability findings or browser exceptions |
| Live SAP audit | 73 measured views, seven reports, 292 SAP responses; no SAP HTTP errors, browser exceptions or layout findings |
| Live screen tour | 70 page/tab/available-record captures; no browser exceptions or layout findings |
| Related Node form / calculation / repayment checks | **52 passed**, zero failed |
| Production build and whitespace check | Passed; existing large-chunk warning remains |
| Screenshot gallery | 959 captures from the passing runs |

The ten additional subpage checks were added during source reconciliation and run separately after the full 131-check run; no product code changed between these passing runs. Together, **141 browser checks passed**. The original screenshot's application **10000216** was again opened for editing in the running app at desktop and phone widths. Representative screenshots were visually inspected in addition to the automated measurements.

All create/edit/delete and posting checks use isolated records and intercepted APIs; production domain commands are used where applicable, with SAP responses simulated. Live tests permit reads, local sign-in and the read-only valuation calculation. They block business writes, background jobs and messages. The application remains running at `http://127.0.0.1:3016`.

Live valuation still lacks `FSDB_RATES_CODE`; the real price-unavailable state remains visible and validation is not bypassed. The earlier source-data review flags and broader Node-suite failures remain open. The last full Node result was 719 passed, 61 failed and four skipped out of 784; that suite was not rerun in this final UI pass. The 52 focused Node checks above are separate evidence.

Final results, remaining limitations and evidence paths are recorded in `ui-complete-regression-2026-11-17.json`. The source-to-modal mapping is `ui-modal-coverage-2026-11-17.json`. The searchable screenshot gallery is `test-results/ui-complete-gallery.html`, and the detailed 131-check test report is `test-results/browser-report/index.html`. Logs: `.ui-complete-verified.log`, `.ui-subpages-verified-final.log`, `.ui-complete-domain.log`, `.ui-repayment-domain.log` and `.ui-complete-build-verified.log`.
