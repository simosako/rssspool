export function summarizeBilling(rows, periodStart) {
  const current = rows.filter((row) => row.BillingPeriodStart === periodStart);
  if (!current.length) throw new Error("No billing records for the current period");
  const totals = {};
  for (const row of current) {
    if (typeof row.ConsumedQuantity !== "number" || !Number.isFinite(row.ConsumedQuantity)) {
      throw new Error("Invalid billing quantity");
    }
    totals[row.ServiceName] = (totals[row.ServiceName] ?? 0) + row.ConsumedQuantity;
  }
  return {
    periodStart,
    latestChargePeriodEnd: current.map((row) => row.ChargePeriodEnd).sort().at(-1),
    totals,
  };
}
