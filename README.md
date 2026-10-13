# LAS Central

A locally running, full-stack Loan Against Securities application built from **D3 BBP Working File - Loan Against Securities.xlsx**, with the Fourth Signal logo, Inter typography, blue palette, sidebar layout and light/dark styling of the reference DSA application.

## Run

Requires Node.js 24.13 or newer and npm.

```powershell
npm.cmd install
npm.cmd run build
npm.cmd start
```

Open **http://127.0.0.1:3016**. On Windows, double-click **Start LAS.cmd** after installing dependencies. Development: `npm.cmd run dev`, then http://127.0.0.1:5176.

| Demo user | Password | Access |
| --- | --- | --- |
| maker | LasDemo!2026 | Customers, applications, pledge requests, receipts, servicing requests, EOD |
| checker | LasDemo!2026 | Independent KYC verification, sanction, pledge, drawdown and servicing approval |
| operations | LasDemo!2026 | Operations acceptance of onboarded customers; creates the SAP customer |
| auditor | LasDemo!2026 | Read-only operations, reports and audit |
| admin | LasDemo!2026 | Policy/security maintenance and workflow actions; cannot approve own requests |

The login page has role buttons to populate local demonstration credentials. `LAS_DEMO_PASSWORD` can override the server password; when overridden, type that password instead of using the demo buttons. The app binds to loopback only. This is a local build, not a production identity or banking platform.

## Included workflows

- Customer details, PAN uniqueness, local PAN/demat dedupe, PDF/image document uploads and downloads, maker submission and checker verification.
- Regular revolving credit lines, tranche-based credit lines, and term loans. Applications follow workbook stages 10, 20, 30, 31, 40, 50, 60 and 70 before becoming active.
- Credit assessment against eligible collateral, sanction approval, fee and agreement references, downloadable sanction summaries.
- Securities/class master, eligibility, manual market price/NAV updates, price-date checks, collateral addition, pledge confirmation and controlled release.
- Drawing power capped by sanction and eligible collateral, pending drawdown reservations, approval-time revalidation, regular-line top-ups and independent tranche creation.
- Independently approved sanction-limit revisions, including checks against pending drawdowns and current exposure.
- Daily simple interest on outstanding principal using Actual/365. Calendar-based maturity and monthly equal-principal installment schedules or bullet repayment. Prepayments reduce scheduled principal FIFO.
- Operator-initiated invoices and monthly/quarterly billing on EOD. Invoices consolidate all tranches for a facility. Missed billing dates produce one catch-up invoice through the EOD date; no historical backdated invoice reconstruction.
- Cash receipts, TDS limited to billed interest, duplicate bank-reference detection, independent receipt allocation, interest-first then FIFO/proportional principal allocation, unallocated balances and reviewed refunds/waivers.
- Two-level lending value. Each asset class carries an *initial* LTV, which caps drawing, and a *maintenance* level a configurable number of points above it, which is where a margin call starts. The band between them absorbs ordinary price movement instead of turning it into a call on every facility drawn to its limit.
- Concentration caps on the share of a collateral pool any one security, or any one issuer, may cover. Excess market value is written down before LTV is applied, so the initial and maintenance values shrink together. Shipped disabled (100%); set a real policy number on a diversified book.
- SEBI Group 1 enforcement: above a configurable sanction threshold, listed shares outside Group 1 carry no cover. Mutual fund liens are unaffected, the rule being about shares.
- Daily collateral valuation and margin monitoring with a graded cure ladder — a breach is given fewer working days the worse it is, measured as the shortfall against the facility's maintenance value. A deepening breach pulls the deadline in; a partial recovery does not hand the time back. Customer notice drafts, repayment/additional-pledge cures and controlled sale stages. A sale quote covers the maintenance gap rather than liquidating back to the drawing power. Sale realization is allocated to principal as specified by the workbook.
- Depository pledge lifecycle following CDSL's published LAS flow: borrower consent, holdings verified, pledge requested, borrower OTP, awaiting DP approval, then lender confirmation — or DP rejection. Collateral carries no drawing power until that final approval is confirmed.
- Collateral substitution as one reviewed decision that settles both legs together and validates the position after the swap, so the facility is never exposed between them and the approver sees what is replacing what.
- Penal interest: a configurable spread added to the contract rate for each day a facility is in default, decided per day so a facility that falls overdue mid-period is only penalised for those days.
- e-NACH mandates registered by a maker and activated by a checker. End-of-day presents due invoices against active mandates; a checker records the sponsor bank's outcome, which either books and allocates a receipt or raises the configured return charge as its own invoice.
- Portfolio stress testing and book-level concentration: a uniform price shock re-prices every facility and reports which are newly breached, alongside pledged cover by security and by issuer across the whole book.
- Regulatory reporting: an exchange pledge intimation extract of confirmed equity pledges, and a concentration report against the configured caps.
- EOD accrual, billing, numeric days past due, collateral-expiry reminder drafts and run history. Same-date EOD and repeated allocations are rejected.
- Balanced local accounting journals (LAS's own entries; no SAP posting service is connected, so they are not sent to SAP), reports, CSV exports, search, sorting, pagination and server-recorded audit history.
- Facility closure only after principal, interest, collateral, pending requests and unapplied customer funds are cleared.

## Project structure

A request flows **route → controller → service / repository**. Controllers deal with HTTP: they read the workspace through a repository, pass it to a service, and save the result in a transaction. Services hold the business rules and never see HTTP or SQL. Repositories are the only code that touches SQLite.

```
server/
  index.mjs            entry point: starts the HTTP server
  app.mjs              request pipeline: same-origin check → route → static frontend
  config.mjs           environment (PORT, LAS_DATA_DIR, LAS_DEMO_PASSWORD)
  routes/index.mjs     every API endpoint in one table
  controllers/         HTTP in/out per resource: auth, workspace, command, admin, document, health
  middleware/          session cookie, same-origin check, login throttling
  http/                JSON body parsing, JSON responses, serving dist/
  services/            business rules (the old domain.mjs)
    index.mjs          the public surface every caller imports
    commands/          one handler per workflow action, by module: customers, applications,
                       collateral, loans, collections, risk, operations, settings
    valuation.mjs      drawing power, shortfall, stress tests, sale quotes
    ledger.mjs         accrual, invoicing, receipt allocation, journals, audit
    policy.mjs         policy defaults, LTV lookups, workspace migration
    permissions.mjs    which role may run which command
    workspace.mjs      the client snapshot and the administrator reset
    auth.mjs           demo credential check
  db/                  SQLite connection, workspace and session repositories, empty-workspace seed
  integrations/sap/    SAP transport (client.mjs) and customer creation (customer.mjs)

src/
  main.jsx             entry point: fonts, styles, renders App
  App.jsx              session, workspace loading, navigation state, page routing
  api/                 client.js (fetch wrapper) and endpoints.js (every server call, by name)
  context/             WorkspaceContext: what App shares with pages, modals and forms
  layout/              AppShell (sidebar, top bar, banner) and navigation.js
  pages/               one component per screen, plus the login page
  modals/              ModalHost and details/<record>.jsx for each record's detail view
  forms/               workflow form definitions, field helper, document upload form
  tables/              table rows and column definitions
  state/               values derived from the snapshot: role flags, lookups, totals
  components/          reusable UI: Button, Table, Modal, Form, Panel, Tabs, StressPanel …
  utils/               number/date formatting and CSV/text downloads
  styles/, assets/     CSS and the logo
```

**Adding a feature.** A new workflow action is a handler in the matching `server/services/commands/*.mjs` file plus a role entry in `permissions.mjs`; the frontend calls it through `act(action, payload)`. A new endpoint is a row in `server/routes/index.mjs` and a function in a controller, mirrored by a named call in `src/api/endpoints.js`. A new screen is a component in `src/pages/`, registered in `PAGES` in `App.jsx` and in `NAV` in `layout/navigation.js`.

## Data and architecture

- React 19 + Vite frontend; locally bundled Inter font and DSA source logo.
- Node HTTP API with role enforcement, HttpOnly SameSite session cookies, password hash comparison, request-size limits, same-origin mutation checks and login throttling.
- SQLite persistence in `data/las.sqlite`; journal mode WAL. Each business command runs in a transaction and rolls back completely on validation failure. A transaction serializes changes to the local workspace snapshot.
- Uploaded documents are stored inside the local SQLite state, excluded from ordinary state responses, and served through authenticated downloads. Current limit: 2 MB per document. Intended for a small local demonstration, not high-volume production storage.
- `server/services/` owns lending calculations and state transitions; `server/services/schedule.mjs` owns principal schedules and `calendar.mjs` working-day arithmetic. `server/db/seed.mjs` creates an empty workspace: configuration only (policy settings, the three loan products with their SAP codes, stages) and no customers, applications, securities, pledges or loans. The sample data used by the automated tests lives in `tests/helpers/sample-workspace.mjs` (with `sample-sanctions.mjs` and `sample-drawdowns.mjs`) and is test-only.
- `migrate` in `server/services/policy.mjs` fills in policy fields that a workspace saved by an earlier version will not carry, guarded by `policyVersion`. Bump `POLICY_VERSION` when adding a field older workspaces lack, or they will read it as undefined.
- `GET /api/scenario?shock=N` is a read-only what-if over the whole book. It runs no transaction, and the shock is clamped to ±90 rather than rejected.
- Server environment is read from the process and, since `npm start` and `npm run dev` pass `--env-file-if-exists=.env`, from a local `.env` (git-ignored; copy `.env.example`). Variables already set in the shell win. The variables are `PORT` (default 3016), `LAS_DATA_DIR` (default `data`), `LAS_DEMO_PASSWORD`, `SAP_DS4_100_NIIF_PASSWORD` (the DS4/100 service password, required: LAS always works against SAP, and SAP is only reachable over the NIIF VPN — see `config/sap-services.json` and `docs/SAP-INTEGRATION.md`).

Close the server before copying `data/las.sqlite` for a consistent simple backup, or use SQLite's online backup API. Do not copy only the main DB file during an active WAL transaction. Neither the DSA database nor the source workbook is modified.

An administrator can reset the workspace from **Settings & integrations → Danger zone** (`POST /api/admin/reset`, confirmation string `RESET`). It empties every transactional collection — customers, applications, collateral, loans, requests, receipts, invoices, margin calls, sales, mandates, presentations, journals, notifications and EOD runs — and restarts customer-code numbering. It keeps the master data: loan products and their SAP product types, the securities master, the lending policy, the coded status tables (which live in code), and the append-only audit trail, which records the reset and the counts it removed. A customer already created in SAP is unaffected: a business partner can be blocked or archived there, never deleted.

## Validation

```powershell
npm.cmd test
npm.cmd run build
```

Tests exercise lending caps, stale collateral, independent approvals, receipt allocation and rounding, TDS, release controls, accrual idempotency, margin cures, calendar dates, billing, schedules, expiry drafts, HTTP sessions, rollback and persistence across a server restart.

`tests/policy.test.mjs` covers the credit-policy rules specifically: the initial/maintenance split and the price movement it absorbs, every cure band and its boundary, the tighten-only cure deadline, concentration write-downs by security and by issuer, penal interest charged only for the days in default, atomic substitution and its rollback, depository rejection, the Group 1 threshold, mandate presentation and return, stress testing, book concentration, and loading a workspace saved before any of these fields existed.

An in-memory React DOM test also renders every main screen, saves a new application through the API boundary, and opens its details. An end-to-end domain test covers a new term-loan application through repayment, release and closure. These are automated functional checks, not a visual browser review.

The production build is verified. The credit-policy features above were exercised against a running server over the HTTP API — pledge lifecycle gating, mandate registration and activation, concentration write-down, and the settings validation that rejects an issuer cap tighter than the security cap or cure bands that are out of order. The browser connector was unavailable when those screens were added, so the new risk, mandate and pledge-lifecycle views have automated render coverage but no visual acceptance review.

## Workbook decisions and live integrations

See [requirements.md](docs/requirements.md) for worksheet traceability, conflicts and assumptions. See [integrations.md](docs/integrations.md) for live connection requirements. LAS always works against SAP: customers, applications, sanctions (facilities), security deals and drawdowns are created in S/4HANA (see [SAP-INTEGRATION.md](docs/SAP-INTEGRATION.md)); there is no simulation mode and no sample data. Depositories, market feeds, payments and SAP journal postings are not connected: no money, orders or messages leave the app.

Before production use, supply approved business policies and provider API contracts, implement/validate the adapters, replace shared demo users with enterprise identity, harden secrets and document storage, and perform integration and business acceptance testing. Legal agreement execution, real KYC verification, payment settlement and regulatory classifications are not claimed by this local build.
