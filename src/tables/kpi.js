import { date, num } from "../utils/format.js";

export const kpiAmount = (key, label = "Amount") => ({
  key,
  label: `${label} (₹)`,
  render: (row) => num(row[key]),
});
export const kpiDate = (key, label = "Date") => ({
  key,
  label,
  render: (row) => date(row[key]),
  export: (row) => date(row[key]),
});
export const receiptKpiCols = [
  { key: "receiptNo", label: "Receipt No" },
  { key: "custName", label: "Customer" },
  kpiDate("date", "Receipt Date"),
  kpiAmount("amount", "Receipt Amount"),
  kpiAmount("remaining", "Remaining Amount"),
  { key: "status", label: "Status" },
];
export function valuationDrill(workspace, key, label) {
  const { data, customer, setModal } = workspace;
  return {
    cols: [
      { key: "facilityNo", label: "Facility No" },
      { key: "customer", label: "Customer" },
      kpiAmount("amount", label),
    ],
    rows: Object.entries(data.valuations)
      .filter(([, value]) => value[key] !== 0 && Number.isFinite(value[key]))
      .map(([id, value]) => {
        const proposal = data.proposals.find((p) => p.id === id);
        return {
          id,
          facilityNo: proposal?.sanctionNo || id,
          customer: customer(proposal?.customerId)?.name || "",
          amount: value[key],
        };
      }),
    onRow: (row) => setModal({ type: "proposal", id: row.id }),
  };
}
export const journalDrill = (rows, setModal) => ({
  rows,
  cols: [
    { key: "id", label: "Journal" },
    { key: "entity", label: "Source reference" },
    kpiAmount("amount"),
    kpiDate("date"),
    { key: "status", label: "Status" },
  ],
  onRow: (row) => setModal({ type: "journal", id: row.id }),
});
