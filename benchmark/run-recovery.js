import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

const origin = new URL(process.argv[2] ?? "http://127.0.0.1:8787");
const remote = process.argv[3] === "--remote";
let authorization;
if (remote) {
  if (origin.protocol !== "https:" || !origin.hostname.endsWith(".workers.dev") || !process.env.BENCHMARK_TOKEN_FILE) {
    throw new Error("Remote mode requires HTTPS workers.dev and BENCHMARK_TOKEN_FILE");
  }
  authorization = `Bearer ${(await readFile(process.env.BENCHMARK_TOKEN_FILE, "utf8")).trim()}`;
} else if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(origin.hostname) || origin.protocol !== "http:") {
  throw new Error("Local mode only permits a local HTTP server");
}
const run = `run-${randomUUID()}`;
const request = async (path, params = {}, method = "GET") => {
  const url = new URL(path, origin);
  if (!path.startsWith("/site/")) url.searchParams.set("run", run);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const headers = authorization ? { authorization } : {};
  const response = await fetch(url, { method, headers });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response;
};
const command = async (path, params) => (await request(path, params, "POST")).json();
const check = async (version) => {
  for (const path of ["", "episodes/", "episodes/episode-00000/"]) {
    const html = await (await request(`/site/${run}/${path}`)).text();
    assert.ok(html.includes(`data-version="${version}"`), `${path}: wrong page version`);
    const cssPath = html.match(/href="([^"]+\.css)"/)?.[1];
    assert.equal(cssPath, `/site/${run}/v/${version}/style.css`);
    const css = await (await request(cssPath)).text();
    assert.ok(css.includes(`--version:${version}`), `${path}: wrong CSS version`);
  }
};
assert.equal((await command("/start", { version: "old" })).started, true);
for (let i = 0; i < 4; i++) assert.equal((await command("/step")).remaining, 3 - i);
assert.deepEqual(await command("/publish"), { published: true, version: "old" });
await check("old");
const oldPage = await (await request(`/site/${run}/`)).text();
const oldCss = oldPage.match(/href="([^"]+\.css)"/)[1];
assert.deepEqual(await command("/start", { version: "new", fail: "fetch" }), { started: false, status: 503 });
await check("old");
assert.equal((await command("/start", { version: "new" })).started, true);
assert.deepEqual(await command("/publish"), { published: false });
const interrupted = await command("/step", { fail: "after-write" });
assert.deepEqual(interrupted, { interrupted: true, path: "style.css" });
await check("old");
const replay = await command("/step");
assert.equal(replay.path, interrupted.path);
assert.equal(replay.remaining, 3);
await check("old");
for (let remaining = 2; remaining >= 0; remaining--) {
  assert.equal((await command("/step")).remaining, remaining);
  await check("old");
}
assert.deepEqual(await command("/publish"), { published: true, version: "new" });
await check("new");
assert.ok((await (await request(oldCss)).text()).includes("--version:old"));
console.log(JSON.stringify({
  environment: remote ? "Cloudflare Workers" : "local workerd",
  objectsPerVersion: 4,
  fetchFailureStatus: 503,
  interruptedAfterWrite: interrupted.path,
  retriedSamePath: replay.path,
  oldPagesAndCssConsistentBeforeCommit: true,
  newPagesAndCssConsistentAfterCommit: true,
  oldCachedPageCssStillAvailable: true,
}, null, 2));
