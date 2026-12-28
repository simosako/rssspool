import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

const count = Number(process.argv[2]);
const origin = process.argv[3] ?? "http://127.0.0.1:8787";
const target = new URL(origin);
const remote = process.argv[4] === "--remote";
let authorization;
if (remote) {
  if (target.protocol !== "https:" || !target.hostname.endsWith(".workers.dev") || !process.env.BENCHMARK_TOKEN_FILE) {
    throw new Error("Remote mode requires HTTPS workers.dev and BENCHMARK_TOKEN_FILE");
  }
  authorization = `Bearer ${(await readFile(process.env.BENCHMARK_TOKEN_FILE, "utf8")).trim()}`;
} else if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(target.hostname) || target.protocol !== "http:") {
  throw new Error("Local mode only permits a local HTTP server");
}
if (![100, 1000, 5000].includes(count)) throw new Error("Expected 100, 1000, or 5000 episodes");
const run = `pub-${randomUUID()}`;
const request = async (path, params = {}, method = "GET") => {
  const url = new URL(path, target);
  url.searchParams.set("run", run);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const headers = authorization ? { authorization } : {};
  const response = await fetch(url, { method, headers });
  if (!response.ok) throw new Error(`${method} ${url.pathname}${url.search}: HTTP ${response.status}: ${await response.text()}`);
  return response;
};
const initialization = await (await request("/initialize", { count }, "POST")).json();
const batches = [];
let nextOffset = 0;
await Promise.all(Array.from({ length: remote ? 4 : 1 }, async () => {
  while (nextOffset < count) {
    const offset = nextOffset;
    nextOffset += 20;
    const batch = await (await request("/batch", { offset }, "POST")).json();
    assert.equal(batch.episodes, Math.min(20, count - offset));
    batches.push(batch);
  }
}));

const expected = new Set(["index.html", "episodes/index.html", "images/shared.svg"]);
for (let i = 0; i < count; i++) {
  const id = `episode-${String(i).padStart(5, "0")}`;
  expected.add(`episodes/${id}/index.html`);
  if (i % 2 === 1) expected.add(`images/${id}.svg`);
}
const actual = [];
let cursor;
let listOperations = 0;
do {
  const page = await (await request("/objects", cursor ? { cursor } : {})).json();
  actual.push(...page.keys.map((key) => key.slice(run.length + 1)));
  listOperations++;
  cursor = page.truncated ? page.cursor : null;
} while (cursor);
assert.equal(new Set(actual).size, actual.length, "duplicate keys");
assert.deepEqual([...actual].sort(), [...expected].sort(), "missing or unexpected objects, including copied audio");

const top = await (await request(`/site/${run}/`)).text();
assert.ok(top.includes(`href="/site/${run}/episodes/"`));
const listing = await (await request(`/site/${run}/episodes/`)).text();
const listingLinks = [...listing.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
assert.equal(listingLinks.length, count, "unexpected number of listing links");
const listingSet = new Set(listingLinks);
assert.equal(listingSet.size, count, "duplicate listing links");
for (let i = 0; i < count; i++) {
  const id = `episode-${String(i).padStart(5, "0")}`;
  assert.ok(listingSet.has(`/site/${run}/episodes/${id}/`), `missing listing link ${id}`);
}
const paths = [...expected].filter((path) => path.startsWith("images/") || /^episodes\/episode-/.test(path));
let next = 0;
await Promise.all(Array.from({ length: remote ? 12 : 16 }, async () => {
  while (next < paths.length) {
    const path = paths[next++];
    const publicPath = path.replace(/\/index\.html$/, "/");
    const body = await (await request(`/site/${run}/${publicPath}`)).text();
    if (path.startsWith("images/")) {
      assert.ok(body.startsWith("<svg "), `invalid image ${path}`);
    } else {
      const id = path.split("/")[1];
      assert.ok(body.includes(`src="https://example.invalid/audio/${id}.mp3"`), `invalid audio URL ${id}`);
      const index = Number(id.slice("episode-".length));
      const image = index % 2 === 0 ? "shared" : id;
      assert.ok(body.includes(`src="/site/${run}/images/${image}.svg"`), `invalid image URL ${id}`);
    }
  }
}));

const sum = (key) => batches.reduce((total, batch) => total + batch[key], 0);
console.log(JSON.stringify({
  environment: remote ? "Cloudflare Workers" : "local workerd",
  count,
  batchSize: 20,
  batchConcurrency: remote ? 4 : 1,
  initialization,
  totals: {
    renderMs: sum("renderMs"),
    writeMs: sum("writeMs"),
    sqliteRowsRead: initialization.rowsRead + sum("rowsRead"),
    sqliteRowsWritten: initialization.rowsWritten + sum("rowsWritten"),
    r2Puts: sum("puts"),
    verificationGets: paths.length + 2,
    verificationLists: listOperations,
  },
  verification: { expectedObjects: expected.size, actualObjects: actual.length, missing: 0, unexpected: 0, audioCopies: 0 },
}, null, 2));
