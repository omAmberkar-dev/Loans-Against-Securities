# TPI change: prefill the Record Sale dialog (FSDB price, charges, contract note, dates, refs)

> Prompt for the **FS-TPI-App** repository (branch adil-dev). Builds on the Collateral Sale
> (`docs/TPI-PROMPT-SALE-OF-SECURITIES.md`) and on "TPI is the broker"
> (`docs/TPI-PROMPT-SALE-TPI-AS-BROKER.md`). Written by LAS on 2026-11-17.

## Goal

**Record Sale** (`SaleDialog` on FS NSDL) should open with every field filled in, so the operator only
checks it and, at most, corrects the rate and types the bank's UTR. Every prefilled value stays editable.
The server still validates everything, exactly as now, and never trusts a prefill.

## 1. What is prefilled, and from where

| Field | Prefill | Source |
|---|---|---|
| Units sold | units to sell | already done |
| **Rate (₹)** | the security's latest **FSDB** price | new server route, section 2 |
| **Charges (₹)** | worked out from units × rate | `config/sale-charges.json`, section 3 |
| **Contract note** | `TPI/CN/<YYYYMMDD>/<sale_req_no>-<attempt>`, e.g. `TPI/CN/20261117/10000002-1` | the order |
| **Settlement date** | next business day after today (T+1, skipping Saturday and Sunday) | the date |
| **Payment date** | the settlement date | the date |
| **UTR type** | `R` RTGS when the net total is ₹2,00,000 or more, else `N` NEFT | the net total |
| **UTR No.** | blank: the bank gives it. In demo mode only, a **Demo UTR** button fills a valid one (section 4) | the bank |
| **TPI order ref** | `TPI-ORD-<order id>-<attempt>` | the order |

**Rules for the prefills:**
- **Rate and charges:**
  - Gross and net work themselves out from them, as now.
  - Changing units or rate recomputes charges, unless the operator has edited charges by hand. Then a small **Recalculate** link appears next to it.
- **Dates:**
  - When the operator changes the settlement date, the payment date follows it, unless it was edited by hand.
- **Prefill marking:**
  - Each prefilled field shows a small grey note under it, e.g. "FSDB price at 14:35 IST" or "Worked out: brokerage + STT + exchange + SEBI + GST". Once edited, the note becomes "Edited".

## 2. FSDB price: `GET /api/pledging/collateral-sales/:id/prices`

TPI reads FSDB itself, server side, with its own key. LAS's key is not shared.

**Configuration** (`.env`, and `.env.example` with an empty value):
```
FSDB_URL=https://portfolio-tracker-ahfkhkhgeff2dbbr.centralindia-01.azurewebsites.net/api/rates
FSDB_RATES_CODE=            # the FSDB key: ask the FSDB owner; never commit it, never send it to the browser
```

**The FSDB request** (what LAS uses, `server/integrations/fsdb-rates.mjs` in LAS):
```
GET <FSDB_URL>?symbol=all&interval=intraday&from=<D>&to=<D>&code=<FSDB_RATES_CODE>
  D = today in IST, YYYY-MM-DD
→ { timezone: "Asia/Kolkata",
    data: [{ symbol, isin, name, exchange,
             rates: [{ time (UTC ISO), timeIst, price, prevClose, change, changePct }] }] }   (ticks every 5 minutes, in time order)
```

**The price of a line:**
- Match the line's ISIN against `data[].isin`, trimmed and in capitals on both sides.
- The price is the **last tick** whose price is a finite number above 0.
- If day D has no valid tick (before market open, a weekend or a holiday), try the day before, up to 7 days back. The day that has one is the price's date.
- **Never make up a price:** not tracked by FSDB, or nothing in 7 days, means no price for that line.

**Cache:** one `symbol=all` answer per IST day, in memory:
- today's for 60 seconds
- an earlier day's for 30 minutes
- a call in flight is shared; a failure is not cached

**Timeout:** 15 seconds.

**The route** returns, for the order's lines:
```json
{ "prices": [{ "LineNo": "00000001", "ISIN": "INE002A01018", "Price": 1450.35, "Date": "2026-11-17", "TimeIst": "14:35", "Symbol": "RELIANCE" }],
  "unavailable": [{ "LineNo": "…", "ISIN": "…", "Error": "FSDB does not track this ISIN" }] }
```

**Errors:**
- **503** when FSDB isn't set up (no key or no URL).
- **502 / 504** when FSDB fails or doesn't answer.

The dialog shows these as an amber note, "FSDB price unavailable: …", and leaves Rate empty to type. **Recording a sale never depends on FSDB.**

**In the dialog:**
- When it opens, call the route and fill each line's Rate.
- A **↻ FSDB price** link next to Rate fetches the price again.
- **Rate check:** if the typed rate differs from the FSDB price by more than **10%**, show an amber warning: "12.4% away from FSDB price ₹1,450.35. Check the rate." It warns but doesn't block, since a real sale can move.

## 3. Charges: `config/sale-charges.json`

One file, read on each request (so it can change without a restart), with these defaults:

```json
{
  "brokeragePct": 0.03,
  "brokerageMax": 20,
  "sttPct": 0.1,
  "exchangePct": 0.00297,
  "sebiPerCrore": 10,
  "gstPct": 18,
  "dpChargesPerScrip": 15.93
}
```

**Per line, with turnover = units × rate:**

| Charge | Formula |
|---|---|
| brokerage | `min(turnover × brokeragePct / 100, brokerageMax)` |
| STT | `turnover × sttPct / 100` (delivery sell) |
| exchange | `turnover × exchangePct / 100` |
| SEBI | `turnover × sebiPerCrore / 1,00,00,000` |
| GST | `(brokerage + exchange + SEBI) × gstPct / 100` |
| DP | `dpChargesPerScrip` once per line (per scrip sold) |
| **charges** | the sum of all of the above, rounded to 2 decimals |

- Serve it with `GET /api/pledging/sale-charges`, which returns the config. Work the charges out in the browser with exact paise arithmetic. The server only validates, as now: charges ≥ 0 and 2 decimals.
- These are illustrative rates for a demo. The business sets the real ones in the file.

## 4. Demo UTR (only when `SALE_DEMO_MODE=true` in `.env`; off by default)

A **Demo UTR** button next to UTR No. fills a UTR that passes the rules for the selected type:

| Type | Demo UTR | Example |
|---|---|---|
| NEFT | `TPIN` + `YYMMDD` + 6 random digits | `TPIN261117482913` |
| RTGS | `TPIR` + `R` + `YYYYMMDD` + 9 random digits | 22 characters |
| IMPS | 12 random digits | |
| others | `TPI` + 9 random digits | |

The server still refuses a UTR already used on another order (409). On a clash, the button simply makes another.

**Never show this button in production.** A real UTR comes from the bank.

## 5. Tests (add to `tests/collateral-sale.test.mjs`)

1. **Prices route:**
   - With FSDB stubbed, an order's ISIN gets the last valid tick.
   - An untracked ISIN comes back under `unavailable`.
   - No key gives 503.
   - The key never appears in any response.
2. **Walk back:** a day with no ticks takes the previous day's last tick, with that day's Date.
3. **Charges:** for 1 unit at ₹1,450, the formula gives the expected total.
4. **Prefills don't weaken validation:** a confirm with a bad UTR, units over the sale quantity or a missing contract note is still refused (400).
5. **Demo UTR:** the button is hidden unless `SALE_DEMO_MODE=true`, and every value it makes passes the UTR rules.

## 6. Nothing changes in LAS or SAP

LAS reads the same columns:
- **Lines:** sold quantity, rate, charges, gross and net.
- **Order:** contract note, settlement date, UTR type, UTR No. and payment date.

LAS still creates the proceeds' receipt from them.
