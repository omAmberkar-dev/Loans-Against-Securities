/*
 * Test-only: drawdown records in the shape GET /api/sap/drawdowns answers, made from the
 * workspace's own drawdown requests (no SAP number unless the request carries one). The app
 * reads SAP's LasDrawdown rows (drawdown.mjs readDrawdowns); this stands in for SAP in the
 * UI tests.
 */
export function lasDrawdownRecords(s, { utilisation, available }) {
  return s.requests
    .filter((r) => r.type === "Drawdown")
    .map((r) => {
      const p = s.proposals.find((x) => x.id === r.proposalId),
        t = r.terms || {};
      return {
        id: r.id,
        source: "las",
        companyCode: p?.companyCode || "",
        srNo: r.sapSrNo || "",
        transactionNo: "",
        productType: t.productType || "",
        businessPartner: p?.partner || "",
        bpName: p?.partnerDesc || "",
        // The facility number only; none in SAP yet is "" (the LAS application is proposalId).
        sanctionNo: p?.sanctionNo || "",
        sanctionName: p?.sanctionName || "",
        startDate: t.startDate || "",
        endDate: t.endDate || "",
        amount: r.amount,
        currency: p?.currency || "INR",
        interestCategory: t.interestCategory || "",
        rate: t.rate ?? null,
        interestCalc: t.interestCalc || "",
        frequency: t.frequency || "",
        monthEnd: t.monthEnd || "",
        // As readDrawdowns gives them: the repayment type and frequency, a User Defined schedule.
        repaymentType: t.repaymentType || "",
        repaymentFreq: t.repaymentFreq || "",
        schedule: r.schedule || [],
        createdOn: r.createdAt || "",
        createdAt: "",
        requestId: r.id,
        proposalId: r.proposalId,
        maker: r.createdBy || "",
        status: r.status,
        checker: r.approvedBy || "",
        reason: r.reason || "",
        fees: r.fees || [],
        facility: {
          limit: p?.sanction ?? null,
          startDate: p?.startDate || "",
          endDate: p?.endDate || "",
          utilised: p ? utilisation(p) : null,
          available: p ? available(p, r) : null,
        },
      };
    });
}
