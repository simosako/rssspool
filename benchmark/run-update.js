import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

const target = new URL(process.argv[2] ?? "http://127.0.0.1:8787");
const remote = process.argv[3] === "--remote";
let authorization;
if (remote) {
  if (target.protocol !== "https:" || !target.hostname.endsWith(".workers.dev") || !process.env.BENCHMARK_TOKEN_FILE) {
    throw new Error("Remote mode requires HTTPS workers.dev and BENCHMARK_TOKEN_FILE");
  }
  authorization = `Bearer ${(await readFile(process.env.BENCHMARK_TOKEN_FILE, "utf8")).trim()}`;
} else if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(target.hostname) || target.protocol !== "http:") {
  throw new Error("Local mode only permits a local HTTP server");
}
const run = `upd-${randomUUID()}`;
const fetchPath = async (path, method = "GET") => {
  const headers = authorization ? { authorization } : {};
  const response = await fetch(new URL(path, target), { method, headers });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response;
};
const site = `/site/${run}`;
const scenarios = [
  ["initial", 103, 100, 100],
  ["unchanged", 0, 100, 100],
  ["addition", 2, 101, 101],
  ["description", 1, 101, 101],
  ["shrink", 0, 100, 101],
  ["css", 1, 100, 101],
];
const results = [];
for (const [scenario, count, inputCount, retainedCount] of scenarios) {
  const result = await (await fetchPath(`/sync?run=${run}&scenario=${scenario}`, "POST")).json();
  assert.equal(result.writes.length, count, scenario);
  assert.equal(new Set(result.writes).size, count, scenario);
  assert.equal(result.inputCount, inputCount, scenario);
  assert.equal(result.retainedCount, retainedCount, scenario);
  assert.equal(result.retainedFirst, true, scenario);
  if (scenario === "addition") assert.deepEqual(result.writes, ["episodes/episode-00100/index.html", "episodes/index.html"]);
  if (scenario === "description") assert.deepEqual(result.writes, ["episodes/episode-00007/index.html"]);
  if (scenario === "css") assert.deepEqual(result.writes, ["style.css"]);
  const oldPage = await (await fetchPath(`${site}/episodes/episode-00000/`)).text();
  assert.ok(oldPage.includes("Synthetic description 0"), scenario);
  const listing = await (await fetchPath(`${site}/episodes/`)).text();
  const links = [...listing.matchAll(/href="([^"]+)"/g)].map((match) => match[1]).filter((link) => link.startsWith(`${site}/episodes/`));
  assert.equal(links.length, retainedCount, scenario);
  assert.equal(new Set(links).size, retainedCount, scenario);
  for (let i = 0; i < retainedCount; i++) {
    const id = `episode-${String(i).padStart(5, "0")}`;
    const path = `${site}/episodes/${id}/`;
    assert.ok(links.includes(path), `${scenario}: ${id}`);
    const contents = await (await fetchPath(path)).text();
    assert.ok(contents.includes(`https://example.invalid/audio/${id}.mp3`), `${scenario}: ${id}`);
  }
  const edited = await (await fetchPath(`${site}/episodes/episode-00007/`)).text();
  assert.ok(edited.includes(["description", "shrink", "css"].includes(scenario) ? "Revised description 7" : "Synthetic description 7"), scenario);
  assert.ok(edited.includes(`${site}/style.css`), scenario);
  const css = await (await fetchPath(`${site}/style.css`)).text();
  assert.equal(css, scenario === "css" ? "body{color:rebeccapurple}" : "body{color:black}", scenario);
  results.push({ scenario, inputCount, retainedCount, retainedFirst: result.retainedFirst, writeCount: count, writes: count > 3 ? ["100 episode pages", "index.html", "episodes/index.html", "style.css"] : result.writes });
}
console.log(JSON.stringify({ environment: remote ? "Cloudflare Workers" : "local workerd", baseEpisodes: 100, stableEpisodeUrls: true, results }, null, 2));
