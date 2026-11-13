---
name: sap-query
description: Read live SAP data for this LAS project (read only) — drawdowns, TRM deals and their flows, dues (T008), receipts, prepayments, sanctions, business partners, any service in config/sap-services.json, plus an entity's fields from $metadata. Use when a question about LAS behaviour depends on what SAP actually holds (missing cashflows, a refused posting, a field name, a status), or when the user asks to check, look up or compare something in SAP.
---

# Reading SAP from this project

One tool, read only: `tools/sap-query.mjs`. It reuses LAS's SAP client, service registry (`config/sap-services.json`) and the `.env` login, and calls SAP **directly over the VPN**, never through the SAP local relay (`sap-relay.exe` need not be running; `.env`'s `SAP_TRANSPORT=relay` is overridden for the tool only, LAS itself is unchanged).

```bash
node --env-file-if-exists=.env tools/sap-query.mjs services
node --env-file-if-exists=.env tools/sap-query.mjs metadata <service> [EntityType]
node --env-file-if-exists=.env tools/sap-query.mjs get <service> <EntitySet or key path> "<query>" [--max N]
```

Examples:

```bash
# A drawdown's SAP row, and its TRM deal's flows
node --env-file-if-exists=.env tools/sap-query.mjs get lasDrawdown LasDrawdown "\$filter=CompanyCode eq '9990' and SrNo eq '10000206'"
node --env-file-if-exists=.env tools/sap-query.mjs get trmFlowPost TreasuryFlow "\$filter=CompanyCode eq '9990' and FinancialTransaction eq '80000000'&\$select=FinTransFlowType,FinTransFlowPaymentDate,FinTransFlowPaytAmt&\$orderby=FinTransFlowPaymentDate"
# The dues LAS reads (T008) for one deal
node --env-file-if-exists=.env tools/sap-query.mjs get lasAllocation AllocationItem "\$filter=Zbukrs eq '9990' and ZdisburseRfha eq '80000000'"
# An entity's fields and key
node --env-file-if-exists=.env tools/sap-query.mjs metadata trmDealItem MainFlow
```

## Rules

- **Read only.** Never write to SAP from here: no POST/PATCH/PUT/DELETE, no actions (Settle, allocate), not with curl, a script or LAS's client either. The tool refuses actions; a change SAP needs goes through LAS's own screens or to the SAP team.
- **Narrow every read**: `$filter` on company code and the number in question, `$select` the fields needed, `$top` for samples. Rows are capped at 50 unless `--max` says otherwise.
- **Escape `$`** in bash (`\$filter`), or single-quote the query.
- **Find names first**: `services` for the service, `metadata <service>` for its entity sets, `metadata <service> <Type>` for fields and key. The services' meaning is in `config/sap-services.json` (`description`) and `docs/SAP-INTEGRATION.md`.
- **SAP data is customer data.** Quote only what answers the question; never copy it into commits, docs, artifacts or anything sent outside this session. Never print or ask for the SAP password.
- **HTTP 502** means SAP was not reached: the VPN (FortiVPN) is down. Say so; do not retry in a loop.

## Where LAS's data lives (common lookups)

| Question | Service · entity set |
|---|---|
| Drawdown row, its Product Type and TRM deal | `lasDrawdown` · `LasDrawdown` (SrNo, TransactionNo, ProductType, Status) |
| A deal's cashflows as TRM generated them | `trmFlowPost` · `TreasuryFlow` |
| A deal's manual flows (fees, 1108 prepayments) | `trmDealItem` · `MainFlow` / `AdditionalFlow`; its conditions · `Condition` |
| The deal itself (product, status) | `trmIrate` · `InterestRateInstrument` |
| Dues and allocation state LAS reads (T008) | `lasAllocation` · `AllocationItem` (Zbukrs, ZdisburseRfha, Zflow, ZpayDate) |
| Receipts (T007), allocation history (T013) | `lasReceipt`, `lasAllocationHistory` |
| Prepayment requests (T014) | `lasPrepay` |
| Sanctions, facilities | `lasSanction`, `trmFac` |
