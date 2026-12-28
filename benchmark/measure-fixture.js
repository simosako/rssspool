import { feed } from "./fixtures.js";
import { measurement } from "./metrics.js";

const count = Number(process.argv[2] ?? 100);
const cpuStart = process.cpuUsage();
const start = performance.now();
const rss = feed(count);
const elapsedMs = performance.now() - start;
const cpu = process.cpuUsage(cpuStart);

console.log(JSON.stringify(measurement({
  environment: { runtime: "node", version: process.version, location: "local" },
  input: { episodeCount: count, bytes: Buffer.byteLength(rss) },
  unit: "synthetic-feed-generation",
  cpuMs: (cpu.user + cpu.system) / 1000,
  elapsedMs,
  memoryBytes: process.memoryUsage().rss,
  sqliteRowsRead: 0,
  sqliteRowsWritten: 0,
  r2Operations: { get: 0, put: 0, delete: 0 },
}), null, 2));
