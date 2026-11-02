# Workbook traceability and implementation decisions

Source read without modification: `C:/Users/karth/Downloads/D3 BBP Working File - Loan Against Securities.xlsx`.

All nonempty cells and formulas were extracted to `workbook.json`. All seven sheets were read, including the image-only worksheets. The original embedded diagrams are preserved in `Work-flow.png` and `Process.png`. No customer records or prices from external production systems were imported.

| Worksheet / source | Implemented application area | Notes |
| --- | --- | --- |
| LAS Process A3:C9 | Customer onboarding | Basic identity, GST/PAN/TAN/LEI fields, uploaded documents, dedupe, checker verification (allocates a LAS customer code, `LASC-000001` upward) and a separate operations approval stage. Operations approval creates the SAP customer: an SAP business partner via `API_BUSINESS_PARTNER` (see [SAP-INTEGRATION.md](SAP-INTEGRATION.md)); if SAP is not configured or unreachable the approval is refused. Individual (natural-person) customers cannot yet be created — the SAP business partner grouping for that case is unconfirmed, so the app refuses rather than guesses; organisation customers are unaffected. |
| LAS Process E3:F14 | Collections and servicing | Receipts, allocation, EOD, TDS, principal prepayment, collateral additions, invoices, closure, waiver and refund requests. |
| LAS Process H3:I12 | Collateral & pledges, risk | Creation/linkage, pledge references, expiry drafts, additions, valuation, return/release and controlled sale realization. Customer document storage also permits Collateral documents. |
| LAS Process K3:M10 | Securities master | Equity and mutual funds plus insurance, FD and guarantee asset categories. No FD/guarantee lending value is invented. |
| LAS Process B12:C16 | Settings | Equity 50%, equity MF 50%, insurance 80% of surrender value. Debt MF follows Sheet4 at 90% — see conflict 1. |
| LAS Process B18:C21 | Integration readiness | CCC/Posidex, KYC, NSDL/CDSL and FS DataBridge connection requirements documented. |
| Discussion Notes A2:D21 | Applications, loan register and receipts | Separate loan per tranche for LAS02, revolving balance for LAS01; FIFO and proportional principal methods; sanction summaries and notice drafts. |
| Customizing A3:K16 | Products, securities and accounting | Loan SAP product 23A, collateral 23B/23C conceptual mapping; five class IDs 400000–400004. Initial executable journal mappings include 1230 interest, 1106 disbursement and 1110 principal receipt. |
| Links A3:A6 | External reference review | SwiffyLabs, Tata Capital, Bajaj Finserv and Upstox pages reviewed. External descriptions inform workflow organization; they do not override workbook policy. |
| Sheet4 A3:F19 | Loan and LTV masters | LAS01 regular credit, LAS02 tranche-based credit and LAS03 term loan; sample rate 12%. Conflicting debt MF rate and product/date definitions recorded below. |
| Sheet4 L1:P31 | Application capture | Customer, product, requested amount, collateral units/price, calculated value and borrowing capacity, demat details and generated application reference. |
| Sheet4 A27:G36 | Origination workflow | Application → assessment → sanction → fee collection → KYC → agreement → pledge confirmation → disbursement. |
| Sheet4 A38:E53 | Servicing and margins | Active/repaid/released/closed lifecycle; numeric DPD; margin notification drafts, repayment/pledge cures, invocation through realization. |
| Sheet4 A55:A59 | Reports | Applications, customer status, approved securities, portfolio and daily LTV CSV reports with search and filtering. |
| Work flow, embedded image | End-to-end reviews | Customer and sanction approvals, drawdown maker/checker, receipts and approved principal prepayment. |
| Process, embedded image | EOD and master data | Customer/approved-security master, sanction/drawdown, receipts/allocation, daily limits, numeric DPD, interest accrual. |

## Conflicts resolved for the local implementation

1. **Debt mutual fund LTV:** LAS Process C15 says 85%; Sheet4 D19 says 90%. Sheet4 is taken as authoritative and the shipped policy is **90%**, explicitly configurable by admin. A workspace saved while the policy was 85% keeps that value — migration does not overwrite a lending policy an administrator may have set deliberately. It is a project assumption, not a statement of applicable regulation.
2. **SAP product codes:** Customizing uses 23A for loans, 23B mutual funds and 23C equity. Sheet4 uses 20A/B/C for product/asset entries. The UI shows 23A for all three loan products and preserves the Sheet4 alternatives in the mapping table. Final live SAP mapping requires approval.
3. **Invalid source validity periods:** Sheet4 E11:F19 contains 2026 start dates and 1999 end dates, despite LTV percentage labels. These were not imported as active validity ranges. Current eligibility uses explicit security approval, current price date and collateral expiry.
4. **Customer/tranche cardinality:** Discussion Notes says both one customer = one tranche and multi-tranche working capital. The implemented model permits multiple facilities per customer, one loan per drawdown for LAS01 and LAS02 (each is its own TRM deal in SAP, on its own terms), and one disbursement for LAS03.
5. **Mutual fund samples:** The notes ask for five funds but also three debt plus three equity. No sample funds are shipped: the workspace starts with an empty securities master.
6. **Regulatory labels:** Sheet4 lists SMA 1, SMA 2 and SMA 3 without approved thresholds. The app calculates numeric DPD from outstanding invoice/principal schedule dates; it does not invent a regulatory classification.
7. **Sale settlement:** The workbook states T+2. The local sale stages use two working days excluding configured holidays; no broker is connected. A live broker adapter must provide the actual settlement date and contract notes rather than treating this example as a universal market rule.

## Explicit implementation conventions

- INR values use two-decimal rounding; quantity may be fractional for mutual funds. No foreign-exchange conversion is provided.
- Market prices are entered manually with their price date; no live feed is connected. Price age greater than the configured maximum gives zero lending value. Expired or ineligible securities also give zero lending value.
- Market value = units × price. Eligible value is the sum of each valid security's value × asset LTV. Drawing limit = min(sanction, eligible value). Shortfall = max(0, principal + billed interest + accrued interest − drawing limit).
- Interest is simple Actual/365 on principal, with no capitalization, penalty interest, GST on interest or fees inferred. Accrual is rounded to paise per invocation and its date advances, so repeated runs do not charge twice. This rounding convention needs production-policy acceptance.
- Term loan Installment means equal principal monthly, with a final rounding adjustment. Bullet means the principal matures at the end of the configured tenure. Interest invoices may be monthly or quarterly. Principal prepayment reduces earliest scheduled dues first. No annuity/EMI calculation is claimed.
- Billing runs when EOD reaches the next billing date. An EOD catch-up aggregates unbilled accrual through that EOD date. Invoices use a seven-working-day grace period as an explicit demo convention. Manual invoicing can bill accrued amounts earlier.
- Receipt allocation applies oldest billed interest first. TDS cannot exceed the interest allocated. Principal uses the selected FIFO or proportional method. Sale proceeds go directly to principal, consistent with Sheet4 E53; excess remains unapplied for reviewed refund.
- Margin cure uses three working days by default; weekends and configured holiday dates are excluded. Notifications are downloadable drafts. No emails are sent.
- Agreement and fee stages capture documentary references. They do not execute legal agreements or confirm an actual payment provider transaction.
- Dedupe is a local PAN/demat uniqueness check. KYC approval represents a reviewer action on uploaded documents, not government/database verification.
- The preconfigured demo users allow local evaluation; the workspace starts empty (configuration only, no sample records). Production-ready identity, data retention, jurisdictional rules and integration certification remain external requirements.

## References reviewed

- [SwiffyLabs LAS platform](https://www.swiffylabs.com/las): integrated origination, collateral monitoring and servicing organization.
- [Tata Capital LAS](https://www.tatacapital.com/loan-against-securities.html): published borrower-facing LAS offering.
- [ICICI Bank offline LAS process](https://www.icici.bank.in/personal-banking/loans/loan-against-securities/process-for-offline-disbursement): sanction and pledge precede credit-limit availability.
- [Bajaj Finserv LAS guidelines article](https://www.bajajfinserv.in/rbi-guidelines-loan-against-securities) and [Upstox LAS article](https://upstox.com/learning-center/share-market/rbis-financial-roadmap-guidelines-for-loans-against-securities/article-1190/): workbook-listed contextual references. No regulatory certification is inferred from these secondary sources.
