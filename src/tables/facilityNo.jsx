import React from "react";

/*
 * The facility number, wherever a screen names a facility: SAP's facility (the
 * FinancialTransaction the checker's Approve got from ZFS_SD_TRMFAC, stored as the
 * application's Sanction No). Never another number in its place: an application SAP has
 * not given a facility yet says so, with LAS's application reference under it. Rows carry
 * `facilityNo` (that number, or "") and `applicationId`. The number stands alone, with no
 * description under it (human, 2026-10-13).
 */
export const NO_FACILITY = "No facility no.";
export const facilityNoCol = (label = "Facility No") => ({
  key: "facilityNo",
  label,
  render: (r) => (
    <>
      <b>{r.facilityNo || NO_FACILITY}</b>
      {!r.facilityNo && r.applicationId && <small>Application {r.applicationId}</small>}
    </>
  ),
  export: (r) => r.facilityNo || "",
});
