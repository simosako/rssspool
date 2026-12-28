import test from "node:test";
import assert from "node:assert/strict";
import { measurement } from "./metrics.js";

test("unknown measurements remain distinct from observed zero", () => {
  const result = measurement({
    environment: { location: "local" },
    input: { episodeCount: 0 },
    unit: "test",
    cpuMs: 0,
    sqliteRowsRead: 0,
    r2Operations: { get: 0, put: 0, delete: 0 },
  });
  assert.equal(result.cpuMs, 0);
  assert.equal(result.elapsedMs, null);
  assert.equal(result.memoryBytes, null);
  assert.equal(result.sqliteRowsRead, 0);
  assert.equal(result.sqliteRowsWritten, null);
  assert.equal(result.r2Operations.put, 0);
  assert.equal(JSON.parse(JSON.stringify(result)).sqliteRowsWritten, null);
});
