import assert from "node:assert/strict";
import test from "node:test";
import { summarizeBilling } from "./usage-summary.js";

test("billing totals use only the selected period", () => {
  const rows = [
    { BillingPeriodStart: "a", ChargePeriodEnd: "2", ServiceName: "A", ConsumedQuantity: 2 },
    { BillingPeriodStart: "a", ChargePeriodEnd: "3", ServiceName: "A", ConsumedQuantity: 3 },
    { BillingPeriodStart: "b", ChargePeriodEnd: "4", ServiceName: "A", ConsumedQuantity: 100 },
  ];
  assert.deepEqual(summarizeBilling(rows, "a"), {
    periodStart: "a",
    latestChargePeriodEnd: "3",
    totals: { A: 5 },
  });
});

test("missing or malformed billing records fail closed", () => {
  assert.throws(() => summarizeBilling([], "a"));
  assert.throws(() => summarizeBilling([{ BillingPeriodStart: "a", ConsumedQuantity: null }], "a"));
});
