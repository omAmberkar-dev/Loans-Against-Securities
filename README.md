# LAS Central

A locally running, full-stack Loan Against Securities application built from **D3 BBP Working File - Loan Against Securities.xlsx**, with the Fourth Signal logo, Inter typography, blue palette, sidebar layout and light/dark styling of the reference DSA application.

## Run

Requires Node.js 24.13 or newer and npm.

```powershell
npm.cmd install
npm.cmd run preview
```

The frontend and the backend run apart, as when deployed: the screens are a static site on `FE_PORT` (3016) and call the LAS backend, the API only, on `PORT` (3017), both from `.env`. Open **http://127.0.0.1:3016**. `npm.cmd run preview` builds the screens and starts both; `npm.cmd run dev` does the same with live reload; `npm.cmd start` starts the backend alone. On Windows, double-click **Start LAS.cmd**.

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

A request flows **route → controller → service**. LAS keeps no database: a controller reads the workspace from SAP on every request (`server/workspace/sap-workspace.mjs`), passes it to a service, and an action's SAP half writes to SAP; the action's change to the workspace is not kept, and the next read shows what SAP holds. Services hold the business rules and never see HTTP.

```
server/
  index.mjs            entry point: starts the HTTP server
  app.mjs              request pipeline: same-origin check → route → static frontend
  config.mjs           environment (PORT, LAS_DEMO_PASSWORD)
  routes/index.mjs     every API endpoint in one table
  controllers/         HTTP in/out per resource: auth, workspace, command, sanctions, SAP lookups, health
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
    workspace.mjs      the client snapshot
    auth.mjs           demo credential check
  workspace/           the workspace read from SAP (sap-workspace.mjs), in-memory sign-in sessions,
                       the configuration-only seed (no database)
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

- React 19 + Vite frontend; locally bundled Inter font and Fourth Signal logo, with SAP Reporting's final blue palette and corner arches.
- Record tables have Reporting-style layouts: show/hide and reorder columns, rename headings, choose up to five sort fields, and save or delete named views with a default. Shared record tables also support up to three subtotal groups, amount units and collapsible details; invoice posting retains its required customer/month groups. Layout preferences are saved per table in this browser's local storage, with no business records stored. CSV exports follow the displayed columns, headings and amount unit and include filtered totals. Amount tables, including workflow grids and detail dialogs, show total rows; different currencies are summed separately, while rates and per-unit prices are excluded from sums.
- SAP loading: concurrent browser reads share one in-flight request; finished responses are not cached. Sanctions and the drawdown workbench reuse the current workspace response, and SAP drawdown/issuer enrichment reuses rows already read. Hidden browser tabs pause polling; visible screens refresh every ten seconds, while saves and manual report refreshes read afresh. SAP HTTP connections are pooled to reduce repeated connection setup over the VPN. No database or persisted SAP-data cache is introduced.
- Node HTTP API with role enforcement, HttpOnly SameSite session cookies, password hash comparison, request-size limits, same-origin mutation checks and login throttling.
- No database (human, 2026-10-14). Every screen reads SAP on each request: applications and their collateral lines (ZFS_LAS_WEB_T001 / T003), drawdowns (LasDrawdown), customers (SAP's business partners), customer receipts (ZFS_LAS_WEB_T007) and the collateral master. When SAP cannot be reached (FortiVPN down), there is nothing to show and the screen says so. Sign-in sessions are held in the server's memory, so a restart signs everyone out.
- Customer receipts are SAP's: the maker's Create Receipts POSTs rows of ZFS_LAS_WEB_T007 (SAP numbers each from ZFS_LAS03), the checker's Approve/Reject sets their status. What SAP has no service for yet (pledges, receipt allocation, invoices, margin calls, journals, loan documents, the audit trail, limit/release/waiver/refund requests) is empty, and its actions are refused. A customer request's supporting documents are SAP's: the files in SAP DMS, each linked to its request (RequestID) in ZFS_LAS_WEB_T017, of the document types SAP lists for DMS category C67 (`docs/SAP-INTEGRATION.md`, Customer documents). Rejecting or returning an application waits for a remarks field in ZFS_LAS_WEB_T001; rejecting a drawdown waits for a status field on LasDrawdown.
- `server/services/` owns lending calculations and state transitions; `server/services/schedule.mjs` owns principal schedules and `calendar.mjs` working-day arithmetic. `server/workspace/seed.mjs` creates the empty workspace SAP's rows are read into: configuration only (policy settings, the three loan products with their SAP codes, stages) and no customers, applications, securities, pledges or loans. The sample data used by the automated tests lives in `tests/helpers/sample-workspace.mjs` (with `sample-sanctions.mjs` and `sample-drawdowns.mjs`) and is test-only.
- `migrate` in `server/services/policy.mjs` fills in policy fields that a workspace saved by an earlier version will not carry, guarded by `policyVersion`. Bump `POLICY_VERSION` when adding a field older workspaces lack, or they will read it as undefined.
- `GET /api/scenario?shock=N` is a read-only what-if over the whole book. The shock is clamped to ±90 rather than rejected.
- Server environment is read from the process and, since `npm start` and `npm run dev` pass `--env-file-if-exists=.env`, from a local `.env` (git-ignored; copy `.env.example`). Variables already set in the shell win. The variables are `PORT` (required, no default: the server, the dev proxy and **Start LAS.cmd** all read it), `APP_URL` (optional: the address in e-mail links; read from `.env` only when the URL master is off, else the LINK/APP_URL row, else http://127.0.0.1:`PORT`), `LAS_DEMO_PASSWORD`, `SAP_DS4_100_NIIF_PASSWORD` (the DS4/100 service password, required: LAS always works against SAP, and SAP is only reachable over the NIIF VPN — see `config/sap-services.json` and `docs/SAP-INTEGRATION.md`).
- Application addresses (SAP services, TPI, FSDB, shared services, links) are rows of SAP's URL master (`ZFS_LAS_WEB_URLM`); see `docs/URL-CONFIG-IN-SAP.md`.


## Deployment 
Remove-Item las-backend.zip -ErrorAction SilentlyContinue
npm ci --omit=dev
tar -a -c -f las-backend.zip host.json package.json package-lock.json api server config src node_modules