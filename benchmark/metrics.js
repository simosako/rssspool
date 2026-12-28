export function measurement({ environment, input, unit, cpuMs = null, elapsedMs = null, memoryBytes = null, sqliteRowsRead = null, sqliteRowsWritten = null, r2Operations = null }) {
  return {
    environment,
    input,
    unit,
    cpuMs,
    elapsedMs,
    memoryBytes,
    sqliteRowsRead,
    sqliteRowsWritten,
    r2Operations,
  };
}
