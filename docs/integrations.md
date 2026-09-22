# Live integration boundary

Customer creation posts real customer data to SAP when `SAP_MODE=live`: operations approval of a verified customer creates a business partner in SAP S/4HANA via `API_BUSINESS_PARTNER` (see [SAP-INTEGRATION.md](SAP-INTEGRATION.md)). This is the only outbound integration in the application. Every other provider in the table below, and every other SAP interaction (journal postings), remains a local simulation shown here with its actual local status. A simulated posting or pledge confirmation never claims a live provider acknowledgement.

| Provider | Local behavior | Required for live implementation |
| --- | --- | --- |
| SAP S/4HANA | Live FI customer creation via API_BUSINESS_PARTNER under `SAP_MODE=live` (see [SAP-INTEGRATION.md](SAP-INTEGRATION.md)); journal postings remain local SIM references | Destination/system/client, released APIs, approved product/flow/condition/account mapping, service identity, idempotency and reconciliation contract — for journal postings. Customer creation still needs FI sign-off on company code `1000` and reconciliation account `106040` (observed, not approved), confirmation of the individual-customer grouping, and completion of the region mapping for states beyond the nine currently observed |
| NSDL/CDSL | Local pledge lifecycle: consent, holdings verified, pledge requested, awaiting DP approval, then lender confirmation or DP rejection | Depository/DP API agreement, credentials, callbacks, pledge/lien identifiers, partial-release and invocation responses. The local stage names follow CDSL's published LAS flow, so an adapter maps onto them rather than replacing them |
| Mutual-fund RTA | RTA collateral route and manual confirmation | Registrar-specific non-demat lien API, units/NAV details, redemption and release contracts |
| FS DataBridge | Admin-maintained sample prices | Market-data subscription, NSE/AMFI identifiers, valuation timestamps, trading calendar and freshness rules |
| Posidex / CCC | PAN/demat dedupe in local database | Customer matching request/response contract, CCC resolution policy and audit requirements |
| PAN/GST/TAN/LEI | Document capture and human review | Approved verification providers, consent handling, result schemas and expiry/reverification policy |
| DocuSign / DMS | Agreement reference and local document downloads | Signature templates/envelopes/webhooks, document repository, retention, file scanning and access control |
| Email | Downloadable notices and reminder drafts | Approved templates, service credentials, delivery callbacks, bounce/retry rules and recipient authorization |
| Bank/payment gateway | Local approved drawdown/refund journal | Beneficiary verification, payment approval, status polling/callback, reconciliation and duplicate prevention |
| NACH sponsor bank | Simulated UMRN, presentations raised by end-of-day, outcome recorded by a checker | Mandate registration and amendment API, NPCI presentation and return files, return reason codes, presentation calendar and cut-offs, mandate suspension policy |
| Stock exchanges | Pledge reporting extract with CSV export | Exchange intimation format and filing channel, reporting frequency, the NBFC asset-size test that makes it applicable, and retention of filed returns |
| Broker | Controlled simulated sale stages | Approved broker register, order API, execution notes, fees/taxes, actual settlement calendar and realization feeds |

Keep external requests outside the database transaction: persist an approved instruction plus an outbox record atomically, process it with a dedicated worker and stable idempotency key, and reconcile authenticated provider callbacks to immutable ledger events. Revalidate lending constraints at commitment time. Do not infer live success from an HTTP request being accepted.

Production identity should use organizational OIDC/SAML and individually assigned roles. Replace the single local snapshot persistence with normalized transactional records and immutable audit/ledger storage before substantial scale or multi-tenant use. Add document malware scanning, encryption/key management, access-scoped downloads, retention controls, operational monitoring, backup/restore drills and provider contract tests.
