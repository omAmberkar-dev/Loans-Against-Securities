# ZFS_LAS_WEB_T003: pledge the same security again on a sanction

**Requested by:** the business, 2026-11-12. The request: "the same collateral can be pledged for the
same sanction again so as to increase the value (in the Pledge collateral scenario)."
**Owner:** ABAP team. LAS reads and writes this table only through the `LasSanctionCollateral`
OData entity.

## Why LAS refuses it today

T003's key is `CompanyCode + SrNo + Security`. A sanction can therefore hold only one line per
security. When a maker adds collateral to an approved sanction (Add collateral, or the Limit
Monitoring "Pledge Extra Collateral" link), LAS POSTs a new T003 line for each security. A second
line for a security already on the sanction is rejected as a duplicate key. To catch this first,
the form says: "400117 is already pledged on this sanction. Choose another security."

Updating the existing line's quantity is not an option. That line already has:
- its own purchase security deal (`PurTransaction`);
- its own TPI pledge.

The top-up has to be pledged in TPI and approved by the checker as a separate line, and it gets its
own purchase deal.

## Change requested

1. **Add a line item number to the key.** Add `LineNo` (NUMC 3) to ZFS_LAS_WEB_T003, so the key
   becomes `CompanyCode + SrNo + Security + LineNo`.
   - Existing rows get `LineNo = '001'` (conversion report or table maintenance).
   - The first pledge of a security on a sanction is `001`; each later pledge of the same security
     is the next number.
2. **Number it on create.** In the CDS / RAP behaviour behind `LasSanctionCollateral`:
   - Expose `LineNo` as a key field.
   - In early numbering (or a determination on create), fill it with the next free number for
     `CompanyCode + SrNo + Security` when the POST leaves it empty.
   - Return it in the create response.
3. **Keep all other fields as they are.** No change to `Quantity`, `CollateralValue`, `LtvPct`,
   `MaxLoanAmount`, `PurTransaction`, the `_Collateral` association from the sanction header, or the
   header totals the checker's approval writes.
4. **Check every reader of T003 that assumes one line per security.** In particular:
   - the TRM purchase deal BAdI / enhancement;
   - the collateral valuation and limit reports;
   - the DPD / collateral monitoring programs.

   Each should treat two lines of the same security as two holdings, or sum them, whichever the
   program needs.

## What LAS will change once this is live

- The entity path becomes
  `LasSanctionCollateral(CompanyCode='…',SrNo='…',Security='…',LineNo='…')`
  (`server/integrations/sap/loan-sanction.mjs` `collateralLinePath`).
- A new line is POSTed without `LineNo`, and LAS keeps the number SAP returns.
- The "already pledged" check in Add collateral (`src/forms/workflowForms.js`) is removed.
  - Pending and approved lines are told apart by `LineNo`, not by security.
  - The checker's Approve/Reject of an addition acts on those line numbers only.
- TPI pledging for the top-up is sent as its own record under the sanction's Request Id, as for
  every addition (`collateral-addition.controller.mjs`).
- The Extra collateral tab and the application's collateral table show each line separately.

## To confirm with the business

- Whether a top-up of a security should be valued at the price on the day of the top-up (its own
  line, as proposed here) or merged with the first pledge in reports. This spec assumes its own
  line.
