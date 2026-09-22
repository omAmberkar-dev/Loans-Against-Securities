const round = (v) => Math.round((v + Number.EPSILON) * 100) / 100;
export function addMonths(iso, months) {
  const d = new Date(iso + "T12:00:00Z");
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const end = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
  ).getUTCDate();
  d.setUTCDate(Math.min(day, end));
  return d.toISOString().slice(0, 10);
}
export function repaymentSchedule(loan, proposal) {
  const count =
    proposal.productId === "LAS03" && proposal.repayment === "Installment"
      ? proposal.tenure
      : 1;
  const installment = round(loan.original / count);
  return Array.from({ length: count }, (_, i) => ({
    number: i + 1,
    due: addMonths(loan.disbursedAt, count === 1 ? proposal.tenure : i + 1),
    amount:
      i === count - 1
        ? round(loan.original - installment * (count - 1))
        : installment,
    paid: 0,
  }));
}
export function applyPrincipal(loan, amount) {
  let remaining = amount;
  for (const row of loan.schedule || []) {
    const paid = Math.min(remaining, round(row.amount - row.paid));
    row.paid = round(row.paid + paid);
    remaining = round(remaining - paid);
    if (remaining <= 0) break;
  }
}
export function overdueDays(loan, asOf) {
  const dates = (loan.schedule || [])
    .filter((r) => r.amount > r.paid && r.due < asOf)
    .map((r) => r.due);
  return dates.length
    ? Math.max(
        ...dates.map((d) =>
          Math.floor((Date.parse(asOf) - Date.parse(d)) / 86400000),
        ),
      )
    : 0;
}
