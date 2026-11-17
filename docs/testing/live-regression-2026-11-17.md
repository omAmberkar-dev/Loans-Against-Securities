# Live regression, 17-11-2026: onboarding → sanction → drawdown → Payment Monitor (F110)

One customer through every role against the running LAS screens (3016), backend (3017) and SAP DS4
over the relay, driven with Playwright. The repeatable script is
`tests/browser/live-regression.spec.mjs` (opt in: `LAS_LIVE_REGRESSION=1`; see its header).

Answered in the browser, not by the outside services: the email and WhatsApp codes, the
PAN / GSTIN / demat checks (and the backend's re-check of them), and FSDB prices (`.env` has no
`FSDB_RATES_CODE`: HDFC Bank at ₹1,950). Every SAP read and write was real.

## Records created in SAP DS4 (company code 9990)

| What | Number |
|---|---|
| Customer request (RAQ) | 1000000041 (1000000040: first attempt, no demat, see F-03) |
| Business partner | 700000779 (700000778 from the first attempt) |
| Application (SrNo) | 10000245, pledged in TPI (10000244: first attempt, not pledged) |
| Sanction / facility | 100130, ₹90,000 against HDFC Bank × 100 (max loan ₹97,500) |
| Drawdown request | 10000247, Term Loan ₹50,000, Bullet, 10% fixed, 17-11-2026 → 17-11-2027 |
| TRM deal (Drawdown No) | 80000014 |
| TBB1 document line | 600000256 / 2027 / 2 |
| F110 payment document | 2000000228 / 2027, paid 17-11-2026 |

## Test cases

| ID | Step | Result |
|---|---|---|
| TC-01 | Maker onboards an Organization (GSTIN → PAN, CIN, demat, address, bank, PAN document to DMS) | Pass |
| TC-02 | Checker approves the request; SAP creates the BP | Pass (BP 700000779) |
| TC-03 | Maker raises the application, initiates TPI pledging | Pass on the second customer; failed on the first (F-03) |
| TC-04 | TPI pledges (in TPI, by hand); checker approves the sanction | Pass (Sanction 100130); customer e-mail not sent (F-06) |
| TC-05 | Maker raises a Term Loan drawdown | Pass (request 10000247) |
| TC-06 | Checker approves; SAP deal, payment details, flows posted (TBB1) | Pass (deal 80000014); e-mail not sent (F-06) |
| TC-07 | Payment Monitor: line under To be posted → Initiate Payment → F110 → Posted | Pass (F110 doc 2000000228) |
| — | A second drawdown on a Term Loan facility is refused | Pass ("A Term Loan permits one drawdown…") |

## Findings

Status: **Fixed** in this change; **Open**: needs a decision, SAP or another system.

| # | Area | Finding | Status |
|---|---|---|---|
| F-01 | All dialogs | `uniform.css` ("Smaller pop-ups", 17-11) set `--form-wide` 1480px and `--preview-wide` 1560px: forms and records opened far wider than their content, with empty bands. | **Fixed**: forms and previews 1180px, generic 1080px, review 1100px, compact 860px, narrow 600px, deal 1180px, pledging/facility 1280px, memo 1100px, full/KPI 1400px. Checked with no horizontal overflow: new application, customer request, customer record, sanction preview and memo, drawdown form and approval (all tabs). |
| F-02 | Customer request, step 1 | The email field rendered 112px wide (the address was cut off) and the Verify buttons dropped below the inputs: `.modal.wide form .form-grid:not(.cols-1)` outweighed the form's own 3-column grid and made it a flex row. | **Fixed** (`vendorRequest.css`): the grid applies; the email fits, Verify sits beside it, the three columns line up. |
| F-03 | Pledging | A customer onboarded without demat details (optional in the form) cannot be pledged: TPI answers "Collateral 1: DematNumber is required." The application is already saved in SAP, so it stays at "Not initiated" with no way forward (10000244). LAS's own rule says demat is not needed (human, 2026-11-04). | **Open**: decide whether demat becomes mandatory at onboarding, or New Application checks the customer's demat before saving, or TPI accepts a blank one. |
| F-04 | Customer record | Cards side by side ended at different heights, leaving an empty band under the shorter one (`align-items: start`). | **Fixed** (`uniform.css`): the cards in a row end level. |
| F-05 | Customer record | The CIN, mandatory for an Organization, is not shown: SAP's request table (LasWebTP) has no CIN column, so what the maker enters is dropped (`customer-requests.mjs` `cin: ""`). | **Open**: an SAP field is needed. |
| F-06 | E-mail | Sanction and drawdown approval mails fail: `EAUTH Missing credentials for "PLAIN"` (`.env` `SMTP_USER` / `SMTP_PASS` empty). The approvals themselves complete and say so. | **Open**: environment. |
| F-07 | Market data | `.env` has no `FSDB_RATES_CODE`: New Application cannot value collateral ("Valuation unavailable…"), and every loan's Collateral cover reads "Collateral shortfall". | **Open**: environment (the run stubbed the price). |
| F-08 | Applications & sanctions | "All" counts and lists only decided sanctions (Approved, Rejected, Returned; `loan-sanction.mjs` `sanctionRecords`): All 20 = Approved 20 while Pending holds 2. Its subtitle says "the complete application book across all stages". Loans' approval queue's All does include Pending. | **Open**: decide whether All should include pending applications (different columns) or be renamed. |
| F-09 | Drawdown form | Facility No, Business Partner and Company Code stacked in three lines with the rest of the header empty: the list shrank to 444px and could not hold the 480px partner. | **Fixed** (`uniform.css`): one line. |
| F-10 | Tables | A compact table's search box was 190px whatever its placeholder: "Search payments to be posted…" was cut off. | **Fixed** (`Table.jsx`, `tableLayouts.css`): as wide as the placeholder, 190–320px. |
| F-11 | Applications, drawdowns | "Raised by" / "Created By" / "Maker" show SAP's technical user `FS_DEV`, not the LAS maker. | **Open**: SAP stores the service user; the LAS user would need a field. |
| F-12 | Session | When the tab's session token stopped being accepted, the screens kept polling `/api/svc/tpi-pledging` every 2 minutes with 401s instead of returning to sign-in (a reload showed the sign-in page). | **Open**: observed once; cause not established. |
| F-13 | Payment Monitor | The Flow column reads "MM1106- – Loan: Disbursement": SAP sends FlowType `MM1106-` as is. | **Open**: SAP's value; LAS shows it faithfully. |
| F-14 | Loans & drawdowns | The Drawdown button stays enabled on a Term Loan facility that already has its one drawdown; the refusal only comes after the click. | **Open**: minor. |
| F-15 | Customer request | An Organization still sees the optional Aadhaar number and Aadhaar card fields. | **Open**: minor. |

Screenshots of every step are in `test-results/regression/` (git-ignored).
