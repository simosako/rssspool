import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import { feed } from "./fixtures.js";
import { parseFeed } from "../src/feed.js";
import { manifestKeys, parseCurrent, parseManifest } from "../src/publication.js";
import { appearance, pages } from "../src/site.js";
import worker from "../src/worker.js";
import base from "../src/style.css";

const count = Number(process.env.RSSSPOOL_PAGINATION_COUNT ?? 5000);
const batchSize = 20;
const interruptedAt = Math.min(count, 1200);

async function listKeys(prefix) {
  const result = [];
  let cursor;
  do {
    const page = await env.SITE.list({ prefix, cursor });
    result.push(...page.objects.map(o => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return result.sort();
}

it(`Step 13 ローカル検証: ${count} 件を 1 件ずつ表示する初回公開・中断・再開・解除・旧版整理`, async ({ task }) => {
  task.meta.measurements = [];
  const stub = env.PUBLISHER.getByName(crypto.randomUUID());
  const bindings = { ...env, PUBLISHER: { getByName: () => stub } };
  const get = path => worker.fetch(new Request("https://example.org/" + path.replace(/^\//, "")), bindings);
  const sql = (statement, ...params) => runInDurableObject(stub, (_, { storage }) => storage.sql.exec(statement, ...params).toArray());
  let status = 200;
  vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    status === 304 ? new Response(null, { status: 304 }) : new Response(feed(count), { headers: { ETag: '"v1"' } })
  );
  vi.spyOn(console, "log").mockImplementation(() => {});
  const bucket = Object.getPrototypeOf(env.SITE);
  const original = bucket.put;
  const put = vi.spyOn(bucket, "put");
  const deletes = vi.spyOn(bucket, "delete");
  const show = await parseFeed(feed(count));
  const paged = appearance({ episodesPerPage: 1 }, base, "");
  const full = appearance({}, base, "");
  const expected = new Map([["style.css", paged.css]]);
  for (const page of pages(show, paged)) expected.set(page.path, page.content);
  expect(expected.size).toBe(count * 2 + 1);
  const samplePaths = [
    "index.html", "page-2.html", `page-${Math.ceil(count / 2)}.html`, `page-${count}.html`, "style.css",
    ...show.episodes.slice(0, 3).map(({ path }) => path), show.episodes.at(-1).path,
  ];
  const verifyServed = async (paths) => {
    for (const path of paths) {
      const response = await get(path);
      expect(response.status, path).toBe(200);
      expect(await response.text(), path).toBe(expected.get(path));
    }
  };
  const inspectCurrent = async () => {
    const current = parseCurrent(await (await env.SITE.get("current")).text());
    expect(current.format).toBe(2);
    const manifestRaw = await (await env.SITE.get(`${current.version}/manifest.json`)).text();
    expect(parseManifest(manifestRaw, current.version)).not.toBeNull();
    return { current, manifestBytes: new TextEncoder().encode(manifestRaw).byteLength };
  };

  await runInDurableObject(stub, publisher => { publisher.config = { episodesPerPage: 1 }; });
  const start = Date.now();
  await worker.scheduled({}, bindings);
  const firstMs = Date.now() - start;
  expect(await sql("SELECT phase, position, total FROM publication")).toEqual([{ phase: "lists", position: batchSize, total: count * 2 }]);
  const [job] = await sql("SELECT plan FROM publication");
  const planBytes = new TextEncoder().encode(job.plan).byteLength;
  const planParseMs = performance.now();
  const plan = JSON.parse(job.plan);
  const parseMs = performance.now() - planParseMs;
  expect(plan.dirtyLists).toHaveLength(count);
  expect(plan.dirtyEpisodes).toHaveLength(count);
  expect((await get("/")).status).toBe(404);

  let calls = 1;
  for (; calls < interruptedAt / batchSize; calls++) expect(await runDurableObjectAlarm(stub)).toBe(true);
  expect(await sql("SELECT phase, position FROM publication")).toEqual([{ phase: "lists", position: interruptedAt }]);
  const beforeFailure = (await sql("SELECT version FROM publication"))[0].version;
  put.mockImplementation(async function (key, value) {
    if (key.endsWith(`/page-${interruptedAt + 10}.html`)) throw new Error("injected");
    return original.call(this, key, value);
  });
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  put.mockImplementation(original);
  expect(await sql("SELECT phase, position FROM publication")).toEqual([{ phase: "lists", position: interruptedAt }]);
  expect((await sql("SELECT version FROM publication"))[0].version).toBe(beforeFailure);
  expect((await get("/")).status).toBe(404);

  put.mockClear();
  const resumeStart = Date.now();
  await worker.scheduled({}, bindings);
  expect(await sql("SELECT phase, position FROM publication")).toEqual([{ phase: "lists", position: interruptedAt + batchSize }]);
  let resumeCalls = 1;
  while (await runDurableObjectAlarm(stub)) resumeCalls++;
  const resumeMs = Date.now() - resumeStart;
  const resumePuts = put.mock.calls.length;
  expect(await sql("SELECT * FROM publication")).toEqual([]);
  const { manifestBytes } = await inspectCurrent();
  expect(resumePuts).toBe(2 * count - interruptedAt + 3);
  await verifyServed(samplePaths);
  task.meta.measurements.push({
    count, perPage: 1, phase: "initial", calls, firstMs, planBytes, planParseMs: +parseMs.toFixed(2), manifestBytes,
    interruptedAt, resumeCalls, resumeMs, resumePuts, r2Keys: (await listKeys()).length,
  });

  status = 304;
  await runInDurableObject(stub, publisher => { publisher.config = {}; });
  put.mockClear();
  deletes.mockClear();
  const releaseStart = Date.now();
  await worker.scheduled({}, bindings);
  const releaseMs = Date.now() - releaseStart;
  expect(put.mock.calls.map(([key]) => key.replace(/^[^/]+\//, ""))).toEqual(["index.html", "manifest.json", "current"]);
  expect((await get("/page-2.html")).status).toBe(404);
  expect((await get(`/page-${count}.html`)).status).toBe(404);
  const fullHome = await get("/index.html");
  expect(fullHome.status).toBe(200);
  expect(await fullHome.text()).toBe([...pages(show, full)][0].content);
  const { manifestBytes: fullManifestBytes } = await inspectCurrent();
  expect(await sql("SELECT * FROM publication")).toEqual([]);
  task.meta.measurements.push({
    phase: "release", puts: put.mock.calls.length, elapsedMs: releaseMs, manifestBytes: fullManifestBytes,
    removedPages: count - 1, r2KeysBeforeGc: (await listKeys()).length,
  });

  const keysBeforeDrop = (await listKeys()).length;
  deletes.mockClear();
  await runInDurableObject(stub, publisher => { publisher.config = { podcastLabel: "RADIO" }; });
  put.mockClear();
  await worker.scheduled({}, bindings);
  expect(put.mock.calls.map(([key]) => key.replace(/^[^/]+\//, ""))).toEqual(["index.html", "manifest.json", "current"]);
  expect(await (await get("/")).text()).toContain("<small>RADIO</small>");
  put.mockClear();
  let gcTicks = 1;
  const gcStart = Date.now();
  while (gcTicks < 40) {
    const before = deletes.mock.calls.length;
    await worker.scheduled({}, bindings);
    gcTicks++;
    const deleted = deletes.mock.calls.slice(before).reduce((sum, [arg]) => sum + (Array.isArray(arg) ? arg.length : 1), 0);
    if (!deleted) break;
  }
  const gcMs = Date.now() - gcStart;
  const deletedKeys = deletes.mock.calls.reduce((sum, [arg]) => sum + (Array.isArray(arg) ? arg.length : 1), 0);
  expect(put).not.toHaveBeenCalled();
  const versions = await sql("SELECT version, format, role, manifest FROM versions");
  const expectedKeys = new Set(["current"]);
  for (const row of versions) {
    for (const key of manifestKeys(parseManifest(row.manifest, row.version))) expectedKeys.add(key);
  }
  const actualKeys = await listKeys();
  expect(actualKeys).toEqual([...expectedKeys].sort());
  expect((await sql("SELECT count(*) AS n FROM owned_keys"))[0].n).toBe(actualKeys.length - 1);
  expect(deletedKeys).toBe(keysBeforeDrop + 2 - actualKeys.length);
  expect(await (await get("/index.html")).text()).toBe([...pages(show, appearance({ podcastLabel: "RADIO" }, base, ""))][0].content);
  expect((await get("/page-2.html")).status).toBe(404);
  task.meta.measurements.push({
    phase: "gc", gcTicks, deletedKeys, elapsedMs: gcMs, r2KeysBeforeDrop: keysBeforeDrop, r2KeysAfter: actualKeys.length,
    versions: versions.map(({ role, format }) => [role, format]),
  });
});
