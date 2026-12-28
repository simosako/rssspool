import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

const count = Number(process.argv[2]);
const origin = new URL(process.argv[3]);
if (![100, 1000, 5000].includes(count) || origin.protocol !== "https:" || !origin.hostname.endsWith(".workers.dev") || !process.env.BENCHMARK_TOKEN_FILE) {
  throw new Error("Requires a supported count, HTTPS workers.dev, and BENCHMARK_TOKEN_FILE");
}
const token = (await readFile(process.env.BENCHMARK_TOKEN_FILE, "utf8")).trim();
const url = new URL("/all", origin);
const run = `pub-${randomUUID()}`;
url.searchParams.set("run", run);
url.searchParams.set("count", String(count));
const start = performance.now();
const response = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}` } });
const body = await response.text();
const result = {
  environment: "Cloudflare Workers",
  count,
  run,
  unit: "one Durable Object invocation",
  batchSize: 20,
  internalConcurrency: 4,
  clientElapsedMs: performance.now() - start,
  httpStatus: response.status,
  outcome: response.ok ? "success" : "failure",
  response: response.ok ? JSON.parse(body) : { cloudflareError1101: body.includes(">1101<") },
};
console.log(JSON.stringify(result, null, 2));
if (!response.ok) process.exitCode = 1;
