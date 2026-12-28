import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const origin = new URL(process.argv[2]);
if (origin.protocol !== "https:" || !origin.hostname.endsWith(".workers.dev") || !process.env.BENCHMARK_TOKEN_FILE) {
  throw new Error("Requires HTTPS workers.dev and BENCHMARK_TOKEN_FILE");
}
const token = (await readFile(process.env.BENCHMARK_TOKEN_FILE, "utf8")).trim();
const command = async (path, params = {}) => {
  const url = new URL(path, origin);
  url.searchParams.set("run", "cron-recovery");
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const response = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
};
assert.equal((await command("/start", { version: "old" })).started, true);
for (let i = 0; i < 4; i++) assert.equal((await command("/step")).remaining, 3 - i);
assert.deepEqual(await command("/publish"), { published: true, version: "old" });
assert.equal((await command("/start", { version: "new" })).started, true);
assert.deepEqual(await command("/step", { fail: "after-write" }), { interrupted: true, path: "style.css" });
assert.deepEqual(await command("/schedule"), { scheduled: true });
assert.deepEqual(await command("/stop-alarm"), { stopped: true });
const state = await command("/status");
assert.equal(state.alarmScheduled, false);
assert.deepEqual(state.rows.map((row) => row.done), [0, 0, 0, 0]);
console.log(JSON.stringify({ prepared: true, pending: 4, alarmStopped: true, writeCompletedBeforeInterruption: "style.css" }, null, 2));
