import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import { feed } from "./fixtures.js";
import { parseFeed } from "../src/feed.js";
import { manifestKeys, parseCurrent, parseManifest } from "../src/publication.js";
import { appearance, pages } from "../src/site.js";
import worker from "../src/worker.js";
import base from "../src/style.css";
import config from "../rssspool.json";
import custom from "../custom.css";

const theme = appearance(config, base, custom);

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

async function clearBucket() {
  const keys = await listKeys();
  for (let i = 0; i < keys.length; i += 500) {
    await env.SITE.delete(keys.slice(i, i + 500));
  }
}

function addNewAndEditOne(xml, count) {
  const extra = `<item><guid>episode-${count + 1}</guid><title>Episode ${count + 1}</title><pubDate>Tue, 29 Dec 2026 00:00:00 GMT</pubDate><description>Added episode description</description><enclosure url="https://audio.example.com/episode-${count + 1}.mp3" length="123456" type="audio/mpeg"/></item>`;
  return xml
    .replace("<item>", `${extra}<item>`)
    .replace("Synthetic description 0", "Edited description 0");
}

for (const count of [100, 1000, 5000]) it(`Step 7 ローカル検証: ${count} 件の初回・少数変更・全件変更・旧版整理`, async ({ task }) => {
  task.meta.measurements = [];
  await clearBucket();
  const stub = env.PUBLISHER.getByName(crypto.randomUUID());
  const bindings = { ...env, PUBLISHER: { getByName: () => stub } };
  const get = path => worker.fetch(new Request("https://example.org/" + path), bindings);

  let xml = feed(count);
  let status = 200;
  let etag = '"v1"';
  vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    status === 304 ? new Response(null, { status: 304 }) : new Response(xml, { headers: { ETag: etag } })
  );
  vi.spyOn(console, "log").mockImplementation(() => {});
  const bucket = Object.getPrototypeOf(env.SITE);
  const put = vi.spyOn(bucket, "put");
  const reads = vi.spyOn(bucket, "get");
  const deletes = vi.spyOn(bucket, "delete");

  const verifyAllServed = async (expectedShow) => {
    const expected = new Map([["style.css", theme.css]]);
    for (const { path, content } of pages(expectedShow, theme)) expected.set(path, content);
    for (const [path, content] of expected) {
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(content);
    }
    return expected;
  };

  const inspectCurrent = async () => {
    const current = parseCurrent(await (await env.SITE.get("current")).text());
    expect(current.format).toBe(2);
    const manifestRaw = await (await env.SITE.get(`${current.version}/manifest.json`)).text();
    const manifest = parseManifest(manifestRaw, current.version);
    expect(manifest).not.toBeNull();
    return { current, manifest, manifestBytes: new TextEncoder().encode(manifestRaw).byteLength };
  };

  put.mockClear();
  reads.mockClear();
  deletes.mockClear();
  const initialShow = await parseFeed(xml);
  const initialStart = Date.now();
  await worker.scheduled({}, bindings);
  const initialFirstMs = Date.now() - initialStart;
  await runInDurableObject(stub, async (_, { storage }) => {
    await storage.deleteAlarm();
  });
  expect((await get("index.html")).status).toBe(404);
  await worker.scheduled({}, bindings);
  let initialCalls = 2;
  while (await runDurableObjectAlarm(stub)) initialCalls++;
  const initialElapsedMs = Date.now() - initialStart;
  const initialPuts = put.mock.calls.length;
  const { manifestBytes: initialManifestBytes } = await inspectCurrent();
  expect(initialCalls).toBe(count / 20);
  expect(initialPuts).toBe(count + 4);
  await verifyAllServed(initialShow);
  task.meta.measurements.push({
    count,
    round: "initial",
    calls: initialCalls,
    firstMs: initialFirstMs,
    elapsedMs: initialElapsedMs,
    puts: initialPuts,
    manifestBytes: initialManifestBytes,
    r2Keys: (await listKeys()).length,
  });

  xml = addNewAndEditOne(xml, count);
  etag = '"v2"';
  const minorShow = await parseFeed(xml);
  put.mockClear();
  reads.mockClear();
  deletes.mockClear();
  const minorStart = Date.now();
  await worker.scheduled({}, bindings);
  expect(await runDurableObjectAlarm(stub)).toBe(false);
  const minorElapsedMs = Date.now() - minorStart;
  const minorPuts = put.mock.calls.length;
  const { manifestBytes: minorManifestBytes } = await inspectCurrent();
  expect(minorPuts).toBe(5);
  reads.mockClear();
  const sampleGetRes = await get("index.html");
  expect(sampleGetRes.status).toBe(200);
  const readGetsPerPage = reads.mock.calls.length;
  expect(readGetsPerPage).toBe(3);
  await verifyAllServed(minorShow);
  task.meta.measurements.push({
    count,
    round: "minor_update",
    calls: 1,
    elapsedMs: minorElapsedMs,
    puts: minorPuts,
    manifestBytes: minorManifestBytes,
    readGetsPerPage,
    r2Keys: (await listKeys()).length,
  });

  xml = xml.replaceAll("Episode ", "Updated ").replaceAll("Synthetic description", "Updated description").replaceAll("Added episode description", "Updated added description");
  etag = '"v3"';
  const fullShow = await parseFeed(xml);
  put.mockClear();
  reads.mockClear();
  deletes.mockClear();
  const fullStart = Date.now();
  await worker.scheduled({}, bindings);
  const fullFirstMs = Date.now() - fullStart;
  let fullCalls = 1;
  while (await runDurableObjectAlarm(stub)) fullCalls++;
  const fullElapsedMs = Date.now() - fullStart;
  const fullPuts = put.mock.calls.length;
  const { manifestBytes: fullManifestBytes } = await inspectCurrent();
  expect(fullCalls).toBe(Math.ceil((count + 1) / 20));
  expect(fullPuts).toBe(count + 4);
  await verifyAllServed(fullShow);
  task.meta.measurements.push({
    count,
    round: "full_update",
    calls: fullCalls,
    firstMs: fullFirstMs,
    elapsedMs: fullElapsedMs,
    puts: fullPuts,
    manifestBytes: fullManifestBytes,
    r2Keys: (await listKeys()).length,
  });

  xml = xml.replace("Updated added description", "Rotated description");
  etag = '"v4"';
  const rotatedShow = await parseFeed(xml);
  await worker.scheduled({}, bindings);
  expect(await runDurableObjectAlarm(stub)).toBe(false);

  status = 304;
  put.mockClear();
  deletes.mockClear();
  const r2KeysBeforeGc = (await listKeys()).length;
  const gcStart = Date.now();
  let gcTicks = 0;
  let deletedKeys = 0;
  while (gcTicks < 40) {
    const beforeCalls = deletes.mock.calls.length;
    await worker.scheduled({}, bindings);
    gcTicks++;
    const newCalls = deletes.mock.calls.slice(beforeCalls);
    const batchDeleted = newCalls.reduce((sum, [arg]) => sum + (Array.isArray(arg) ? arg.length : 1), 0);
    deletedKeys += batchDeleted;
    if (batchDeleted === 0) break;
  }
  const gcElapsedMs = Date.now() - gcStart;
  expect(put).not.toHaveBeenCalled();

  const versions = await runInDurableObject(stub, (_, { storage }) =>
    storage.sql.exec("SELECT version, format, role, manifest FROM versions").toArray()
  );
  const expectedKeys = new Set(["current"]);
  for (const row of versions) {
    const manifest = parseManifest(row.manifest, row.version);
    for (const key of manifestKeys(manifest)) expectedKeys.add(key);
  }
  const actualKeys = await listKeys();
  expect(actualKeys).toEqual([...expectedKeys].sort());
  const ownedCount = await runInDurableObject(stub, (_, { storage }) =>
    storage.sql.exec("SELECT count(*) AS n FROM owned_keys").one().n
  );
  expect(ownedCount).toBe(actualKeys.length - 1);
  await verifyAllServed(rotatedShow);
  task.meta.measurements.push({
    count,
    round: "gc",
    gcTicks,
    deletedKeys,
    elapsedMs: gcElapsedMs,
    r2KeysBefore: r2KeysBeforeGc,
    r2KeysAfter: actualKeys.length,
    ownedCount,
  });
});
