import { feed as synthetic } from "../benchmark/fixtures.js";
import { env } from "cloudflare:workers";
import { createScheduledController, evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeEach, expect, it, vi } from "vitest";
import { parseCurrent } from "../src/publication.js";
import { parseFeed } from "../src/feed.js";
import { appearance, pages } from "../src/site.js";
import baseCss from "../src/style.css";
import worker from "../src/worker.js";

const bindings = { ...env, PUBLISH_TOKEN: "local-test" };
const origin = "https://podcast.example.com";

beforeEach(async () => {
  const name = crypto.randomUUID();
  bindings.PUBLISHER = { getByName: () => env.PUBLISHER.getByName(name) };
  const { objects } = await env.SITE.list();
  if (objects.length) await env.SITE.delete(objects.map(({ key }) => key));
});

function publish(authorization = "Bearer local-test", target = bindings) {
  const headers = authorization ? { authorization } : {};
  return worker.fetch(new Request(`${origin}/publish`, { method: "POST", headers }), target);
}

function feed(title) {
  return `<rss><channel><title>番組</title><item><guid>one</guid><title>${title}</title>
    <enclosure url="https://audio.example.com/one.mp3"/></item></channel></rss>`;
}

function get(path) {
  return worker.fetch(new Request(origin + path), bindings);
}

function tick() {
  return worker.scheduled(createScheduledController(), bindings);
}

function configure(stub, config, custom = "") {
  return runInDurableObject(stub, (publisher) => {
    publisher.config = config;
    publisher.custom = custom;
  });
}

it("表示設定が未記録なら 304 でも一度だけ再生成する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(feed("初回"), { headers: { ETag: '"v1"' } }))
    .mockImplementation(async () => new Response(null, { status: 304 }));
  expect(await stub.publish(false)).toBe(200);
  await runInDurableObject(stub, (_, state) => {
    state.storage.sql.exec("DELETE FROM published_style");
    state.storage.sql.exec("DELETE FROM versions");
    state.storage.sql.exec("DELETE FROM published_files");
  });
  expect(await stub.publish(false)).toBe(200);
  expect(await stub.publish(false)).toBe(204);
});

it("CSS だけの変更を過去回に反映し、設定解除で最新の番組名に戻る", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const config = { title: "別名", accentColor: "#245abc" };
  const updated = feed("新着").replace("番組", "新番組名").replaceAll("one", "two");
  vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(feed("初回")))
    .mockImplementationOnce(async () => new Response(updated, { headers: { ETag: '"v2"' } }))
    .mockImplementation(async () => new Response(null, { status: 304 }));
  await configure(stub, config);
  await tick();
  const path = "/" + (await (await get("/")).text()).match(/href="(episodes\/[^"]+)"/)[1];
  await tick();
  expect(await (await get("/")).text()).toContain("別名");
  const custom = "small { color: purple; }";
  await configure(stub, config, custom);
  expect(await stub.publish(false)).toBe(200);
  expect(await (await get(path)).text()).toContain("初回 | 別名");
  expect(await (await get("/style.css")).text()).toMatch(/#245abc.*small \{ color: purple; \}/s);
  expect(await stub.publish(false)).toBe(204);
  await configure(stub, {});
  await tick();
  expect(await (await get(path)).text()).toContain("初回 | 新番組名");
  expect(await (await get("/style.css")).text()).not.toMatch(/purple|#245abc/);
});

it("不正な色は公開前に拒否し、設定項目をログで特定できる", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(feed("初回")));
  await tick();
  const previous = await (await env.SITE.get("current")).text();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await configure(stub, { accentColor: "red" });
  expect((await publish()).status).toBe(422);
  await expect(tick()).rejects.toThrow("scheduled_publication_failed");
  expect(log).toHaveBeenCalledWith(expect.stringContaining("accentColor"));
  expect(await (await env.SITE.get("current")).text()).toBe(previous);
});

it("外観だけの更新に失敗しても旧版を保ち、304 で再試行する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(feed("初回"), { headers: { ETag: '"v1"' } }))
    .mockImplementation(async () => new Response(null, { status: 304 }));
  await configure(stub, {});
  await tick();
  await configure(stub, { title: "新しい表示名" });
  vi.spyOn(Object.getPrototypeOf(env.SITE), "put").mockRejectedValueOnce(new Error("failed"));
  await expect(tick()).rejects.toThrow("scheduled_publication_failed");
  expect(await (await get("/")).text()).toContain("<title>番組</title>");
  await tick();
  expect(await (await get("/")).text()).toContain("<title>新しい表示名</title>");
  expect(await stub.publish(false)).toBe(204);
});

it("定期実行で初回公開し、取得失敗から復旧後に新着と修正を反映する", async () => {
  let xml = feed("初回");
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml, { status: xml ? 200 : 500 }));
  await tick();
  const path = "/" + (await (await get("/")).text()).match(/href="(episodes\/[^"]+)"/)[1];
  for (xml of [null, "<rss>"]) {
    await expect(tick()).rejects.toThrow("scheduled_publication_failed");
    expect(await (await get(path)).text()).toContain("初回");
  }
  xml = feed("訂正").replace("<item>", "<description>紹介文</description><item><guid>two</guid><title>新着</title></item><item>");
  await tick();
  expect(await (await get("/")).text()).toMatch(/紹介文.*新着.*訂正/s);
  expect(await (await get(path)).text()).toContain("訂正");
});

it("定期実行と手動公開が重なっても並行して生成しない", async () => {
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    started.resolve();
    await release.promise;
    return new Response(feed("初回"));
  });
  const running = tick();
  await started.promise;
  try {
    expect((await publish()).status).toBe(409);
    await tick();
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    release.resolve();
    await running;
  }
});

it("未変更の 200 と 304 では保存を省略し、検証情報だけを更新できる", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const modified = "Mon, 28 Dec 2026 00:00:00 GMT";
  const request = vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(feed("初回"), { headers: { "Last-Modified": modified } }))
    .mockImplementationOnce(async () => new Response(feed("初回"), { headers: { ETag: '"v1"' } }))
    .mockImplementationOnce(async () => new Response(null, { status: 304 }));
  expect(await stub.publish(false)).toBe(200);
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");
  expect(await stub.publish(false)).toBe(204);
  expect(request.mock.calls[1][1].headers.get("If-Modified-Since")).toBe(modified);
  expect(await stub.publish(false)).toBe(204);
  expect(request.mock.calls[2][1].headers.get("If-None-Match")).toBe('"v1"');
  expect(put).not.toHaveBeenCalled();
});

it("公開失敗後は 304 でも保存済みの変更を再公開する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(feed("初回")))
    .mockImplementationOnce(async () => new Response(feed("訂正"), { headers: { ETag: '"v2"' } }))
    .mockImplementationOnce(async () => new Response(null, { status: 304 }));
  expect(await stub.publish(false)).toBe(200);
  vi.spyOn(Object.getPrototypeOf(env.SITE), "put").mockRejectedValueOnce(new Error("failed"));
  expect(await stub.publish(false)).toBe(502);
  expect(await (await get("/")).text()).toContain("初回");
  expect(await stub.publish(false)).toBe(200);
  expect(await (await get("/")).text()).toContain("訂正");
});

it("再起動後も過去回を保持し、不正な更新を破棄して再掲載できる", async () => {
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => new AbortController().signal);
  let xml = feed("保存対象");
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));
  expect((await publish()).status).toBe(200);
  const path = "/" + (await (await get("/")).text()).match(/href="(episodes\/[^"]+)"/)[1];
  xml = feed("不正").replace("</channel>", "<item/></channel>");
  expect((await publish()).status).toBe(502);
  await evictDurableObject(bindings.PUBLISHER.getByName("show"));
  xml = feed("新着").replaceAll("one", "two");
  expect((await publish()).status).toBe(200);
  expect(await (await get("/")).text()).toMatch(/新着.*保存対象/s);
  expect(await (await get(path)).text()).toContain("保存対象");
  xml = feed("再掲載").replace("one.mp3", "new.mp3");
  expect((await publish()).status).toBe(200);
  expect(await (await get(path)).text()).toContain("new.mp3");
  expect(await (await get("/")).text()).not.toContain("保存対象");
});

it("完成したページと CSS のみを公開し、同じ回の URL を保つ", async () => {
  expect((await get("/")).status).toBe(404);
  let title = "初回";
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(feed(title)));
  expect((await publish()).status).toBe(200);
  const home = await get("/");
  expect(home.headers.get("content-type")).toContain("text/html");
  expect(home.headers.get("cache-control")).toBe("no-store");
  const html = await home.text();
  expect(await (await get("/index.html")).text()).toBe(html);
  const path = "/" + html.match(/href="(episodes\/[^"]+)"/)[1];
  expect(await (await get(path)).text()).toContain("https://audio.example.com/one.mp3");
  const style = await get("/style.css");
  expect(style.headers.get("content-type")).toContain("text/css");
  expect(await style.text()).toContain("box-sizing");
  const version = await (await env.SITE.get("current")).text();
  for (const url of ["/current", `/${version}/index.html`, "/publish", `/episodes/${"0".repeat(32)}.html`]) {
    expect((await get(url)).status).toBe(404);
  }
  title = "訂正";
  expect((await publish()).status).toBe(200);
  expect(await (await get(path)).text()).toContain("訂正");
});

it("認証前には公開処理を呼ばない", async () => {
  expect((await publish("")).status).toBe(401);
  expect((await publish("Bearer local-tesz")).status).toBe(401);
  expect((await publish("Bearer undefined", {})).status).toBe(503);
  expect((await env.SITE.list()).objects).toHaveLength(0);
});

it("設定した RSS を DO で取得し、各回を生成する", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    expect(url).toBe(env.RSS_URL);
    return new Response(feed("初回"));
  });
  expect((await publish()).status).toBe(200);
  const current = parseCurrent(await (await env.SITE.get("current")).text());
  expect(current.format).toBe(2);
  const home = await (await env.SITE.get(`${current.version}/index.html`)).text();
  expect(home).toContain("初回");
  expect((await env.SITE.list({ prefix: `${current.version}/` })).objects).toHaveLength(4);
});

it("取得・解析・途中の保存に失敗しても公開版を保ち、再公開できる", async () => {
  let body = feed("初回");
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(body, { status: body ? 200 : 500 }));
  const current = async () => (await env.SITE.get("current")).text();
  expect((await publish()).status).toBe(200);
  const old = await current();
  const oldVersion = parseCurrent(old).version;
  for (body of [null, "<rss>"]) {
    expect((await publish()).status).toBe(502);
    expect(await current()).toBe(old);
  }
  const bucket = Object.getPrototypeOf(env.SITE);
  const put = bucket.put;
  const failure = vi.spyOn(bucket, "put").mockImplementation(function (key, value) {
    if (key.includes("/episodes/")) throw new Error("write failed");
    return put.call(this, key, value);
  });
  body = feed("修正");
  expect((await publish()).status).toBe(502);
  failure.mockRestore();
  expect(await current()).toBe(old);
  expect(await (await env.SITE.get(`${oldVersion}/index.html`)).text()).toContain("初回");
  expect((await publish()).status).toBe(200);
  expect(await current()).not.toBe(old);
});

function query(stub, statement, ...params) {
  return runInDurableObject(stub, (_, state) => state.storage.sql.exec(statement, ...params).toArray());
}

it("旧形式の公開待ちを再起動後の 304 で作業に移行する", async () => {
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => new AbortController().signal);
  const stub = bindings.PUBLISHER.getByName("show");
  vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(feed("旧形式"), { headers: { ETag: '"v1"' } }))
    .mockImplementation(async () => new Response(null, { status: 304 }));
  await tick();
  const legacyVersion = parseCurrent(await (await env.SITE.get("current")).text()).version;
  await env.SITE.put("current", legacyVersion);
  await query(stub, "DROP TABLE publication");
  await query(stub, "DELETE FROM versions");
  await query(stub, "DELETE FROM published_files");
  await query(stub, "UPDATE feed SET pending = 1");
  await evictDurableObject(stub);
  vi.spyOn(Object.getPrototypeOf(env.SITE), "put").mockRejectedValueOnce(new Error());
  expect(await stub.publish(false)).toBe(502);
  expect(await query(stub, "SELECT phase, position, total FROM publication")).toEqual([
    { phase: "index", position: 0, total: 1 },
  ]);
  await tick();
  expect(await query(stub, "SELECT pending FROM feed")).toEqual([{ pending: 0 }]);
  expect(await query(stub, "SELECT * FROM publication")).toEqual([]);
  expect(await stub.publish(false)).toBe(204);
});

it.each([19, 20, 21])("%i 件を順に最大 20 件ずつ保存し、掲載外の URL を維持する", async count => {
  const stub = bindings.PUBLISHER.getByName("show");
  let xml = feed("過去");
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));
  await tick();
  const path = (await (await get("/")).text()).match(/href="(episodes\/[^"]+)"/)[1];
  xml = synthetic(count - 1);
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");
  const saved = () => put.mock.calls.map(([key]) => key.split("/").slice(1).join("/")).filter(k => k.startsWith("episodes/"));
  const result = await stub.publish(false);
  expect(result.status ?? result).toBe(count > 20 ? 202 : 200);
  expect(saved()).toHaveLength(Math.min(count, 20));
  const paths = saved();
  if (count > 20) {
    put.mockClear();
    expect(await stub.publish(false)).toBe(200);
    expect(saved()).toEqual([path]);
    paths.push(...saved());
  }
  const home = await (await get("/")).text();
  expect([...home.matchAll(/href="(episodes\/[^"]+)"/g)].slice(1).map(m => m[1])).toEqual(paths);
  expect(paths.at(-1)).toBe(path);
  expect(await (await get("/" + path)).text()).toContain("one.mp3");
});

it.each(["episode", "before", "after"])("保存中断 %s から未確定の範囲だけ再開する", async point => {
  const stub = bindings.PUBLISHER.getByName("show");
  let xml = feed("旧版");
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));
  await tick();
  xml = synthetic(20);
  expect((await stub.publish()).status).toBe(202);
  const bucket = Object.getPrototypeOf(env.SITE);
  const put = bucket.put;
  const spy = vi.spyOn(bucket, "put").mockImplementation(async function (key, value) {
    if (point === "before" && key === "current") throw new Error();
    const result = await put.call(this, key, value);
    if (point === "episode" ? key.includes("/episodes/") : key === "current") throw new Error();
    return result;
  });
  expect(await stub.publish()).toBe(502);
  expect((await (await get("/")).text()).includes("Episode 0")).toBe(point === "after");
  expect(await query(stub, "SELECT position, phase FROM publication")).toEqual([
    point === "episode" ? { position: 20, phase: "episodes" } : { position: 21, phase: "switch" },
  ]);
  const episodeKey = spy.mock.calls[0][0];
  spy.mockImplementation(put).mockClear();
  if (point !== "episode") {
    vi.spyOn(bucket, "get").mockRejectedValueOnce(new Error());
    expect(await stub.publish()).toBe(502);
    expect(spy).not.toHaveBeenCalled();
  }
  expect(await stub.publish()).toBe(200);
  const resumedVersion = parseCurrent(await (await env.SITE.get("current")).text()).version;
  expect(spy.mock.calls.map(([key]) => key)).toEqual(
    point === "episode"
      ? [episodeKey, `${resumedVersion}/manifest.json`, "current"]
      : point === "before"
        ? ["current"]
        : []
  );
  expect(await query(stub, "SELECT * FROM publication")).toEqual([]);
});

it.each(["failed", "lost"])("Alarm %s 後の再起動と Cron で続行し、新着は次の同期に回す", async mode => {
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => new AbortController().signal);
  const stub = bindings.PUBLISHER.getByName("show");
  let xml = synthetic(41);
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));
  if (mode === "failed") {
    await runInDurableObject(stub, (_, state) => {
      vi.spyOn(state.storage, "setAlarm").mockRejectedValueOnce(new Error());
    });
    expect((await publish()).status).toBe(502);
  } else {
    await tick();
    await runInDurableObject(stub, (_, state) => state.storage.deleteAlarm());
  }
  await evictDurableObject(stub);
  xml = synthetic(42);
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");
  await tick();
  expect(put).toHaveBeenCalledTimes(20);
  expect(await query(stub, "SELECT position FROM publication")).toEqual([{ position: 40 }]);
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  expect(await runDurableObjectAlarm(stub)).toBe(false);
  expect(await (await get("/")).text()).not.toContain("Episode 41");
  await runInDurableObject(stub, publisher => publisher.alarm());
  expect(put).toHaveBeenCalledTimes(23);
  expect(request).toHaveBeenCalledTimes(1);
  await tick();
  expect(await runDurableObjectAlarm(stub)).toBe(false);
  expect(await (await get("/")).text()).toContain("Episode 41");
});

it("不正な設定では保留し、外観変更・解除と形式変更ごとに別版で全件を揃える", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(synthetic(21)));
  const version = async () => (await query(stub, "SELECT version FROM publication"))[0].version;
  await tick();
  const first = await version();
  await configure(stub, { title: "" });
  expect((await publish()).status).toBe(422);
  expect(await version()).toBe(first);
  await configure(stub, { title: "別名" }, "body { color: purple; }");
  await tick();
  const changed = await version();
  expect(changed).not.toBe(first);
  await runDurableObjectAlarm(stub);
  const home = await (await get("/")).text();
  const paths = ["/", ...[...home.matchAll(/href="(episodes\/[^"]+)"/g)].slice(1).map(m => "/" + m[1])];
  for (const path of paths) expect(await (await get(path)).text()).toContain("別名");
  expect(await (await get("/style.css")).text()).toContain("purple");
  await configure(stub, { title: "別名2" }, "body { color: purple; }");
  await stub.publish();
  const next = await version();
  await configure(stub, {});
  await tick();
  const reset = await version();
  await runInDurableObject(stub, publisher => { publisher.format++; });
  await tick();
  expect(new Set([next, reset, await version()]).size).toBe(3);
  expect(await (await get("/")).text()).toBe(home);
  await runDurableObjectAlarm(stub);
  for (const path of paths) expect(await (await get(path)).text()).toContain("Synthetic podcast");
  expect(await (await get("/style.css")).text()).not.toContain("purple");
  expect(request).toHaveBeenCalledTimes(2);
});

it("移転後の取得失敗で旧作業を無効にし、取得成功後に別版を開始する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const url = "https://example.org/moved";
  const request = vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(synthetic(21)))
    .mockImplementationOnce(async () => new Response(null, { status: 500 }))
    .mockImplementation(async () => new Response(synthetic(21).replace("Synthetic podcast", "移転後")));
  await tick();
  const [old] = await query(stub, "SELECT version FROM publication");
  await runInDurableObject(stub, publisher => { publisher.url = url; });
  await runDurableObjectAlarm(stub);
  expect(await query(stub, "SELECT phase FROM publication")).toEqual([{ phase: "obsolete" }]);
  await tick();
  expect((await get("/")).status).toBe(404);
  expect(request.mock.calls[2][0]).toBe(url);
  await runDurableObjectAlarm(stub);
  expect(await (await env.SITE.get("current")).text()).not.toBe(old.version);
  expect(await (await get("/")).text()).toContain("移転後");
});

it("202 の ID で受付・失敗・完了を追跡でき、ログに入力や秘密を含めない", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const logs = [];
  for (const method of ["log", "error"]) vi.spyOn(console, method).mockImplementation(line => logs.push(line));
  let xml = feed("公開済み");
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));
  await tick();
  const home = await (await get("/")).text();
  const paths = ["/", "/style.css", "/" + home.match(/href="(episodes\/[^"]+)"/)[1]];
  const site = () => Promise.all(paths.map(async path => (await get(path)).text()));
  const old = await site();
  xml = synthetic(20);
  const response = await publish();
  expect(response.status).toBe(202);
  const message = await response.text();
  expect(message).toMatch(/公開処理中.*公開サイト.*ログ/);
  const id = message.split(" ").at(-1);
  const events = () => logs.map(line => JSON.parse(line)).filter(entry => entry.version === id);
  vi.spyOn(Object.getPrototypeOf(env.SITE), "put").mockRejectedValueOnce(new Error(env.RSS_URL));
  await runDurableObjectAlarm(stub);
  expect(await site()).toEqual(old);
  expect(events().map(e => e.event)).toEqual(["publication_accepted", "publication_failed"]);
  expect(events()[1]).toMatchObject({ stage: "episodes", position: 20, total: 21 });
  expect((await publish()).status).toBe(200);
  expect(events().at(-1)).toMatchObject({ event: "publication_completed", position: 21 });
  for (const secret of [env.RSS_URL, bindings.PUBLISH_TOKEN, "Synthetic description", "公開済み"]) {
    expect(logs.join("")).not.toContain(secret);
  }
});

it("Cron 停止中の手動再開と、切り戻し時の Alarm・作業解除で公開版と同期結果を保つ", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(synthetic(41)));
  await tick();
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  expect((await publish()).status).toBe(200);
  const home = await (await get("/")).text();
  await configure(stub, { title: "切り戻し前" });
  expect((await publish()).status).toBe(202);
  await runInDurableObject(stub, async (_, { storage }) => {
    expect(await storage.getAlarm()).not.toBeNull();
    await storage.deleteAlarm();
    storage.sql.exec("DELETE FROM publication");
    expect(await storage.getAlarm()).toBeNull();
    expect(storage.sql.exec("SELECT 1 FROM publication").toArray()).toHaveLength(0);
  });
  expect(await query(stub, "SELECT pending FROM feed")).toEqual([{ pending: 1 }]);
  expect(await query(stub, "SELECT count(*) AS n FROM episodes")).toEqual([{ n: 41 }]);
  expect(await (await get("/")).text()).toBe(home);
  expect(await runDurableObjectAlarm(stub)).toBe(false);
});

function head(path) {
  return worker.fetch(new Request(origin + path, { method: "HEAD" }), bindings);
}

it("掲載外の回を 304 で非公開・再公開でき、GET/HEAD とも 404 になり、再掲載と先行指定を維持する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const updatedFeed = feed("新着").replaceAll("one", "two");
  const republishFeed = feed("再掲載訂正").replace("one.mp3", "updated.mp3");
  let call = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    call++;
    if (call === 1) return new Response(feed("過去回"), { headers: { ETag: '"v1"' } });
    if (call === 2) return new Response(updatedFeed, { headers: { ETag: '"v2"' } });
    if (call === 3 || call === 4) return new Response(null, { status: 304 });
    if (call === 5) return new Response(republishFeed, { headers: { ETag: '"v3"' } });
    return new Response(null, { status: 304 });
  });
  await tick();
  const pastPath = (await (await get("/")).text()).match(/href="(episodes\/[^"]+)"/)[1];
  await tick();
  const newPath = (await (await get("/")).text()).match(/href="(episodes\/[^"]+)"/)[1];
  expect(newPath).not.toBe(pastPath);

  await configure(stub, { hiddenEpisodes: [pastPath] });
  expect(await stub.publish(false)).toBe(200);
  expect((await get("/" + pastPath)).status).toBe(404);
  expect((await head("/" + pastPath)).status).toBe(404);
  expect(await (await get("/")).text()).not.toContain(pastPath);
  expect(await (await get("/" + newPath)).text()).toContain("新着");
  expect(await query(stub, "SELECT count(*) AS n FROM episodes")).toEqual([{ n: 2 }]);

  await configure(stub, { hiddenEpisodes: [] });
  expect(await stub.publish(false)).toBe(200);
  expect((await get("/" + pastPath)).status).toBe(200);
  expect((await head("/" + pastPath)).status).toBe(200);
  expect(await (await get("/" + pastPath)).text()).toContain("過去回");
  expect([...(await (await get("/")).text()).matchAll(new RegExp(pastPath, "g"))]).toHaveLength(1);

  await configure(stub, { hiddenEpisodes: [pastPath] });
  expect((await publish()).status).toBe(200);
  expect((await get("/" + pastPath)).status).toBe(404);
  expect((await head("/" + pastPath)).status).toBe(404);

  await configure(stub, {});
  expect(await stub.publish(false)).toBe(200);
  expect(await (await get("/" + pastPath)).text()).toContain("再掲載訂正");
  expect(await (await get("/" + pastPath)).text()).toContain("updated.mp3");

  const futureFeed = feed("先行指定回").replaceAll("one", "three");
  const futureDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("three"));
  const futureSlug = Array.from(new Uint8Array(futureDigest, 0, 16), b => b.toString(16).padStart(2, "0")).join("");
  const futurePath = `episodes/${futureSlug}.html`;
  await configure(stub, { hiddenEpisodes: [futurePath] });
  vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => new Response(futureFeed, { headers: { ETag: '"v4"' } }));
  await tick();
  expect((await get("/" + futurePath)).status).toBe(404);
  expect((await head("/" + futurePath)).status).toBe(404);
  expect(await (await get("/")).text()).not.toContain("先行指定回");

  await configure(stub, {});
  vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => new Response(null, { status: 304 }));
  await tick();
  expect((await get("/" + futurePath)).status).toBe(200);
  expect(await (await get("/" + futurePath)).text()).toContain("先行指定回");
});

it("分割公開中の非公開指定変更・不正設定・保存失敗でも一貫した版と旧版保護を維持する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(synthetic(21)));
  await tick();
  await runDurableObjectAlarm(stub);
  const initialHome = await (await get("/")).text();
  const episodePaths = [...initialHome.matchAll(/href="(episodes\/[^"]+)"/g)].slice(1).map(m => m[1]);
  expect(episodePaths).toHaveLength(21);
  const hiddenPath = episodePaths[0];
  const initialCurrent = await (await env.SITE.get("current")).text();

  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await configure(stub, { hiddenEpisodes: ["bad/path.html"] });
  expect((await publish()).status).toBe(422);
  await expect(tick()).rejects.toThrow("scheduled_publication_failed");
  expect(log).toHaveBeenCalledWith(expect.stringContaining("hiddenEpisodes"));
  expect(await (await env.SITE.get("current")).text()).toBe(initialCurrent);
  expect((await get("/" + hiddenPath)).status).toBe(200);

  await configure(stub, { title: "別名", hiddenEpisodes: [] });
  expect((await publish()).status).toBe(202);
  const firstVersion = (await query(stub, "SELECT version FROM publication"))[0].version;

  await configure(stub, { title: "別名", hiddenEpisodes: [hiddenPath] });
  vi.spyOn(Object.getPrototypeOf(env.SITE), "put").mockRejectedValueOnce(new Error("failed"));
  await expect(tick()).rejects.toThrow("scheduled_publication_failed");
  expect(await (await env.SITE.get("current")).text()).toBe(initialCurrent);
  expect((await get("/" + hiddenPath)).status).toBe(200);

  await tick();
  const restartedVersion = (await query(stub, "SELECT version FROM publication"))[0]?.version;
  expect(restartedVersion ?? parseCurrent(await (await env.SITE.get("current")).text()).version).not.toBe(firstVersion);
  while (await runDurableObjectAlarm(stub)) {}
  expect((await get("/" + hiddenPath)).status).toBe(404);
  expect((await head("/" + hiddenPath)).status).toBe(404);
  const updatedHome = await (await get("/")).text();
  expect(updatedHome).not.toContain(hiddenPath);
  expect(updatedHome).toContain(`href="${episodePaths[1]}"`);
  expect([...updatedHome.matchAll(/href="(episodes\/[^"]+)"/g)].slice(1)).toHaveLength(20);

  await configure(stub, { hiddenEpisodes: episodePaths });
  expect((await publish()).status).toBe(200);
  const emptyHome = await (await get("/")).text();
  expect(emptyHome).not.toContain("episodes/");
  expect(emptyHome).not.toContain('class="listen"');
  expect((await get("/style.css")).status).toBe(200);
});

it("旧形式の配信を残し、対応表の直接アクセス・欠損・非公開回への代替配信を拒否する", async () => {
  const legacyVersion = "11111111-1111-4111-8111-111111111111";
  const legacyPath = "episodes/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.html";
  await env.SITE.put("current", legacyVersion);
  await env.SITE.put(`${legacyVersion}/index.html`, "<h1>legacy</h1>");
  await env.SITE.put(`${legacyVersion}/style.css`, "body{}");
  await env.SITE.put(`${legacyVersion}/${legacyPath}`, "<article>legacy-ep</article>");
  expect(await (await get("/")).text()).toBe("<h1>legacy</h1>");
  expect(await (await get("/style.css")).text()).toBe("body{}");
  expect(await (await get("/" + legacyPath)).text()).toBe("<article>legacy-ep</article>");
  expect((await head("/" + legacyPath)).status).toBe(200);

  const stub = bindings.PUBLISHER.getByName("show");
  const twoFeed = feed("公開回").replace(
    "</channel>",
    `<item><guid>two</guid><title>非公開予定</title><enclosure url="https://audio.example.com/two.mp3"/></item></channel>`
  );
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(twoFeed));
  expect((await publish()).status).toBe(200);
  const v1 = parseCurrent(await (await env.SITE.get("current")).text());
  expect(v1.format).toBe(2);
  const paths = [...(await (await get("/")).text()).matchAll(/href="(episodes\/[^"]+)"/g)].slice(1).map(m => m[1]);
  expect(paths).toHaveLength(2);
  const [keepPath, hidePath] = paths;

  for (const internal of [
    `/${v1.version}/manifest.json`,
    "/manifest.json",
    "/current",
    `/${v1.version}/index.html`,
    `/${v1.version}/${keepPath}`,
  ]) {
    expect((await get(internal)).status).toBe(404);
    expect((await head(internal)).status).toBe(404);
  }

  const roles = await query(stub, "SELECT role, format, version FROM versions ORDER BY role");
  expect(roles.map(r => [r.role, r.format])).toEqual([["current", 2], ["previous", 1]]);
  const ownedCount = (await query(stub, "SELECT count(*) AS n FROM owned_keys WHERE version = ?", v1.version))[0].n;
  expect(ownedCount).toBe(5);

  await configure(stub, { hiddenEpisodes: [hidePath] });
  expect((await publish()).status).toBe(200);
  const v2 = parseCurrent(await (await env.SITE.get("current")).text());
  expect(v2.version).not.toBe(v1.version);
  expect(await env.SITE.get(`${v1.version}/${hidePath}`)).not.toBeNull();
  expect((await get("/" + hidePath)).status).toBe(404);
  expect((await head("/" + hidePath)).status).toBe(404);

  const v2ManifestRaw = await (await env.SITE.get(`${v2.version}/manifest.json`)).text();
  await env.SITE.delete(`${v2.version}/manifest.json`);
  expect((await get("/")).status).toBe(404);
  expect((await get("/" + keepPath)).status).toBe(404);

  await env.SITE.put(`${v2.version}/manifest.json`, "{invalid");
  expect((await get("/")).status).toBe(404);

  await env.SITE.put(`${v2.version}/manifest.json`, v2ManifestRaw);
  await env.SITE.delete(`${v1.version}/${keepPath}`);
  expect((await get("/" + keepPath)).status).toBe(404);
});

it("変更箇所だけを再生成・保存し、全件生成と内容が一致する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const buildXml = ({ title = "番組", cover = "", items }) => {
    const coverTag = cover ? `<itunes:image href="${cover}"/>` : "";
    const entries = items.map(({ id, title: epTitle, desc, audio }) =>
      `<item><guid>${id}</guid><title>${epTitle}</title><description>${desc}</description><enclosure url="${audio}"/></item>`
    ).join("");
    return `<rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>${title}</title>${coverTag}${entries}</channel></rss>`;
  };
  let ep1 = { id: "ep1", title: "第1回", desc: "本文1", audio: "https://audio.example.com/1.mp3" };
  let ep2 = { id: "ep2", title: "第2回", desc: "本文2", audio: "https://audio.example.com/2.mp3" };
  let ep3 = { id: "ep3", title: "第3回", desc: "本文3", audio: "https://audio.example.com/3.mp3" };
  let ep4 = { id: "ep4", title: "第4回", desc: "本文4", audio: "https://audio.example.com/4.mp3" };

  let xml = buildXml({ items: [ep3, ep2, ep1] });
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");
  const publicPuts = () => put.mock.calls
    .map(([key]) => key)
    .filter(key => key !== "current" && !key.endsWith("/manifest.json"))
    .map(key => key.slice(key.indexOf("/") + 1))
    .sort();

  const assertMatchesFull = async (expectedXml, cfg = {}, customCss = "") => {
    const parsed = await parseFeed(expectedXml);
    const theme = appearance(cfg, baseCss, customCss);
    expect(await (await get("/style.css")).text()).toBe(theme.css);
    for (const page of pages(parsed, theme)) {
      const response = await get("/" + page.path);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(page.content);
    }
    for (const hiddenPath of theme.hiddenEpisodes) {
      expect((await get("/" + hiddenPath)).status).toBe(404);
    }
    return parsed;
  };

  put.mockClear();
  await tick();
  const initialShow = await assertMatchesFull(xml);
  const pathById = new Map(initialShow.episodes.map(e => [e.id, e.path]));
  expect(publicPuts()).toEqual(["index.html", "style.css", ...pathById.values()].sort());

  ep2 = { ...ep2, desc: "本文2を修正" };
  xml = buildXml({ items: [ep4, ep3, ep2, ep1] });
  put.mockClear();
  await tick();
  const withNewShow = await assertMatchesFull(xml);
  pathById.set("ep4", withNewShow.episodes[0].path);
  expect(publicPuts()).toEqual(["index.html", pathById.get("ep2"), pathById.get("ep4")].sort());

  ep1 = { ...ep1, desc: "本文1のみ修正" };
  xml = buildXml({ items: [ep4, ep3, ep2, ep1] });
  put.mockClear();
  await tick();
  await assertMatchesFull(xml);
  expect(publicPuts()).toEqual([pathById.get("ep1")]);

  xml = buildXml({ items: [ep1, ep4, ep3, ep2] });
  put.mockClear();
  await tick();
  await assertMatchesFull(xml);
  expect(publicPuts()).toEqual(["index.html"]);

  await configure(stub, { title: "別名番組" });
  put.mockClear();
  await tick();
  await assertMatchesFull(xml, { title: "別名番組" });
  expect(publicPuts()).toEqual(["index.html", ...pathById.values()].sort());

  xml = buildXml({ cover: "https://img.example.com/cover.png", items: [ep1, ep4, ep3, ep2] });
  put.mockClear();
  await tick();
  await assertMatchesFull(xml, { title: "別名番組" });
  expect(publicPuts()).toEqual(["index.html", ...pathById.values()].sort());

  await configure(stub, { title: "別名番組", accentColor: "#245abc" }, "small { color: green; }");
  put.mockClear();
  await tick();
  await assertMatchesFull(xml, { title: "別名番組", accentColor: "#245abc" }, "small { color: green; }");
  expect(publicPuts()).toEqual(["style.css"]);

  const hiddenCfg = { title: "別名番組", accentColor: "#245abc", hiddenEpisodes: [pathById.get("ep1")] };
  await configure(stub, hiddenCfg, "small { color: green; }");
  put.mockClear();
  await tick();
  await assertMatchesFull(xml, hiddenCfg, "small { color: green; }");
  expect(publicPuts()).toEqual(["index.html"]);

  const unhiddenCfg = { title: "別名番組", accentColor: "#245abc", hiddenEpisodes: [] };
  await configure(stub, unhiddenCfg, "small { color: green; }");
  put.mockClear();
  await tick();
  await assertMatchesFull(xml, unhiddenCfg, "small { color: green; }");
  expect(publicPuts()).toEqual(["index.html", pathById.get("ep1")].sort());

  await runInDurableObject(stub, publisher => { publisher.format++; });
  put.mockClear();
  expect((await publish()).status).toBe(200);
  await assertMatchesFull(xml, unhiddenCfg, "small { color: green; }");
  expect(publicPuts()).toEqual(["index.html", "style.css", ...pathById.values()].sort());
});

it("旧形式の公開版と旧 publication テーブルから移行し、失敗時も旧版を維持して過去回を保つ", async () => {
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => new AbortController().signal);
  const stub = bindings.PUBLISHER.getByName("show");
  const legacyV0 = "11111111-1111-4111-8111-111111111111";
  const legacyInterrupted = "22222222-2222-4222-8222-222222222222";
  const pastShow = await parseFeed(feed("過去回"));
  const pastEpisode = pastShow.episodes[0];
  await env.SITE.put("current", legacyV0);
  await env.SITE.put(`${legacyV0}/index.html`, "<h1>旧版</h1>");
  await env.SITE.put(`${legacyV0}/style.css`, "body{}");
  await env.SITE.put(`${legacyV0}/${pastEpisode.path}`, "<article>旧版の過去回</article>");
  await env.SITE.put(`${legacyInterrupted}/index.html`, "<h1>中断版</h1>");

  await runInDurableObject(stub, (_, { storage }) => {
    const sql = storage.sql;
    sql.exec("DROP TABLE publication");
    sql.exec("DELETE FROM versions");
    sql.exec("DELETE FROM published_files");
    sql.exec("DELETE FROM owned_keys");
    sql.exec(`CREATE TABLE publication (
      id INTEGER PRIMARY KEY, version TEXT NOT NULL, phase TEXT NOT NULL,
      position INTEGER NOT NULL, total INTEGER NOT NULL, hash BLOB NOT NULL,
      format INTEGER NOT NULL, url TEXT NOT NULL)`);
    sql.exec("INSERT OR REPLACE INTO episodes VALUES (?, ?)", pastEpisode.id, JSON.stringify(pastEpisode));
    sql.exec(
      "INSERT OR REPLACE INTO feed VALUES (1, ?, ?, 1)",
      JSON.stringify({ info: { title: "番組", description: "", author: "" }, order: [pastEpisode.id] }),
      JSON.stringify({ url: env.RSS_URL, etag: '"v1"', modified: null })
    );
    sql.exec(
      "INSERT INTO publication VALUES (1, ?, 'episodes', 0, 1, ?, 1, ?)",
      legacyInterrupted,
      new Uint8Array(32),
      env.RSS_URL
    );
  });
  await evictDurableObject(stub);

  const newFeed = feed("新着回").replaceAll("one", "two");
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(newFeed, { headers: { ETag: '"v2"' } }));
  const bucket = Object.getPrototypeOf(env.SITE);
  const put = bucket.put;
  const failManifest = vi.spyOn(bucket, "put").mockImplementation(function (key, value) {
    if (key.endsWith("/manifest.json")) throw new Error("manifest failed");
    return put.call(this, key, value);
  });
  expect(await stub.publish(false)).toBe(502);
  failManifest.mockRestore();

  expect(await (await get("/")).text()).toBe("<h1>旧版</h1>");
  expect(await (await get("/" + pastEpisode.path)).text()).toBe("<article>旧版の過去回</article>");
  expect(await query(stub, "SELECT phase FROM publication")).toEqual([{ phase: "manifest" }]);
  expect(await query(stub, "SELECT key FROM owned_keys WHERE version = ?", legacyInterrupted)).toEqual([
    { key: `${legacyInterrupted}/index.html` },
  ]);

  const putSpy = vi.spyOn(bucket, "put");
  expect(await stub.publish(false)).toBe(200);
  const current = parseCurrent(await (await env.SITE.get("current")).text());
  expect(current.format).toBe(2);
  expect(putSpy.mock.calls.map(([key]) => key)).toEqual([`${current.version}/manifest.json`, "current"]);
  expect(await (await get("/")).text()).toMatch(/新着回.*過去回/s);
  expect(await (await get("/" + pastEpisode.path)).text()).toContain("過去回");
  expect(await env.SITE.get(`${legacyInterrupted}/index.html`)).toBeNull();
  expect(await query(stub, "SELECT key FROM owned_keys WHERE version = ?", legacyInterrupted)).toEqual([]);
  const versions = await query(stub, "SELECT role, format, version FROM versions ORDER BY role");
  expect(versions).toEqual([
    { role: "current", format: 2, version: current.version },
    { role: "previous", format: 1, version: legacyV0 },
  ]);
});

it.each(["before_manifest", "after_manifest", "before_current", "after_current"])(
  "対応表保存と current 更新の前後 (%s) での停止・再試行・重複起動を安全に処理する",
  async (point) => {
    const stub = bindings.PUBLISHER.getByName("show");
    let xml = feed("初回");
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));
    await tick();
    const initialCurrent = await (await env.SITE.get("current")).text();

    xml = synthetic(20);
    expect((await stub.publish()).status).toBe(202);
    const bucket = Object.getPrototypeOf(env.SITE);
    const put = bucket.put;
    const spy = vi.spyOn(bucket, "put").mockImplementation(async function (key, value) {
      if (point === "before_manifest" && key.endsWith("/manifest.json")) throw new Error("fail");
      if (point === "before_current" && key === "current") throw new Error("fail");
      const result = await put.call(this, key, value);
      if (point === "after_manifest" && key.endsWith("/manifest.json")) throw new Error("fail");
      if (point === "after_current" && key === "current") throw new Error("fail");
      return result;
    });

    expect(await stub.publish()).toBe(502);
    const expectedPhase = point.includes("manifest") ? "manifest" : "switch";
    expect(await query(stub, "SELECT phase FROM publication")).toEqual([{ phase: expectedPhase }]);
    expect((await (await env.SITE.get("current")).text()) === initialCurrent).toBe(point !== "after_current");

    spy.mockImplementation(put).mockClear();
    expect(await stub.publish()).toBe(200);
    const nextVersion = parseCurrent(await (await env.SITE.get("current")).text()).version;
    expect(spy.mock.calls.map(([key]) => key)).toEqual(
      point.includes("manifest")
        ? [`${nextVersion}/manifest.json`, "current"]
        : point === "before_current"
          ? ["current"]
          : []
    );

    spy.mockClear();
    await runInDurableObject(stub, publisher => publisher.alarm());
    expect(await stub.publish(false)).toBe(204);
    expect(spy).not.toHaveBeenCalled();
  }
);

it("定期実行の上限付き削除で未変更時に完了し、共有ファイル・直前版・非管理ファイルを保護する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  await env.SITE.put("foreign/keep.txt", "keep");
  const makeFeed = (ep1Title) => `<rss><channel><title>番組</title>
    <item><guid>ep1</guid><title>${ep1Title}</title><enclosure url="https://audio.example.com/1.mp3"/></item>
    <item><guid>ep2</guid><title>固定回</title><enclosure url="https://audio.example.com/2.mp3"/></item>
  </channel></rss>`;

  let response = () => new Response(makeFeed("A版"), { headers: { ETag: '"a"' } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => response());

  expect((await publish()).status).toBe(200);
  const vA = parseCurrent(await (await env.SITE.get("current")).text()).version;
  const [ep1Path, ep2Path] = [...(await (await get("/")).text()).matchAll(/href="(episodes\/[^"]+)"/g)].slice(1).map(m => m[1]);

  response = () => new Response(makeFeed("B版"), { headers: { ETag: '"b"' } });
  expect((await publish()).status).toBe(200);
  const vB = parseCurrent(await (await env.SITE.get("current")).text()).version;

  response = () => new Response(makeFeed("中断版"), { headers: { ETag: '"x"' } });
  const bucket = Object.getPrototypeOf(env.SITE);
  const origPut = bucket.put;
  const failAbandoned = vi.spyOn(bucket, "put").mockImplementation(function (key, value) {
    if (key.endsWith("/manifest.json")) throw new Error("abandoned");
    return origPut.call(this, key, value);
  });
  expect((await publish()).status).toBe(502);
  failAbandoned.mockRestore();
  const vX = (await query(stub, "SELECT version FROM publication"))[0].version;

  await configure(stub, { title: "別名C" });
  response = () => new Response(makeFeed("C版"), { headers: { ETag: '"c"' } });
  expect((await publish()).status).toBe(200);
  const vC = parseCurrent(await (await env.SITE.get("current")).text()).version;

  await runInDurableObject(stub, publisher => {
    publisher.gcBatchSize = 2;
    publisher.gcChunkSize = 1;
  });
  response = () => new Response(null, { status: 304 });
  const putSpy = vi.spyOn(bucket, "put");
  const deleteSpy = vi.spyOn(bucket, "delete");

  await tick();
  expect(putSpy).not.toHaveBeenCalled();
  expect(deleteSpy).toHaveBeenCalledTimes(2);

  for (let i = 0; i < 6; i++) await tick();
  expect(putSpy).not.toHaveBeenCalled();

  expect(await env.SITE.get(`${vA}/index.html`)).toBeNull();
  expect(await env.SITE.get(`${vA}/${ep1Path}`)).toBeNull();
  expect(await env.SITE.get(`${vA}/manifest.json`)).toBeNull();
  expect(await env.SITE.get(`${vX}/index.html`)).toBeNull();
  expect(await env.SITE.get(`${vA}/style.css`)).not.toBeNull();
  expect(await env.SITE.get(`${vB}/index.html`)).not.toBeNull();
  expect(await env.SITE.get(`${vB}/manifest.json`)).not.toBeNull();
  expect(await env.SITE.get(`${vC}/index.html`)).not.toBeNull();
  expect(await env.SITE.get(`${vC}/manifest.json`)).not.toBeNull();
  expect(await (await env.SITE.get("foreign/keep.txt")).text()).toBe("keep");
  expect(await (await get("/")).text()).toContain("別名C");
  expect(await (await get("/" + ep2Path)).text()).toContain("固定回");
  expect(await query(stub, "SELECT count(*) AS n FROM episodes")).toEqual([{ n: 2 }]);
});

it("削除の失敗や参照不一致でも公開成功を維持してログを記録し、新版の参照を保護して再開する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const logs = [];
  for (const method of ["log", "error"]) vi.spyOn(console, method).mockImplementation(line => logs.push(line));
  let versionNum = 1;
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(feed(`第${versionNum}版`), { headers: { ETag: `"v${versionNum}"` } }));

  expect((await publish()).status).toBe(200);
  const v1 = parseCurrent(await (await env.SITE.get("current")).text()).version;
  versionNum = 2;
  expect((await publish()).status).toBe(200);
  versionNum = 3;

  const bucket = Object.getPrototypeOf(env.SITE);
  const failDelete = vi.spyOn(bucket, "delete").mockRejectedValueOnce(new Error(env.RSS_URL));
  await tick();
  failDelete.mockRestore();
  expect(await (await get("/")).text()).toContain("第3版");
  const gcErrors = logs.map(line => JSON.parse(line)).filter(entry => entry.event === "gc_failed");
  expect(gcErrors).toHaveLength(1);
  expect(gcErrors[0]).toMatchObject({ stage: "delete" });
  expect(logs.join("")).not.toContain(env.RSS_URL);
  expect(await env.SITE.get(`${v1}/index.html`)).not.toBeNull();

  const savedCurrent = await (await env.SITE.get("current")).text();
  await env.SITE.put("current", JSON.stringify({ format: 2, version: v1 }));
  const delSpy = vi.spyOn(bucket, "delete");
  vi.spyOn(globalThis, "fetch").mockImplementationOnce(async () => new Response(null, { status: 304 }));
  await tick();
  expect(delSpy).not.toHaveBeenCalled();
  expect(logs.map(line => JSON.parse(line)).filter(e => e.event === "gc_failed").at(-1)).toMatchObject({
    stage: "verify",
    reason: "current_mismatch",
  });

  await env.SITE.put("current", savedCurrent);
  versionNum = 4;
  await tick();
  expect(await (await get("/")).text()).toContain("第4版");
  expect(await env.SITE.get(`${v1}/index.html`)).toBeNull();
  expect(await env.SITE.get(`${v1}/style.css`)).not.toBeNull();
});

it("閲覧中に公開版の切り替えと旧版削除が起きても新版から一度だけ再解決し、非公開回は 404 を返す", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const twoFeed = (label) => `<rss><channel><title>${label}</title>
    <item><guid>ep1</guid><title>公開回</title><enclosure url="https://audio.example.com/1.mp3"/></item>
    <item><guid>ep2</guid><title>非公開になる回</title><enclosure url="https://audio.example.com/2.mp3"/></item>
  </channel></rss>`;
  let xml = twoFeed("V1");
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));
  expect((await publish()).status).toBe(200);
  const v1Raw = await (await env.SITE.get("current")).text();
  const v1 = parseCurrent(v1Raw).version;
  const [ep1Path, ep2Path] = [...(await (await get("/")).text()).matchAll(/href="(episodes\/[^"]+)"/g)].slice(1).map(m => m[1]);

  xml = twoFeed("V2");
  expect((await publish()).status).toBe(200);
  await configure(stub, { hiddenEpisodes: [ep2Path] });
  xml = twoFeed("V3");
  await tick();
  expect(await env.SITE.get(`${v1}/manifest.json`)).toBeNull();
  expect(await env.SITE.get(`${v1}/index.html`)).toBeNull();

  const bucket = Object.getPrototypeOf(env.SITE);
  const origGet = bucket.get;
  let currentReads = 0;
  vi.spyOn(bucket, "get").mockImplementation(function (key) {
    if (key === "current" && currentReads === 0) {
      currentReads++;
      return Promise.resolve({ text: async () => v1Raw });
    }
    return origGet.call(this, key);
  });
  const homeRes = await get("/");
  expect(homeRes.status).toBe(200);
  expect(await homeRes.text()).toContain("V3");

  currentReads = 0;
  const hiddenRes = await get("/" + ep2Path);
  expect(hiddenRes.status).toBe(404);
  expect((await head("/" + ep2Path)).status).toBe(404);
  expect((await get("/" + ep1Path)).status).toBe(200);
});

it("移行後に公開対象だけで旧形式を再構成して切り戻しでき、非公開回が再露出せず過去回が残る", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const firstFeed = `<rss><channel><title>番組</title>
    <item><guid>past</guid><title>掲載外になる過去回</title><enclosure url="https://audio.example.com/past.mp3"/></item>
    <item><guid>secret</guid><title>非公開にする回</title><enclosure url="https://audio.example.com/secret.mp3"/></item>
  </channel></rss>`;
  const secondFeed = `<rss><channel><title>番組</title>
    <item><guid>latest</guid><title>最新回</title><enclosure url="https://audio.example.com/latest.mp3"/></item>
  </channel></rss>`;
  let xml = firstFeed;
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));

  const legacyV0 = "11111111-1111-4111-8111-111111111111";
  await env.SITE.put("current", legacyV0);
  await env.SITE.put(`${legacyV0}/index.html`, "<h1>legacy</h1>");
  await env.SITE.put(`${legacyV0}/style.css`, "body{}");

  await tick();
  const initialLinks = [...(await (await get("/")).text()).matchAll(/href="(episodes\/[^"]+)"/g)].slice(1).map(m => m[1]);
  const [pastPath, secretPath] = initialLinks;

  xml = secondFeed;
  await configure(stub, { hiddenEpisodes: [secretPath] });
  await tick();
  const latestPath = (await (await get("/")).text()).match(/href="(episodes\/[^"]+)"/)[1];
  expect((await get("/" + secretPath)).status).toBe(404);
  expect((await get("/" + pastPath)).status).toBe(200);
  expect((await get("/" + latestPath)).status).toBe(200);

  const beforeCurrent = await (await env.SITE.get("current")).text();
  const parsedBefore = parseCurrent(beforeCurrent);
  expect(parsedBefore.format).toBe(2);
  const manifest = JSON.parse(await (await env.SITE.get(`${parsedBefore.version}/manifest.json`)).text());
  expect(Object.hasOwn(manifest.files, secretPath)).toBe(false);

  const rollbackVersion = crypto.randomUUID();
  const copied = new Map();
  for (const [path, index] of Object.entries(manifest.files)) {
    const sourceKey = `${manifest.versions[index]}/${path}`;
    const body = await (await env.SITE.get(sourceKey)).text();
    await env.SITE.put(`${rollbackVersion}/${path}`, body);
    copied.set(path, body);
  }
  for (const [path, expectedBody] of copied) {
    expect(await (await env.SITE.get(`${rollbackVersion}/${path}`)).text()).toBe(expectedBody);
  }
  expect(await env.SITE.get(`${rollbackVersion}/${secretPath}`)).toBeNull();

  await runInDurableObject(stub, async (_, { storage }) => {
    await storage.deleteAlarm();
    storage.sql.exec("DROP TABLE IF EXISTS publication");
    storage.sql.exec("DELETE FROM versions");
    storage.sql.exec("DELETE FROM published_files");
  });
  await env.SITE.put("current", rollbackVersion);

  expect(parseCurrent(await (await env.SITE.get("current")).text())).toEqual({ format: 1, version: rollbackVersion });
  expect((await get("/" + secretPath)).status).toBe(404);
  expect((await head("/" + secretPath)).status).toBe(404);
  expect(await (await get("/")).text()).toBe(copied.get("index.html"));
  expect(await (await get("/" + pastPath)).text()).toBe(copied.get(pastPath));
  expect(await (await get("/" + latestPath)).text()).toBe(copied.get(latestPath));
  expect(await (await get("/style.css")).text()).toBe(copied.get("style.css"));
  expect(await query(stub, "SELECT count(*) AS n FROM episodes")).toEqual([{ n: 3 }]);
});

function linkedFeed(href) {
  return feed("今回").replace("</item>", `<description><![CDATA[<a href="${href}">参考資料</a>]]></description></item>`)
    .replace("</channel>", "<item><guid>past</guid><title>過去回</title><description>資料 https://example.org/past</description></item></channel>");
}

it("旧解析形式の移行失敗時は旧版を保ち、再取得成功後は掲載外の本文もリンク化して条件付き取得に戻す", async () => {
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => new AbortController().signal);
  const stub = bindings.PUBLISHER.getByName("show");
  const xml = linkedFeed("https://example.org/new");
  const [current, past] = (await parseFeed(xml)).episodes;
  const headers = { ETag: '"v1"' };
  const request = vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(xml.replace(/<a .*?>参考資料<\/a>/, "参考資料"), { headers }))
    .mockImplementationOnce(async () => new Response("invalid"))
    .mockImplementationOnce(async () => new Response(xml.replace(/<item><guid>past.*?<\/item>/, ""), { headers }))
    .mockImplementationOnce(async () => new Response(null, { status: 304 }));
  await runInDurableObject(stub, publisher => { publisher.format = 1; });
  expect(await stub.publish(false)).toBe(200);
  await query(stub, "UPDATE feed SET validators = ?", JSON.stringify({ url: env.RSS_URL, etag: headers.ETag }));
  await evictDurableObject(stub);
  const before = await (await get("/" + current.path)).text();
  expect(before).not.toContain("example.org/new");
  expect(await stub.publish(false)).toBe(502);
  expect(await (await get("/" + current.path)).text()).toBe(before);
  expect(await stub.publish(false)).toBe(200);
  for (const [, { headers }] of request.mock.calls.slice(1)) {
    expect(headers.has("If-None-Match")).toBe(false);
    expect(headers.has("If-Modified-Since")).toBe(false);
  }
  expect(await (await get("/" + current.path)).text()).toContain('<a href="https://example.org/new">参考資料</a>');
  expect(await (await get("/" + past.path)).text()).toContain('資料 <a href="https://example.org/past">https://example.org/past</a>');
  expect(await stub.publish(false)).toBe(204);
  expect(request.mock.calls[3][1].headers.get("If-None-Match")).toBe(headers.ETag);
});

it("宛先だけの変更は同じパスの対象回だけを再生成する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const xml = linkedFeed("https://example.org/new");
  const [episode] = (await parseFeed(xml)).episodes;
  vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(xml.replace("/new", "/old")))
    .mockImplementationOnce(async () => new Response(xml));
  expect(await stub.publish(false)).toBe(200);
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");
  expect(await stub.publish(false)).toBe(200);
  expect(put.mock.calls.map(([key]) => key.replace(/^[^/]+\//, ""))).toEqual([episode.path, "manifest.json", "current"]);
  expect(await (await get("/" + episode.path)).text()).toContain('<a href="https://example.org/new">参考資料</a>');
});

it("旧解析形式で中断した公開は保存済みの本文だけで再開せず RSS を再取得する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const xml = linkedFeed("https://example.org/new");
  const request = vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(xml.replace(/<a .*?>参考資料<\/a>/, "参考資料")))
    .mockImplementationOnce(async () => new Response(xml));
  vi.spyOn(Object.getPrototypeOf(env.SITE), "put").mockRejectedValueOnce(new Error("failed"));
  expect(await stub.publish(false)).toBe(502);
  await query(stub, "UPDATE publication SET format = 1");
  await query(stub, "UPDATE feed SET validators = ?", JSON.stringify({ url: env.RSS_URL, etag: '"old"' }));
  expect(await stub.publish(false)).toBe(200);
  expect(request).toHaveBeenCalledTimes(2);
  const [episode] = (await parseFeed(xml)).episodes;
  expect(await (await get("/" + episode.path)).text()).toContain('<a href="https://example.org/new">参考資料</a>');
});
