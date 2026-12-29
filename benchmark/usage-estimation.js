export const FREE_LIMITS = {
  workersRequestsPerDay: 100_000,
  doRequestsPerDay: 100_000,
  doGbSecondsPerDay: 13_000,
  sqliteRowsReadPerDay: 5_000_000,
  sqliteRowsWrittenPerDay: 100_000,
  sqliteStorageBytes: 5_000_000_000,
  r2ClassAPerMonth: 1_000_000,
  r2ClassBPerMonth: 10_000_000,
  r2StorageGbMonth: 10,
};

export function estimateUsage({
  episodes,
  cronPerDay = 96,
  daysPerMonth = 30,
  minorUpdatesPerMonth,
  changedPerMinorUpdate = 2,
  fullUpdatesPerMonth = 0,
  dailyViews,
  peakDayViews,
  peakMinorUpdates = 1,
  peakFullUpdates = 0,
  peakGcDeletedRows = 0,
  bytesPerEpisode = 4096,
  doSecondsPerCronIdle = 0.2,
  doSecondsPerMinor = 1.9,
  doSecondsPerFull = 1010,
}) {
  const batchesPerFull = Math.ceil(episodes / 20);
  const peakFileViews = 2 * peakDayViews;
  const monthlyFileViews = 2 * ((daysPerMonth - 1) * dailyViews + peakDayViews);

  const peakWorkerRequests = peakFileViews + cronPerDay;
  const peakDoRequests = cronPerDay + peakFullUpdates * batchesPerFull;
  const peakDoSeconds =
    cronPerDay * doSecondsPerCronIdle +
    peakMinorUpdates * doSecondsPerMinor +
    peakFullUpdates * doSecondsPerFull;
  const peakDoGbSeconds = Number((peakDoSeconds * 0.125).toFixed(2));

  const peakSqliteRowsRead =
    cronPerDay * (episodes + 10) +
    peakMinorUpdates * (2 * episodes + 12) +
    peakFullUpdates * (2 * episodes + 25 * batchesPerFull);

  const peakSqliteRowsWritten =
    peakMinorUpdates * (3 * changedPerMinorUpdate + 15) +
    peakFullUpdates * (3 * episodes + 2 * batchesPerFull + 15) +
    peakGcDeletedRows;

  const sqliteStorageMb = Number(((episodes * (bytesPerEpisode + 452) + 50_000) / 1_000_000).toFixed(2));

  const monthlyR2ClassA =
    fullUpdatesPerMonth * (episodes + 4) +
    minorUpdatesPerMonth * (changedPerMinorUpdate + 3);

  const monthlyR2ClassB = 3 * monthlyFileViews + daysPerMonth * cronPerDay;

  const singleVersionBytes =
    episodes * bytesPerEpisode +
    (episodes * 51 + 200) +
    (episodes * 80 + 2000) +
    2500;
  const r2StorageGbMonth = Number(((2 * singleVersionBytes) / 1_000_000_000).toFixed(4));

  return {
    peakWorkerRequests,
    peakDoRequests,
    peakDoGbSeconds,
    peakSqliteRowsRead,
    peakSqliteRowsWritten,
    sqliteStorageMb,
    monthlyR2ClassA,
    monthlyR2ClassB,
    r2StorageGbMonth,
    withinFreeTier:
      peakWorkerRequests <= FREE_LIMITS.workersRequestsPerDay &&
      peakDoRequests <= FREE_LIMITS.doRequestsPerDay &&
      peakDoGbSeconds <= FREE_LIMITS.doGbSecondsPerDay &&
      peakSqliteRowsRead <= FREE_LIMITS.sqliteRowsReadPerDay &&
      peakSqliteRowsWritten <= FREE_LIMITS.sqliteRowsWrittenPerDay &&
      sqliteStorageMb * 1_000_000 <= FREE_LIMITS.sqliteStorageBytes &&
      monthlyR2ClassA <= FREE_LIMITS.r2ClassAPerMonth &&
      monthlyR2ClassB <= FREE_LIMITS.r2ClassBPerMonth &&
      r2StorageGbMonth <= FREE_LIMITS.r2StorageGbMonth,
  };
}
