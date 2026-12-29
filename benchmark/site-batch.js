import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import { feed } from "./fixtures.js";
import { parseFeed } from "../src/feed.js";
import { appearance, pages } from "../src/site.js";
import worker from "../src/worker.js";
import base from "../src/style.css";
import config from "../rssspool.json";
import custom from "../custom.css";

const theme = appearance(config, base, custom);

async function keys(prefix) {
  const result = [];
  let cursor;
  do {
    const page = await env.SITE.list({ prefix, cursor });
    result.push(...page.objects.map(o => o.key));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return result.sort();
}

for (const count of [100, 1000, 5000]) it(`製品版で ${count} 件の初回と更新を全件照合`, async ({ task }) => {
  task.meta.measurements = [];
  await env.SITE.delete("current");
  const stub = env.PUBLISHER.getByName(crypto.randomUUID());
  const bindings = { ...env, PUBLISHER: { getByName: () => stub } };
  const get = path => worker.fetch(new Request("https://example.org/" + path), bindings);
  let xml = feed(count);
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));
  vi.spyOn(console, "log").mockImplementation(() => {});
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");
  const reads = vi.spyOn(Object.getPrototypeOf(env.SITE), "get");
  let previous;
  for (const round of ["initial", "update"]) {
    if (round === "update") xml = xml.replaceAll("Episode ", "Updated ").replaceAll("Synthetic description", "Updated description");
    const show = await parseFeed(xml);
    const samples = ["index.html", show.episodes[0].path, "style.css"];
    put.mockClear();
    reads.mockClear();
    const start = Date.now();
    await worker.scheduled({}, bindings);
    const firstMs = Date.now() - start;
    const progress = await runInDurableObject(stub, async (_, { storage }) => {
      await storage.deleteAlarm();
      return storage.sql.exec("SELECT position, version, length(CAST(json_extract(data,'$.order') AS BLOB)) AS bytes FROM publication JOIN feed USING(id)").one();
    });
    expect(progress.position).toBe(20);
    for (const path of samples) {
      const response = await get(path);
      if (previous) expect(await response.text()).toBe(previous.get(path));
      else expect(response.status).toBe(404);
    }
    await worker.scheduled({}, bindings);
    let calls = 2;
    while (await runDurableObjectAlarm(stub)) calls++;
    const elapsedMs = Date.now() - start;
    const version = await (await env.SITE.get("current")).text();
    expect(version).toBe(progress.version);
    expect(calls).toBe(count / 20);
    expect(put).toHaveBeenCalledTimes(count + 3);
    const expected = new Map([["style.css", theme.css]]);
    for (const { path, content } of pages(show, theme)) expected.set(path, content);
    expect(expected.size).toBe(count + 2);
    expect(await keys(version + "/")).toEqual([...expected.keys()].map(path => version + "/" + path).sort());
    for (const [path, content] of expected) {
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(content);
    }
    previous = new Map(samples.map(path => [path, expected.get(path)]));
    const rows = await runInDurableObject(stub, (_, { storage }) =>
      storage.sql.exec("SELECT count(*) AS n FROM episodes").one().n);
    expect(rows).toBe(count);
    task.meta.measurements.push({ count, round, calls, firstMs, elapsedMs, orderBytes: progress.bytes, rows, gets: reads.mock.calls.length, puts: put.mock.calls.length });
  }
});
