# Collateral shortfall monitoring

(human, 2026-11-03) Every day, every active LAS loan is valued against its exposure. The customer is emailed when there is a shortfall, and the event resolves itself once cover is restored. The monitor never sells securities, never starts a repayment, and never changes a sanction, drawdown or facility.

| Part | File |
| --- | --- |
| Rules and formulas (pure) | `server/services/collateral-monitoring.mjs` |
| Customer notice (HTML and text) | `server/services/shortfall-email.mjs` |
| Run, notices, scheduler | `server/integrations/collateral-monitor.mjs` |
| Store and lock | `server/workspace/collateral-monitoring-store.mjs` |
| CLI | `server/jobs/collateral-monitor.mjs` |
| API | `server/controllers/collateral-monitoring.controller.mjs` |
| Screen | `src/pages/CollateralShortfallPage.jsx` (nav key `risk`) |
| Config | `config/collateral-monitoring.json` (`COLLATERAL_MONITOR_CONFIG` names another file) |

## What is valued

- **Loan:** an approved sanction (SAP Status 02) with at least one approved drawdown (a TRM deal). A loan is monitored while it still owes something, or while it has an open event. Collateral is held per sanction: T003 lines, and in TPI under the application's SrNo.
- **Exposure:** LAS's existing "outstanding" (`customer-finance.mjs` `exposureOf`, the same figure as the portal summary). It is every open principal due, plus the interest and fees (GST included) due on or before the monitoring date, taken from the T008 dues of the sanction's drawdowns. Outstanding principal is shown beside it. **The basis is provisional and needs business confirmation.**
- **Pledged collateral:** only the lines TPI reports as `02` Pledged. The sanction cannot be valued when TPI cannot be read, when TPI holds no record for it, when its list is truncated, or when the collateral changed after pledging (the same `pledgingOf` rule the pledging screen uses).
- **Price:** FSDB's latest valid price for the line's ISIN (`fsdb-rates.mjs`). The ISIN comes from the collateral master; FSDB looks back at most 7 days. A missing price means the sanction cannot be valued. A missing price is never treated as zero.
- **LTV:** the sanction line's own (T003 `LtvPct`), else the collateral master's. It is applied once, to the market value. It is never applied to SAP's or TPI's `MaxLoanAmount`, which already include it.
- **Figures** (each line rounded to the paisa, as LAS rounds; totals in paise):
  - value = quantity × price
  - eligible = Σ value × LTV / 100
  - shortfall = max(0, exposure − eligible)

A loan that cannot be valued gets the status **Monitoring Failed**. It is never recorded as a shortfall and never triggers an email. The one exception is a loan with no exposure, which has no shortfall whatever its collateral.

## Events and statuses

An event is one loan's episode. It opens on a shortfall or on a failed valuation, and it closes (**Resolved**) only when a later complete valuation finds no shortfall, for example after a repayment or after more collateral is pledged. There is no manual resolve. A later shortfall opens a new event.

| Status | Meaning |
| --- | --- |
| Pending | Shortfall found; the customer has not been notified yet (the notice was not sent, or the send failed) |
| Notified | The Initial notice was accepted by the mail server. That is not proof of delivery |
| Monitoring Failed | The latest valuation could not be completed |
| Resolved | Cover restored |

## Notices

- **Initial:** sent on the first complete run that finds the shortfall. Each run tries again until the mail server accepts it.
- **Reminder:** sent `reminders.intervalDays` (default 3, provisional) calendar days after the last accepted notice.
- **Escalation:** sent when the shortfall has grown since the last notice by at least `escalation.minIncreaseAmount` (₹) or `minIncreasePercent`. Both are `null` (off) until the business sets them. The increase is recorded either way, as `change` in the daily history.
- **Recipient:** the default email of the customer's SAP business partner (`bp-details.mjs`). That is the address customer creation writes and the approval notices use. There is no fallback address. If no address is valid, the event is flagged (`emailIssue`) and nothing is sent.
- **Text:** the user's text, word for word. The subject is "Action Required: Collateral Shortfall in Your Loan Account", amounts are ₹ with Indian grouping and two decimals, and dates are DD-MM-YYYY. The footer company name and contact details come from `email.companyName` and `email.contactDetails`. While either is blank, nothing is sent.
- **Gate:** customer emails go out only while `COLLATERAL_MONITOR_EMAILS=on` (off by default). While it is off, each notice is recorded as "Not sent: customer emails are disabled (COLLATERAL_MONITOR_EMAILS)". This does not count as notified, so the Initial notice is sent on the first run after the flag is switched on.
- **Delivery status:** "Accepted by mail server" with the SMTP message id, or "Failed" with the reason (tried again on the next run or on Run now), or "Not sent" with the reason. A notice is never marked "Delivered".

## Runs, schedule, lock

- **In the server:** `startCollateralMonitor()`, started from `server/index.mjs` like the drawdown settler. It first checks `startupDelaySeconds` (120) after start, then every `checkEverySeconds` (300). It runs once per IST day at or after `runTimeIst` (18:30, after market close, provisional), which includes catching up after a late start. A Failed run, or one that could not read TPI or FSDB, is retried after `retryFailedRunMinutes` (30).
- **Off switches:** the scheduler is off when `scheduler.enabled` is false, when `COLLATERAL_MONITOR=off`, under `node --test`, or when SAP is not set up.
- **Idempotency:** the date key is the IST day. The scheduled run and the CLI skip a day that already has a completed run.
- **Run now / Retry:** `POST /api/collateral-monitoring/run` (checker or admin) runs again and sends only the notices still owed.
- **Lock:** `<store>.lock`, created exclusively. It allows one run at a time across the server and the CLI (409 otherwise). A lock older than `lockStaleMinutes` (60) is taken over.
- **Isolation:** each loan is processed in its own try/catch, and the store is saved after each loan.

**CLI** (from the repository root):

```
node --env-file-if-exists=.env server/jobs/collateral-monitor.mjs [--date YYYY-MM-DD] [--force]
```

Exit codes: 0 done or already done, 1 failed, 2 another run is under way. `--date` sets the date key, the due-date cut-off and the FSDB price day; SAP's paid amounts and TPI's statuses are read as they are now.

**Windows Task Scheduler** (daily 18:30 IST; set the server's own scheduler off with `COLLATERAL_MONITOR=off` if both would run, although the lock and the date key prevent doubles anyway):

```
schtasks /Create /TN "LAS Collateral Monitor" /SC DAILY /ST 18:30 /TR "cmd /c cd /d \"C:\path\to\Loans-Against-Securities\" && node --env-file-if-exists=.env server/jobs/collateral-monitor.mjs >> data\collateral-monitor.log 2>&1"
```

**cron** (host clock in UTC; 18:30 IST is 13:00 UTC):

```
0 13 * * * cd /srv/Loans-Against-Securities && node --env-file-if-exists=.env server/jobs/collateral-monitor.mjs >> data/collateral-monitor.log 2>&1
```

## Store (interim)

The store is `data/collateral-monitoring.json` (gitignored); `COLLATERAL_MONITOR_STORE` names another file. Each save writes a temporary file and renames it over the store. A store that cannot be read is refused, never overwritten. Entries are only ever added; history is never rewritten.

```
{ version: 1,
  events: [{ id, loanKey, companyCode, srNo, customerNo, customerName, sanctionNo, drawdowns[],
             outstanding, outstandingPrincipal, currentValue, eligibleValue, shortfall,
             valuationDate, monitoringDate, status, failure, pledgingStatus, openedOn,
             initialNotifiedAt, lastNotifiedAt, notifiedShortfall, resolvedAt, resolvedOn, resolution,
             recipient { email, source }, emailIssue,
             lines: [{ security, name, isin, quantity, price, priceTimeIst, priceDate, value,
                       ltvPercent, ltvSource, eligible }],
             notifications: [{ type, recipient, attemptAt, monitoringDate, runId, status,
                               messageId, reason, error, shortfall }],
             history: [{ runId, date, at, complete, outstanding, eligibleValue, shortfall,
                         change, valuationDate, failure }] }],
  runs:   [{ runId, dateKey, trigger, by, startedAt, finishedAt, status, emailsEnabled,
             counts, results: [{ loanKey, sanctionNo, outcome, shortfall, eventId, notice, error }],
             errors }],
  audit:  [{ id, at, actor, action, entity, detail }] }   // ledger.mjs audit()
```

### Proposed SAP home (long term)

SAP is LAS's system of record, so the monitor should move to two SAP tables once they exist, with the JSON store retired:

- **ZFS_LAS_WEB_T020** (shortfall event): Zbukrs, EventId (key); SrNo, SanctionNo, CustomerNo; Outstanding, OutstandingPrincipal, CurrentValue, EligibleValue, Shortfall; ValuationDate, MonitoringDate; Status (01 Pending, 02 Notified, 03 Resolved, 04 Monitoring Failed); InitialNotifiedAt, LastNotifiedAt, NotifiedShortfall, ResolvedOn; Created/Changed fields.
- **ZFS_LAS_WEB_T021** (event lines, notices and history): Zbukrs, EventId, Kind (L line / N notice / H history), Seq (key), with the fields above per kind.
- **ZFS_LAS_WEB_T022** (runs): RunId, DateKey, Trigger, Status, Started/Finished, Counts.

## Access

| Role | Can do |
| --- | --- |
| maker, checker, admin | View the screen (`collateralMonitorView`) |
| checker, admin | Run now (`collateralMonitorRun`), and see the customer's email address in full (`collateralMonitorEmails`) |
| Others | Address shown masked (`f***@domain`) |
| operations | Refused |

## Before going live

- Set `email.companyName` and `email.contactDetails`.
- Set up SMTP (`SMTP_*`, `MAIL_FROM`).
- Set `COLLATERAL_MONITOR_EMAILS=on`.
- Get business approval for:
  - the reminder interval;
  - the escalation thresholds;
  - the exposure basis;
  - the run time.
- Pledge active loans in TPI. Approved sanctions from before pledging existed have no TPI record, so they read as Monitoring Failed until they are pledged.
