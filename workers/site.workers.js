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
  const path = "/" + (await (await get("/")).text()).match(/href="([0-9a-f]{12}\.html)"/)[1];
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
  const path = "/" + (await (await get("/")).text()).match(/href="([0-9a-f]{12}\.html)"/)[1];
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
  const path = "/" + (await (await get("/")).text()).match(/href="([0-9a-f]{12}\.html)"/)[1];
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
  const path = "/" + html.match(/href="([0-9a-f]{12}\.html)"/)[1];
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

it("認証失敗とトークン未設定では no-store を返し、公開処理と RSS 取得を呼ばない", async () => {
  const getPublisher = vi.spyOn(bindings.PUBLISHER, "getByName");
  const request = vi.spyOn(globalThis, "fetch");
  const { PUBLISH_TOKEN: _, ...withoutToken } = bindings;
  for (const [response, status] of [
    [await publish(""), 401],
    [await publish("Bearer local-tesz"), 401],
    [await publish("Bearer undefined", withoutToken), 503],
    [await publish("Bearer ", { ...bindings, PUBLISH_TOKEN: "" }), 503],
  ]) {
    expect(response.status).toBe(status);
    expect(response.headers.get("cache-control")).toBe("no-store");
  }
  expect(getPublisher).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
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
    if (/\/episodes\//.test(key) || /\/[0-9a-f]{12}\.html$/.test(key)) throw new Error("write failed");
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
  await query(stub, "DROP TABLE IF EXISTS schema_version");
  await query(stub, "DROP TABLE publication");
  await query(stub, "DELETE FROM versions");
  await query(stub, "DELETE FROM published_files");
  await query(stub, "UPDATE feed SET pending = 1");
  await evictDurableObject(stub);
  vi.spyOn(Object.getPrototypeOf(env.SITE), "put").mockRejectedValueOnce(new Error());
  expect(await stub.publish(false)).toBe(502);
  expect(await query(stub, "SELECT phase, position, total FROM publication")).toEqual([
    { phase: "lists", position: 0, total: 2 },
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
  const path = (await (await get("/")).text()).match(/href="([0-9a-f]{12}\.html)"/)[1];
  xml = synthetic(count - 1);
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");
  const saved = () => put.mock.calls.map(([key]) => key.split("/").slice(1).join("/")).filter(k => /^[0-9a-f]{12}\.html$/.test(k));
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
  expect([...home.matchAll(/href="([0-9a-f]{12}\.html)"/g)].slice(1).map(m => m[1])).toEqual(paths);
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
    if (point === "episode" ? (/\/episodes\//.test(key) || /\/[0-9a-f]{12}\.html$/.test(key)) : key === "current") throw new Error();
    return result;
  });
  expect(await stub.publish()).toBe(502);
  expect((await (await get("/")).text()).includes("Episode 0")).toBe(point === "after");
  expect(await query(stub, "SELECT position, phase FROM publication")).toEqual([
    point === "episode" ? { position: 21, phase: "episodes" } : { position: 22, phase: "switch" },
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
  expect(await query(stub, "SELECT position FROM publication")).toEqual([{ position: 41 }]);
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
  const paths = ["/", ...[...home.matchAll(/href="([0-9a-f]{12}\.html)"/g)].slice(1).map(m => "/" + m[1])];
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
  const paths = ["/", "/style.css", "/" + home.match(/href="([0-9a-f]{12}\.html)"/)[1]];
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
  expect(events()[1]).toMatchObject({ stage: "episodes", position: 21, total: 22 });
  expect((await publish()).status).toBe(200);
  expect(events().at(-1)).toMatchObject({ event: "publication_completed", position: 22 });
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
  const pastPath = (await (await get("/")).text()).match(/href="([0-9a-f]{12}\.html)"/)[1];
  await tick();
  const newPath = (await (await get("/")).text()).match(/href="([0-9a-f]{12}\.html)"/)[1];
  expect(newPath).not.toBe(pastPath);

  await configure(stub, { hiddenEpisodes: [await legacyHiddenOf("one")] });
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

  await configure(stub, { hiddenEpisodes: [await legacyHiddenOf("one")] });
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
  const futurePath = `${futureSlug.slice(0, 12)}.html`;
  await configure(stub, { hiddenEpisodes: [`episodes/${futureSlug}.html`] });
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
  const episodePaths = [...initialHome.matchAll(/href="([0-9a-f]{12}\.html)"/g)].slice(1).map(m => m[1]);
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

  await configure(stub, { title: "別名", hiddenEpisodes: [await legacyHiddenOf("episode-00000")] });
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
  expect([...updatedHome.matchAll(/href="([0-9a-f]{12}\.html)"/g)].slice(1)).toHaveLength(20);

  await configure(stub, { hiddenEpisodes: await Promise.all(episodePaths.map((_, index) => legacyHiddenOf(`episode-${String(index).padStart(5, "0")}`))) });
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
  const paths = [...(await (await get("/")).text()).matchAll(/href="([0-9a-f]{12}\.html)"/g)].slice(1).map(m => m[1]);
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

  await configure(stub, { hiddenEpisodes: [await legacyHiddenOf("two")] });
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
    const hiddenPaths = parsed.episodes.filter((episode) => theme.hiddenEpisodes.includes(`id:${episode.key}`)).map(({ path }) => path);
    for (const hiddenPath of hiddenPaths) {
      expect((await get("/" + hiddenPath)).status).toBe(404);
    }
    return parsed;
  };

  put.mockClear();
  await tick();
  const initialShow = await assertMatchesFull(xml);
  const pathById = new Map(initialShow.episodes.map(e => [e.id, e.path]));
  const keyById = new Map(initialShow.episodes.map(e => [e.id, `id:${e.key}`]));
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

  const hiddenCfg = { title: "別名番組", accentColor: "#245abc", hiddenEpisodes: [keyById.get("ep1")] };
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
  const legacyPast = await legacyHiddenOf(pastEpisode.id);
  await env.SITE.put(`${legacyV0}/${legacyPast}`, "<article>旧版の過去回</article>");
  await env.SITE.put(`${legacyInterrupted}/index.html`, "<h1>中断版</h1>");

  await runInDurableObject(stub, (_, { storage }) => {
    const sql = storage.sql;
    sql.exec("DROP TABLE IF EXISTS schema_version");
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
  expect(await (await get("/" + legacyPast)).text()).toBe("<article>旧版の過去回</article>");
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
  const [ep1Path, ep2Path] = [...(await (await get("/")).text()).matchAll(/href="([0-9a-f]{12}\.html)"/g)].slice(1).map(m => m[1]);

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
  const [ep1Path, ep2Path] = [...(await (await get("/")).text()).matchAll(/href="([0-9a-f]{12}\.html)"/g)].slice(1).map(m => m[1]);

  xml = twoFeed("V2");
  expect((await publish()).status).toBe(200);
  await configure(stub, { hiddenEpisodes: [await hiddenKeyOf("ep2")] });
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
  const initialLinks = [...(await (await get("/")).text()).matchAll(/href="([0-9a-f]{12}\.html)"/g)].slice(1).map(m => m[1]);
  const [pastPath, secretPath] = initialLinks;

  xml = secondFeed;
  await configure(stub, { hiddenEpisodes: [await hiddenKeyOf("secret")] });
  await tick();
  const latestPath = (await (await get("/")).text()).match(/href="([0-9a-f]{12}\.html)"/)[1];
  expect((await get("/" + secretPath)).status).toBe(404);
  expect((await get("/" + pastPath)).status).toBe(200);
  expect((await get("/" + latestPath)).status).toBe(200);

  const beforeCurrent = await (await env.SITE.get("current")).text();
  const parsedBefore = parseCurrent(beforeCurrent);
  expect(parsedBefore.format).toBe(2);
  const manifest = JSON.parse(await (await env.SITE.get(`${parsedBefore.version}/manifest.json`)).text());
  expect(Object.hasOwn(manifest.files, secretPath)).toBe(false);

  const rollbackVersion = crypto.randomUUID();
  const pastLegacy = await legacyHiddenOf("past");
  const latestLegacy = await legacyHiddenOf("latest");
  const secretLegacy = await legacyHiddenOf("secret");
  const legacyPaths = new Map([[pastPath, pastLegacy], [latestPath, latestLegacy]]);
  const copied = new Map();
  for (const [path, index] of Object.entries(manifest.files)) {
    const sourceKey = `${manifest.versions[index]}/${path}`;
    const legacyPath = legacyPaths.get(path) ?? path;
    let body = await (await env.SITE.get(sourceKey)).text();
    if (path === "index.html") {
      for (const [current, legacy] of legacyPaths) body = body.replaceAll(current, legacy);
    } else if (legacyPaths.has(path)) {
      body = body.replaceAll('href="style.css"', 'href="../style.css"').replaceAll('href="index.html"', 'href="../index.html"');
    }
    await env.SITE.put(`${rollbackVersion}/${legacyPath}`, body);
    copied.set(legacyPath, body);
  }
  for (const [path, expectedBody] of copied) {
    expect(await (await env.SITE.get(`${rollbackVersion}/${path}`)).text()).toBe(expectedBody);
  }
  expect(await env.SITE.get(`${rollbackVersion}/${secretLegacy}`)).toBeNull();

  await runInDurableObject(stub, async (_, { storage }) => {
    await storage.deleteAlarm();
    storage.sql.exec("DROP TABLE IF EXISTS publication");
    storage.sql.exec("DELETE FROM versions");
    storage.sql.exec("DELETE FROM published_files");
  });
  await env.SITE.put("current", rollbackVersion);

  expect(parseCurrent(await (await env.SITE.get("current")).text())).toEqual({ format: 1, version: rollbackVersion });
  expect((await get("/" + secretLegacy)).status).toBe(404);
  expect((await head("/" + secretLegacy)).status).toBe(404);
  expect(await (await get("/")).text()).toBe(copied.get("index.html"));
  expect(await (await get("/" + pastLegacy)).text()).toBe(copied.get(pastLegacy));
  expect(await (await get("/" + latestLegacy)).text()).toBe(copied.get(latestLegacy));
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

function buildDatedFeed({
  title = "番組",
  description = "",
  lastBuildDate = null,
  items = [{ id: "one", title: "初回", description: "", audio: "https://audio.example.com/one.mp3", pubDate: "" }],
} = {}) {
  const buildTag = lastBuildDate !== null ? `<lastBuildDate>${lastBuildDate}</lastBuildDate>` : "";
  const descTag = description ? `<description>${description}</description>` : "";
  const entries = items.map((entry) => {
    const itemDesc = entry.description ? `<description><![CDATA[${entry.description}]]></description>` : "";
    const itemDate = entry.pubDate ? `<pubDate>${entry.pubDate}</pubDate>` : "";
    const enclosure = entry.audio ? `<enclosure url="${entry.audio}"/>` : "";
    return `<item><guid>${entry.id}</guid><title>${entry.title}</title>${itemDesc}${itemDate}${enclosure}</item>`;
  }).join("");
  return `<rss version="2.0"><channel><title>${title}</title>${descTag}${buildTag}${entries}</channel></rss>`;
}

it("URL ごとの比較基準を保持し、旧データ・304・移転・日時だけの更新・無効日時を正しく扱う", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const t0 = "Thu, 01 Jan 2026 00:00:00 GMT";
  const t1 = "Thu, 01 Jan 2026 01:00:00 GMT";
  const t2 = "Thu, 01 Jan 2026 02:00:00 GMT";
  const t3 = "Thu, 01 Jan 2026 03:00:00 GMT";
  const futureDate = new Date(Date.now() + 16 * 60 * 1000).toUTCString();

  let responder = () => new Response(buildDatedFeed(), { headers: { ETag: '"v0"' } });
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => responder());
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");

  expect(await stub.publish(false)).toBe(200);
  await query(
    stub,
    "UPDATE feed SET validators = ?",
    JSON.stringify({ url: env.RSS_URL, etag: '"v0"', modified: null, parserVersion: 5 })
  );

  responder = () => new Response(null, { status: 304 });
  put.mockClear();
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();
  expect(JSON.parse((await query(stub, "SELECT validators FROM feed WHERE id = 1"))[0].validators)).toEqual({
    url: env.RSS_URL,
    etag: '"v0"',
    modified: null,
    parserVersion: 5,
  });

  responder = () => new Response(buildDatedFeed({ lastBuildDate: t1 }), { headers: { ETag: '"v1"' } });
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();
  expect(JSON.parse((await query(stub, "SELECT validators FROM feed WHERE id = 1"))[0].validators).lastBuildDate).toBe(Date.parse(t1));

  responder = () => new Response(buildDatedFeed({ lastBuildDate: t3 }), { headers: { ETag: '"v3"' } });
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();
  expect(JSON.parse((await query(stub, "SELECT validators FROM feed WHERE id = 1"))[0].validators).lastBuildDate).toBe(Date.parse(t3));

  responder = () => new Response(
    buildDatedFeed({
      lastBuildDate: t2,
      items: [{ id: "one", title: "中間の旧版", audio: "https://audio.example.com/one.mp3" }],
    }),
    { headers: { ETag: '"v2"' } }
  );
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();
  expect(await (await get("/")).text()).toContain("初回");
  expect(await (await get("/")).text()).not.toContain("中間の旧版");
  expect(JSON.parse((await query(stub, "SELECT validators FROM feed WHERE id = 1"))[0].validators)).toMatchObject({
    etag: '"v3"',
    lastBuildDate: Date.parse(t3),
  });

  for (const [tag, label, invalidDate] of [
    ["missing", "欠落更新", null],
    ["invalid", "不正日時更新", "not-a-date"],
    ["future", "未来日時更新", futureDate],
  ]) {
    responder = () => new Response(
      buildDatedFeed({
        lastBuildDate: invalidDate,
        items: [{ id: "one", title: label, audio: "https://audio.example.com/one.mp3" }],
      }),
      { headers: { ETag: `"${tag}"` } }
    );
    expect(await stub.publish(false)).toBe(200);
    expect(await (await get("/")).text()).toContain(label);
    expect(JSON.parse((await query(stub, "SELECT validators FROM feed WHERE id = 1"))[0].validators).lastBuildDate).toBe(Date.parse(t3));
  }

  responder = () => new Response(
    buildDatedFeed({
      lastBuildDate: t2,
      items: [{ id: "one", title: "無効日時後の旧版", audio: "https://audio.example.com/one.mp3" }],
    }),
    { headers: { ETag: '"stale-after-invalid"' } }
  );
  put.mockClear();
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();
  expect(await (await get("/")).text()).toContain("未来日時更新");

  const movedUrl1 = "https://example.org/moved-1.xml";
  await runInDurableObject(stub, (publisher) => { publisher.url = movedUrl1; });
  responder = () => new Response(null, { status: 500 });
  expect(await stub.publish(false)).toBe(502);
  expect(JSON.parse((await query(stub, "SELECT validators FROM feed WHERE id = 1"))[0].validators)).toMatchObject({
    url: env.RSS_URL,
    lastBuildDate: Date.parse(t3),
  });

  responder = () => new Response(
    buildDatedFeed({
      lastBuildDate: t0,
      items: [{ id: "one", title: "移転先1", audio: "https://audio.example.com/one.mp3" }],
    }),
    { headers: { ETag: '"m1"' } }
  );
  expect(await stub.publish(false)).toBe(200);
  expect(request.mock.calls.at(-1)[0]).toBe(movedUrl1);
  expect(request.mock.calls.at(-1)[1].headers.has("If-None-Match")).toBe(false);
  expect(await (await get("/")).text()).toContain("移転先1");
  expect(JSON.parse((await query(stub, "SELECT validators FROM feed WHERE id = 1"))[0].validators)).toMatchObject({
    url: movedUrl1,
    etag: '"m1"',
    lastBuildDate: Date.parse(t0),
  });

  const movedUrl2 = "https://example.org/moved-2.xml";
  await runInDurableObject(stub, (publisher) => { publisher.url = movedUrl2; });
  responder = () => new Response(
    buildDatedFeed({
      lastBuildDate: null,
      items: [{ id: "one", title: "移転先2", audio: "https://audio.example.com/one.mp3" }],
    }),
    { headers: { ETag: '"m2"' } }
  );
  expect(await stub.publish(false)).toBe(200);
  const moved2Validators = JSON.parse((await query(stub, "SELECT validators FROM feed WHERE id = 1"))[0].validators);
  expect(moved2Validators.url).toBe(movedUrl2);
  expect("lastBuildDate" in moved2Validators).toBe(false);
});

it("合成 RSS で 36→37→36→37 件を再現し、古い 36 件を手動・定期とも除外して先頭リンクと取得条件を維持する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const t36 = "Thu, 01 Jan 2026 07:15:00 GMT";
  const t37 = "Thu, 01 Jan 2026 07:30:00 GMT";
  const newerHttpModified = "Fri, 02 Jan 2026 00:00:00 GMT";
  const numberedFeed = (count, lastBuildDate) => buildDatedFeed({
    title: "OTF Synthetic",
    lastBuildDate,
    items: Array.from({ length: count }, (_, index) => {
      const number = count - index;
      return {
        id: `ep-${number}`,
        title: `第${number}回`,
        description: `概要${number}`,
        audio: `https://audio.example.com/${number}.mp3`,
      };
    }),
  });

  let responder = () => new Response(numberedFeed(36, t36), { headers: { ETag: 'W/"36"' } });
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => responder());
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");

  await tick();
  while (await runDurableObjectAlarm(stub)) {}
  const home36 = await (await get("/")).text();
  const list36 = [...home36.matchAll(/href="([0-9a-f]{12}\.html)"/g)];
  expect(list36).toHaveLength(37);
  expect(list36[0][1]).toBe(list36[1][1]);

  responder = () => new Response(numberedFeed(37, t37), { headers: { ETag: 'W/"37"' } });
  await tick();
  while (await runDurableObjectAlarm(stub)) {}
  const home37 = await (await get("/")).text();
  const list37 = [...home37.matchAll(/href="([0-9a-f]{12}\.html)"/g)].map((match) => match[1]);
  expect(list37).toHaveLength(38);
  const ep37Path = list37[1];
  expect(list37[0]).toBe(ep37Path);
  expect(ep37Path).not.toBe(list36[1][1]);
  expect(await (await get("/" + ep37Path)).text()).toContain("第37回");
  const current37 = await (await env.SITE.get("current")).text();

  responder = () => new Response(
    numberedFeed(36, t36),
    { headers: { ETag: 'W/"36"', "Last-Modified": newerHttpModified } }
  );
  put.mockClear();
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();
  expect(await (await env.SITE.get("current")).text()).toBe(current37);
  expect(await (await get("/")).text()).toBe(home37);

  expect((await publish()).status).toBe(200);
  expect(put).not.toHaveBeenCalled();
  expect(await (await env.SITE.get("current")).text()).toBe(current37);
  expect(await (await get("/")).text()).toBe(home37);

  responder = () => new Response(numberedFeed(37, t37), { headers: { ETag: 'W/"37"' } });
  expect(await stub.publish(false)).toBe(204);
  expect(request.mock.calls.at(-1)[1].headers.get("If-None-Match")).toBe('W/"37"');
  expect(put).not.toHaveBeenCalled();
  expect(await (await env.SITE.get("current")).text()).toBe(current37);
  expect(await (await get("/" + ep37Path)).text()).toContain("第37回");
});

it("A→C→B→A→C→D の順で取得しても B・A を無視して C を維持し、C の再取得で書き直さず D を取り込む", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const tA = "Thu, 01 Jan 2026 01:00:00 GMT";
  const tB = "Thu, 01 Jan 2026 02:00:00 GMT";
  const tC = "Thu, 01 Jan 2026 03:00:00 GMT";
  const tD = "Thu, 01 Jan 2026 04:00:00 GMT";
  const newerOtherDate = "Fri, 02 Jan 2026 00:00:00 GMT";

  const feedA = buildDatedFeed({
    title: "番組A",
    description: "紹介A",
    lastBuildDate: tA,
    items: [{ id: "ep1", title: "回1A", description: "本文1A", audio: "https://audio.example.com/1a.mp3" }],
  });
  const feedB = buildDatedFeed({
    title: "番組B",
    description: "紹介B",
    lastBuildDate: tB,
    items: [
      { id: "ep2", title: "回2B", description: "本文2B", audio: "https://audio.example.com/2b.mp3", pubDate: newerOtherDate },
      { id: "ep1", title: "回1B", description: "本文1B", audio: "https://audio.example.com/1b.mp3", pubDate: newerOtherDate },
    ],
  });
  const feedC = buildDatedFeed({
    title: "番組C",
    description: "紹介C",
    lastBuildDate: tC,
    items: [
      { id: "ep3", title: "回3C", description: "本文3C", audio: "https://audio.example.com/3c.mp3" },
      { id: "ep2", title: "回2C", description: "本文2C", audio: "https://audio.example.com/2c.mp3" },
      { id: "ep1", title: "回1C", description: "本文1C", audio: "https://audio.example.com/1c.mp3" },
    ],
  });
  const feedD = buildDatedFeed({
    title: "番組D",
    description: "紹介D",
    lastBuildDate: tD,
    items: [
      { id: "ep4", title: "回4D", description: "本文4D", audio: "https://audio.example.com/4d.mp3" },
      { id: "ep3", title: "回3C", description: "本文3C", audio: "https://audio.example.com/3c.mp3" },
      { id: "ep2", title: "回2C", description: "本文2C", audio: "https://audio.example.com/2c.mp3" },
      { id: "ep1", title: "回1C", description: "本文1C", audio: "https://audio.example.com/1c.mp3" },
    ],
  });

  const parsedC = await parseFeed(feedC);
  const parsedD = await parseFeed(feedD);
  const [ep3Path, ep2Path, ep1Path] = parsedC.episodes.map((episode) => episode.path);
  const ep4Path = parsedD.episodes[0].path;

  let responder = () => new Response(feedA, { headers: { ETag: '"a"', "Last-Modified": tA } });
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => responder());
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");

  expect(await stub.publish(false)).toBe(200);

  responder = () => new Response(feedC, { headers: { ETag: '"c"', "Last-Modified": tC } });
  expect(await stub.publish(false)).toBe(200);
  const versionC = await (await env.SITE.get("current")).text();
  const homeC = await (await get("/")).text();
  expect(homeC).toContain("<h1>番組C</h1>");
  expect(homeC).toContain("紹介C");
  expect(homeC).toMatch(new RegExp(`class="listen" href="${ep3Path}"`));
  expect([...homeC.matchAll(/href="([0-9a-f]{12}\.html)"/g)].slice(1).map((m) => m[1])).toEqual([ep3Path, ep2Path, ep1Path]);

  put.mockClear();
  responder = () => new Response(feedB, { headers: { ETag: '"b"', "Last-Modified": newerOtherDate } });
  expect(await stub.publish(false)).toBe(204);
  expect((await publish()).status).toBe(200);
  expect(put).not.toHaveBeenCalled();

  responder = () => new Response(feedA, { headers: { ETag: '"a"', "Last-Modified": tA } });
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();

  expect(await (await env.SITE.get("current")).text()).toBe(versionC);
  expect(await (await get("/")).text()).toBe(homeC);
  expect(await (await get("/" + ep3Path)).text()).toContain("本文3C");
  expect(await (await get("/" + ep2Path)).text()).toContain("本文2C");
  expect(await (await get("/" + ep1Path)).text()).toContain("本文1C");

  responder = () => new Response(feedC, { headers: { ETag: '"c"', "Last-Modified": tC } });
  expect(await stub.publish(false)).toBe(204);
  expect(request.mock.calls.at(-1)[1].headers.get("If-None-Match")).toBe('"c"');
  expect(put).not.toHaveBeenCalled();
  expect(await (await env.SITE.get("current")).text()).toBe(versionC);

  responder = () => new Response(feedD, { headers: { ETag: '"d"', "Last-Modified": tD } });
  expect(await stub.publish(false)).toBe(200);
  expect(await (await env.SITE.get("current")).text()).not.toBe(versionC);
  const homeD = await (await get("/")).text();
  expect(homeD).toContain("<h1>番組D</h1>");
  expect(homeD).toContain("紹介D");
  expect(homeD).toMatch(new RegExp(`class="listen" href="${ep4Path}"`));
  expect([...homeD.matchAll(/href="([0-9a-f]{12}\.html)"/g)].slice(1).map((m) => m[1])).toEqual([ep4Path, ep3Path, ep2Path, ep1Path]);
  expect(await (await get("/" + ep4Path)).text()).toContain("本文4D");
  expect(JSON.parse((await query(stub, "SELECT validators FROM feed WHERE id = 1"))[0].validators)).toMatchObject({
    etag: '"d"',
    lastBuildDate: Date.parse(tD),
  });
});

it("ETag なしでも古い応答を除外し、時差表記違いの同時刻では修正と並び替えを反映する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const tB = "Thu, 01 Jan 2026 02:00:00 GMT";
  const tCUtc = "Thu, 01 Jan 2026 03:00:00 GMT";
  const tCJst = "Thu, 01 Jan 2026 12:00:00 +0900";
  const tD = "Thu, 01 Jan 2026 04:00:00 GMT";

  const feedC = buildDatedFeed({
    title: "番組C",
    lastBuildDate: tCUtc,
    items: [
      { id: "ep2", title: "第2回", description: "本文2", audio: "https://audio.example.com/2.mp3" },
      { id: "ep1", title: "第1回", description: '<a href="https://example.org/old">参考</a>', audio: "https://audio.example.com/1.mp3" },
    ],
  });
  const feedB = buildDatedFeed({
    title: "番組B",
    lastBuildDate: tB,
    items: [{ id: "ep1", title: "旧第1回", description: "旧本文", audio: "https://audio.example.com/1.mp3" }],
  });
  const feedCSameInstant = buildDatedFeed({
    title: "番組C",
    lastBuildDate: tCJst,
    items: [
      { id: "ep1", title: "第1回", description: '<a href="https://example.org/new">参考</a>', audio: "https://audio.example.com/1.mp3" },
      { id: "ep2", title: "第2回", description: "本文2", audio: "https://audio.example.com/2.mp3" },
    ],
  });
  const feedD = buildDatedFeed({
    title: "番組D",
    lastBuildDate: tD,
    items: [
      { id: "ep3", title: "第3回", description: "本文3", audio: "https://audio.example.com/3.mp3" },
      { id: "ep1", title: "第1回", description: '<a href="https://example.org/new">参考</a>', audio: "https://audio.example.com/1.mp3" },
      { id: "ep2", title: "第2回", description: "本文2", audio: "https://audio.example.com/2.mp3" },
    ],
  });

  const [ep2Path, ep1Path] = (await parseFeed(feedC)).episodes.map((episode) => episode.path);
  const ep2Key = `id:${(await parseFeed(feedC)).episodes[0].key}`;
  let responder = () => new Response(feedC);
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => responder());
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");

  expect(await stub.publish(false)).toBe(200);
  const versionC = await (await env.SITE.get("current")).text();

  put.mockClear();
  responder = () => new Response(feedB);
  expect(await stub.publish(false)).toBe(204);
  expect((await publish()).status).toBe(200);
  expect(put).not.toHaveBeenCalled();
  expect(await (await env.SITE.get("current")).text()).toBe(versionC);
  expect(request.mock.calls.at(-1)[1].headers.has("If-None-Match")).toBe(false);
  expect(request.mock.calls.at(-1)[1].headers.has("If-Modified-Since")).toBe(false);

  responder = () => new Response(feedC);
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();

  responder = () => new Response(feedCSameInstant);
  expect(await stub.publish(false)).toBe(200);
  const homeReordered = await (await get("/")).text();
  expect(homeReordered).toMatch(new RegExp(`class="listen" href="${ep1Path}"`));
  expect([...homeReordered.matchAll(/href="([0-9a-f]{12}\.html)"/g)].slice(1).map((m) => m[1])).toEqual([ep1Path, ep2Path]);
  expect(await (await get("/" + ep1Path)).text()).toContain('<a href="https://example.org/new">参考</a>');

  responder = () => new Response(feedD);
  expect(await stub.publish(false)).toBe(200);
  expect(await (await get("/")).text()).toContain("第3回");
});

it("古い応答を受けても保存済みの内容で外観変更・非公開・公開失敗後の再試行を進める", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const tA = "Thu, 01 Jan 2026 01:00:00 GMT";
  const tB = "Thu, 01 Jan 2026 02:00:00 GMT";
  const tC = "Thu, 01 Jan 2026 03:00:00 GMT";
  const tD = "Thu, 01 Jan 2026 04:00:00 GMT";

  const feedA = buildDatedFeed({
    title: "番組A",
    lastBuildDate: tA,
    items: [{ id: "ep1", title: "第1回A", description: "本文1A", audio: "https://audio.example.com/1a.mp3" }],
  });
  const feedB = buildDatedFeed({
    title: "番組B",
    lastBuildDate: tB,
    items: [{ id: "ep1", title: "第1回B", description: "本文1B", audio: "https://audio.example.com/1b.mp3" }],
  });
  const feedC = buildDatedFeed({
    title: "番組C",
    lastBuildDate: tC,
    items: [
      { id: "ep2", title: "第2回C", description: "本文2C", audio: "https://audio.example.com/2c.mp3" },
      { id: "ep1", title: "第1回C", description: "本文1C", audio: "https://audio.example.com/1c.mp3" },
    ],
  });
  const feedD = buildDatedFeed({
    title: "番組D",
    lastBuildDate: tD,
    items: [
      { id: "ep3", title: "第3回D", description: "本文3D", audio: "https://audio.example.com/3d.mp3" },
      { id: "ep2", title: "第2回C", description: "本文2C", audio: "https://audio.example.com/2c.mp3" },
      { id: "ep1", title: "第1回C", description: "本文1C", audio: "https://audio.example.com/1c.mp3" },
    ],
  });

  const [ep2Path, ep1Path] = (await parseFeed(feedC)).episodes.map((episode) => episode.path);
  const ep2Key = `id:${(await parseFeed(feedC)).episodes[0].key}`;
  let responder = () => new Response(feedA, { headers: { ETag: '"a"' } });
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => responder());

  expect(await stub.publish(false)).toBe(200);
  expect(await (await get("/")).text()).toContain("<h1>番組A</h1>");

  responder = () => new Response(feedC, { headers: { ETag: '"c"' } });
  vi.spyOn(Object.getPrototypeOf(env.SITE), "put").mockRejectedValueOnce(new Error("put failed"));
  expect(await stub.publish(false)).toBe(502);
  expect(await (await get("/")).text()).toContain("<h1>番組A</h1>");
  expect(await query(stub, "SELECT pending FROM feed WHERE id = 1")).toEqual([{ pending: 1 }]);

  await query(stub, "DELETE FROM publication");
  responder = () => new Response(feedB, { headers: { ETag: '"b"' } });
  vi.spyOn(Object.getPrototypeOf(env.SITE), "put").mockRejectedValueOnce(new Error("retry failed"));
  expect(await stub.publish(false)).toBe(502);
  expect(await (await get("/")).text()).toContain("<h1>番組A</h1>");

  await query(stub, "DELETE FROM publication");
  expect(await stub.publish(false)).toBe(200);
  expect(await (await get("/")).text()).toContain("<h1>番組C</h1>");
  expect(await (await get("/" + ep2Path)).text()).toContain("本文2C");
  expect(await (await get("/" + ep1Path)).text()).toContain("本文1C");
  expect(JSON.parse((await query(stub, "SELECT validators FROM feed WHERE id = 1"))[0].validators)).toMatchObject({
    etag: '"c"',
    lastBuildDate: Date.parse(tC),
  });

  await configure(stub, { title: "別名C", accentColor: "#245abc", hiddenEpisodes: [ep2Key] }, "small { color: green; }");
  expect(await stub.publish(false)).toBe(200);
  const styledHome = await (await get("/")).text();
  expect(styledHome).toContain("<h1>別名C</h1>");
  expect(styledHome).not.toContain("番組B");
  expect(styledHome).not.toContain(ep2Path);
  expect(styledHome).toMatch(new RegExp(`class="listen" href="${ep1Path}"`));
  expect((await get("/" + ep2Path)).status).toBe(404);
  expect((await head("/" + ep2Path)).status).toBe(404);
  expect(await (await get("/" + ep1Path)).text()).toContain("本文1C");
  expect(await (await get("/" + ep1Path)).text()).toContain("別名C");
  expect(await (await get("/style.css")).text()).toMatch(/#245abc.*small \{ color: green; \}/s);
  expect(request.mock.calls.at(-1)[1].headers.get("If-None-Match")).toBe('"c"');

  await configure(stub, { title: "別名C", accentColor: "#245abc", hiddenEpisodes: [] }, "small { color: green; }");
  expect(await stub.publish(false)).toBe(200);
  expect((await get("/" + ep2Path)).status).toBe(200);
  expect(await (await get("/")).text()).toMatch(new RegExp(`class="listen" href="${ep2Path}"`));

  responder = () => new Response(feedD, { headers: { ETag: '"d"' } });
  vi.spyOn(Object.getPrototypeOf(env.SITE), "put").mockRejectedValueOnce(new Error("d failed"));
  expect(await stub.publish(false)).toBe(502);
  expect(await (await get("/")).text()).not.toContain("第3回D");
  responder = () => new Response(feedB, { headers: { ETag: '"b"' } });
  expect(await stub.publish(false)).toBe(200);
  expect(await (await get("/")).text()).toContain("第3回D");
});

it("共有情報の描画形式と siteUrl の変更・解除を 304 でも全公開 HTML に反映し、CSS を再利用して非公開回を除外する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const initialXml = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>共有番組</title><description>番組の紹介</description>
    <itunes:image href="https://img.example.com/show.png"/>
    <item><guid>ep-past</guid><title>掲載外回</title><description>過去回の本文</description><enclosure url="https://audio.example.com/past.mp3"/></item>
    <item><guid>ep-hidden</guid><title>非公開回</title><description>非公開の本文</description><enclosure url="https://audio.example.com/hidden.mp3"/></item>
  </channel></rss>`;
  const currentXml = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>共有番組</title><description>番組の紹介</description>
    <itunes:image href="https://img.example.com/show.png"/>
    <item><guid>ep-live</guid><title>掲載中回</title><description>最新回の本文</description><enclosure url="https://audio.example.com/live.mp3"/></item>
  </channel></rss>`;
  const [pastEp, hiddenEp] = (await parseFeed(initialXml)).episodes;
  const [liveEp] = (await parseFeed(currentXml)).episodes;

  let responder = () => new Response(initialXml, { headers: { ETag: '"v1"' } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => responder());
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");
  const publicPuts = () => put.mock.calls
    .map(([key]) => key)
    .filter((key) => key !== "current" && !key.endsWith("/manifest.json"))
    .map((key) => key.slice(key.indexOf("/") + 1))
    .sort();

  await runInDurableObject(stub, (publisher) => { publisher.htmlFormat = 2; });
  await configure(stub, { hiddenEpisodes: [`id:${hiddenEp.key}`] });
  expect(await stub.publish(false)).toBe(200);
  responder = () => new Response(currentXml, { headers: { ETag: '"v2"' } });
  expect(await stub.publish(false)).toBe(200);

  responder = () => new Response(null, { status: 304 });
  await runInDurableObject(stub, (publisher) => { publisher.htmlFormat = 3; });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual(["index.html", liveEp.path, pastEp.path].sort());
  expect((await get("/" + hiddenEp.path)).status).toBe(404);
  expect((await head("/" + hiddenEp.path)).status).toBe(404);
  expect(await (await get("/")).text()).not.toContain('property="og:url"');
  expect(await (await get("/" + pastEp.path)).text()).toContain('property="og:title" content="掲載外回 | 共有番組"');

  put.mockClear();
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();

  await configure(stub, { siteUrl: "https://podcast.example.com/", hiddenEpisodes: [`id:${hiddenEp.key}`] });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual(["index.html", liveEp.path, pastEp.path].sort());
  const home1 = await (await get("/")).text();
  expect(home1).toContain('property="og:url" content="https://podcast.example.com/"');
  expect(home1).toContain(`href="${liveEp.path}"`);
  expect(home1).toContain(`href="${pastEp.path}"`);
  expect(home1).not.toContain(hiddenEp.path);
  expect(await (await get("/" + liveEp.path)).text()).toContain(`property="og:url" content="https://podcast.example.com/${liveEp.path}"`);
  expect(await (await get("/" + pastEp.path)).text()).toContain(`property="og:url" content="https://podcast.example.com/${pastEp.path}"`);
  expect(await (await get("/" + liveEp.path)).text()).toContain('href="index.html"');
  expect((await get("/" + hiddenEp.path)).status).toBe(404);

  put.mockClear();
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();

  await configure(stub, { siteUrl: "https://radio.example.org", hiddenEpisodes: [`id:${hiddenEp.key}`] });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual(["index.html", liveEp.path, pastEp.path].sort());
  expect(await (await get("/")).text()).toContain('property="og:url" content="https://radio.example.org/"');
  expect(await (await get("/" + pastEp.path)).text()).toContain(`property="og:url" content="https://radio.example.org/${pastEp.path}"`);

  await configure(stub, { hiddenEpisodes: [`id:${hiddenEp.key}`] });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual(["index.html", liveEp.path, pastEp.path].sort());
  expect(await (await get("/")).text()).not.toContain('property="og:url"');
  expect(await (await get("/" + liveEp.path)).text()).not.toContain('property="og:url"');
  expect(await (await get("/" + pastEp.path)).text()).not.toContain('property="og:url"');

  const beforeInvalid = await (await env.SITE.get("current")).text();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await configure(stub, { siteUrl: "http://radio.example.org" });
  expect((await publish()).status).toBe(422);
  await expect(tick()).rejects.toThrow("scheduled_publication_failed");
  expect(log).toHaveBeenCalledWith(expect.stringContaining("siteUrl"));
  expect(await (await env.SITE.get("current")).text()).toBe(beforeInvalid);
});

it("分割公開中に siteUrl が変わると旧公開版を保ったまま新設定で一貫した版を完成させる", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const xml = buildDatedFeed({
    title: "分割番組",
    items: Array.from({ length: 25 }, (_, i) => ({
      id: `split-${i + 1}`,
      title: `第${i + 1}回`,
      description: `本文${i + 1}`,
      audio: `https://audio.example.com/${i + 1}.mp3`,
    })),
  });
  const parsed = await parseFeed(xml);
  vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(xml, { headers: { ETag: '"split1"' } }))
    .mockImplementation(async () => new Response(null, { status: 304 }));

  await configure(stub, { siteUrl: "https://first.example.com" });
  await tick();
  while (await runDurableObjectAlarm(stub)) {}
  expect(await (await get("/")).text()).toContain('property="og:url" content="https://first.example.com/"');

  await configure(stub, { siteUrl: "https://second.example.com" });
  const accepted = await stub.publish(false);
  expect(accepted.status).toBe(202);
  expect(await (await get("/")).text()).toContain('property="og:url" content="https://first.example.com/"');

  await configure(stub, { siteUrl: "https://third.example.com" });
  while (await runDurableObjectAlarm(stub)) {}
  expect(await (await get("/")).text()).toContain('property="og:url" content="https://third.example.com/"');
  for (const episode of parsed.episodes) {
    const html = await (await get("/" + episode.path)).text();
    expect(html).toContain(`property="og:url" content="https://third.example.com/${episode.path}"`);
    expect(html).not.toContain("second.example.com");
  }
});

it("各回の画像 URL の追加・変更・削除、番組カバー変更、説明変更、未変更再利用、失敗時旧版維持を差分公開で処理する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const buildImageFeed = ({ cover = null, items }) => {
    const coverTag = cover ? `<itunes:image href="${cover}"/>` : "";
    const entries = items.map(({ id, title, desc, image }) => {
      const imgTag = image ? `<itunes:image href="${image}"/>` : "";
      return `<item><guid>${id}</guid><title>${title}</title><description>${desc}</description>${imgTag}<enclosure url="https://audio.example.com/${id}.mp3"/></item>`;
    }).join("");
    return `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>画像番組</title><description>紹介</description>${coverTag}${entries}</channel></rss>`;
  };
  let state = {
    cover: "https://img.example.com/show-v1.png",
    items: [
      { id: "ep1", title: "第1回", desc: "本文1", image: null },
      { id: "ep2", title: "第2回", desc: "本文2", image: null },
    ],
  };
  let responder = () => new Response(buildImageFeed(state), { headers: { ETag: '"v1"' } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => responder());
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");
  const publicPuts = () => put.mock.calls
    .map(([key]) => key)
    .filter((key) => key !== "current" && !key.endsWith("/manifest.json"))
    .map((key) => key.slice(key.indexOf("/") + 1))
    .sort();

  const [ep1, ep2] = (await parseFeed(buildImageFeed(state))).episodes;
  expect(await stub.publish(false)).toBe(200);
  expect(await (await get("/" + ep1.path)).text()).toContain('property="og:image" content="https://img.example.com/show-v1.png"');

  state = { ...state, items: [{ ...state.items[0], image: "https://img.example.com/ep1-v1.png" }, state.items[1]] };
  responder = () => new Response(buildImageFeed(state), { headers: { ETag: '"v2"' } });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual([ep1.path]);
  const ep1Added = await (await get("/" + ep1.path)).text();
  expect(ep1Added).toContain('property="og:image" content="https://img.example.com/ep1-v1.png"');
  expect(ep1Added).toContain('name="twitter:image" content="https://img.example.com/ep1-v1.png"');
  expect(ep1Added.slice(ep1Added.indexOf("<body>"))).toContain('src="https://img.example.com/show-v1.png"');
  expect(ep1Added.slice(ep1Added.indexOf("<body>"))).not.toContain("ep1-v1.png");

  state = { ...state, items: [{ ...state.items[0], image: "https://img.example.com/ep1-v2.png" }, state.items[1]] };
  responder = () => new Response(buildImageFeed(state), { headers: { ETag: '"v3"' } });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual([ep1.path]);
  expect(await (await get("/" + ep1.path)).text()).toContain('property="og:image" content="https://img.example.com/ep1-v2.png"');

  state = { ...state, items: [state.items[0], { ...state.items[1], desc: "本文2を更新" }] };
  responder = () => new Response(buildImageFeed(state), { headers: { ETag: '"v4"' } });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual([ep2.path]);
  expect(await (await get("/" + ep2.path)).text()).toContain('property="og:description" content="本文2を更新"');

  put.mockClear();
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();
  responder = () => new Response(null, { status: 304 });
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();

  state = { ...state, items: [{ ...state.items[0], image: null }, state.items[1]] };
  responder = () => new Response(buildImageFeed(state), { headers: { ETag: '"v5"' } });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual([ep1.path]);
  expect(await (await get("/" + ep1.path)).text()).toContain('property="og:image" content="https://img.example.com/show-v1.png"');
  const savedEp1 = JSON.parse((await query(stub, "SELECT data FROM episodes WHERE id = 'ep1'"))[0].data);
  expect("image" in savedEp1).toBe(false);

  state = {
    cover: "https://img.example.com/show-v2.png",
    items: [state.items[0], { ...state.items[1], image: "https://img.example.com/ep2-v1.png" }],
  };
  responder = () => new Response(buildImageFeed(state), { headers: { ETag: '"v6"' } });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual(["index.html", ep1.path, ep2.path].sort());
  expect(await (await get("/")).text()).toContain('property="og:image" content="https://img.example.com/show-v2.png"');
  expect(await (await get("/" + ep1.path)).text()).toContain('property="og:image" content="https://img.example.com/show-v2.png"');
  const ep2AfterCover = await (await get("/" + ep2.path)).text();
  expect(ep2AfterCover).toContain('property="og:image" content="https://img.example.com/ep2-v1.png"');
  expect(ep2AfterCover.slice(ep2AfterCover.indexOf("<body>"))).toContain('src="https://img.example.com/show-v2.png"');

  state = { cover: null, items: state.items };
  responder = () => new Response(buildImageFeed(state), { headers: { ETag: '"v7"' } });
  expect(await stub.publish(false)).toBe(200);
  expect(await (await get("/" + ep1.path)).text()).not.toContain('property="og:image"');
  expect(await (await get("/" + ep2.path)).text()).toContain('property="og:image" content="https://img.example.com/ep2-v1.png"');

  state = { cover: null, items: [state.items[0], { ...state.items[1], image: null }] };
  responder = () => new Response(buildImageFeed(state), { headers: { ETag: '"v8"' } });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual([ep2.path]);
  const ep2NoImage = await (await get("/" + ep2.path)).text();
  expect(ep2NoImage).not.toContain('property="og:image"');
  expect(ep2NoImage).not.toContain('name="twitter:image"');

  const beforeFailure = await (await env.SITE.get("current")).text();
  state = { cover: null, items: [{ ...state.items[0], image: "https://img.example.com/ep1-retry.png" }, state.items[1]] };
  responder = () => new Response(buildImageFeed(state), { headers: { ETag: '"v9"' } });
  put.mockRejectedValueOnce(new Error("r2 failed"));
  expect(await stub.publish(false)).toBe(502);
  expect(await (await env.SITE.get("current")).text()).toBe(beforeFailure);
  expect(await (await get("/" + ep1.path)).text()).not.toContain("ep1-retry.png");

  responder = () => new Response(null, { status: 304 });
  expect(await stub.publish(false)).toBe(200);
  expect(await (await get("/" + ep1.path)).text()).toContain('property="og:image" content="https://img.example.com/ep1-retry.png"');
});

it("解析形式の版更新時は無条件再取得し、失敗や古い応答では移行完了にせず、採用後に条件付き取得を再開する", async () => {
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => new AbortController().signal);
  const stub = bindings.PUBLISHER.getByName("show");
  const tB = "Thu, 01 Jan 2026 02:00:00 GMT";
  const tC = "Thu, 01 Jan 2026 03:00:00 GMT";
  const showCover = "https://img.example.com/show.png";
  const epLiveImage = "https://img.example.com/live.png";

  const oldSavedXml = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>移行番組</title><lastBuildDate>${tC}</lastBuildDate>
    <itunes:image href="${showCover}"/>
    <item><guid>live</guid><title>掲載中回C</title><description>本文C</description><enclosure url="https://audio.example.com/live.mp3"/></item>
    <item><guid>past</guid><title>掲載外回</title><description>過去本文</description><enclosure url="https://audio.example.com/past.mp3"/></item>
  </channel></rss>`;
  const staleXml = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>旧番組B</title><lastBuildDate>${tB}</lastBuildDate>
    <itunes:image href="${showCover}"/>
    <item><guid>live</guid><title>旧回B</title><itunes:image href="https://img.example.com/stale.png"/><enclosure url="https://audio.example.com/live.mp3"/></item>
  </channel></rss>`;
  const migratedXml = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>移行番組</title><lastBuildDate>${tC}</lastBuildDate>
    <itunes:image href="${showCover}"/>
    <item><guid>live</guid><title>掲載中回C</title><description>本文C</description><itunes:image href="${epLiveImage}"/><enclosure url="https://audio.example.com/live.mp3"/></item>
  </channel></rss>`;
  const [liveEp, pastEp] = (await parseFeed(oldSavedXml)).episodes;

  let responder = () => new Response(oldSavedXml, { headers: { ETag: '"c"' } });
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => responder());
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");
  const publicPuts = () => put.mock.calls
    .map(([key]) => key)
    .filter((key) => key !== "current" && !key.endsWith("/manifest.json"))
    .map((key) => key.slice(key.indexOf("/") + 1))
    .sort();

  await runInDurableObject(stub, (publisher) => { publisher.htmlFormat = 1; });
  expect(await stub.publish(false)).toBe(200);
  await query(
    stub,
    "UPDATE feed SET validators = ?",
    JSON.stringify({ url: env.RSS_URL, etag: '"c"', modified: null, lastBuildDate: Date.parse(tC), parserVersion: 2 })
  );
  await evictDurableObject(stub);
  const beforeUpgrade = await (await env.SITE.get("current")).text();

  responder = () => new Response(null, { status: 500 });
  expect(await stub.publish(false)).toBe(502);
  expect(request.mock.calls.at(-1)[1].headers.has("If-None-Match")).toBe(false);
  expect(await (await env.SITE.get("current")).text()).toBe(beforeUpgrade);
  expect(JSON.parse((await query(stub, "SELECT validators FROM feed WHERE id = 1"))[0].validators).parserVersion).toBe(2);

  responder = () => new Response(staleXml, { headers: { ETag: '"b"' } });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(request.mock.calls.at(-1)[1].headers.has("If-None-Match")).toBe(false);
  expect(publicPuts()).toEqual(["index.html", liveEp.path, pastEp.path].sort());
  expect(await (await get("/")).text()).toContain("<h1>移行番組</h1>");
  expect(await (await get("/" + liveEp.path)).text()).toContain(`property="og:image" content="${showCover}"`);
  expect(await (await get("/" + liveEp.path)).text()).not.toContain("stale.png");
  expect(JSON.parse((await query(stub, "SELECT validators FROM feed WHERE id = 1"))[0].validators)).toMatchObject({
    etag: '"c"',
    lastBuildDate: Date.parse(tC),
    parserVersion: 2,
  });

  put.mockClear();
  expect(await stub.publish(false)).toBe(204);
  expect(request.mock.calls.at(-1)[1].headers.has("If-None-Match")).toBe(false);
  expect(put).not.toHaveBeenCalled();
  expect(JSON.parse((await query(stub, "SELECT validators FROM feed WHERE id = 1"))[0].validators).parserVersion).toBe(2);

  responder = () => new Response(migratedXml, { headers: { ETag: '"c"' } });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(request.mock.calls.at(-1)[1].headers.has("If-None-Match")).toBe(false);
  expect(publicPuts()).toEqual([liveEp.path]);
  expect(await (await get("/" + liveEp.path)).text()).toContain(`property="og:image" content="${epLiveImage}"`);
  expect(await (await get("/" + pastEp.path)).text()).toContain(`property="og:image" content="${showCover}"`);
  expect(JSON.parse((await query(stub, "SELECT validators FROM feed WHERE id = 1"))[0].validators)).toMatchObject({
    etag: '"c"',
    lastBuildDate: Date.parse(tC),
    parserVersion: 5,
  });

  responder = () => new Response(null, { status: 304 });
  put.mockClear();
  expect(await stub.publish(false)).toBe(204);
  expect(request.mock.calls.at(-1)[1].headers.get("If-None-Match")).toBe('"c"');
  expect(put).not.toHaveBeenCalled();
});

it("掲載外になった回の個別画像を保持し、設定変更や番組カバー変更後も共有画像に使い続ける", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const coverV1 = "https://img.example.com/cover-v1.png";
  const coverV2 = "https://img.example.com/cover-v2.png";
  const pastImage = "https://img.example.com/past-ep.png";
  const xml1 = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>過去画像番組</title><itunes:image href="${coverV1}"/>
    <item><guid>past</guid><title>過去回</title><itunes:image href="${pastImage}"/><enclosure url="https://audio.example.com/past.mp3"/></item>
  </channel></rss>`;
  const xml2 = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>過去画像番組</title><itunes:image href="${coverV2}"/>
    <item><guid>latest</guid><title>最新回</title><enclosure url="https://audio.example.com/latest.mp3"/></item>
  </channel></rss>`;
  const [pastEp] = (await parseFeed(xml1)).episodes;
  const [latestEp] = (await parseFeed(xml2)).episodes;

  let responder = () => new Response(xml1, { headers: { ETag: '"1"' } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => responder());
  expect(await stub.publish(false)).toBe(200);
  expect(await (await get("/" + pastEp.path)).text()).toContain(`property="og:image" content="${pastImage}"`);

  responder = () => new Response(xml2, { headers: { ETag: '"2"' } });
  expect(await stub.publish(false)).toBe(200);
  const pastAfterCover = await (await get("/" + pastEp.path)).text();
  expect(pastAfterCover).toContain(`property="og:image" content="${pastImage}"`);
  expect(pastAfterCover).toContain(`name="twitter:image" content="${pastImage}"`);
  expect(pastAfterCover.slice(pastAfterCover.indexOf("<body>"))).toContain(`src="${coverV2}"`);
  expect(await (await get("/" + latestEp.path)).text()).toContain(`property="og:image" content="${coverV2}"`);

  responder = () => new Response(null, { status: 304 });
  await configure(stub, { siteUrl: "https://archive.example.com" });
  expect(await stub.publish(false)).toBe(200);
  const pastAfterUrl = await (await get("/" + pastEp.path)).text();
  expect(pastAfterUrl).toContain(`property="og:image" content="${pastImage}"`);
  expect(pastAfterUrl).toContain(`property="og:url" content="https://archive.example.com/${pastEp.path}"`);
});

it("旧解析形式と旧描画形式で中断した公開は保存済みだけで再開せず無条件に RSS を再取得する", async () => {
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => new AbortController().signal);
  const stub = bindings.PUBLISHER.getByName("show");
  const epImg = "https://img.example.com/resumed.png";
  const xmlWithoutImg = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>中断番組</title>
    <item><guid>ep1</guid><title>第1回</title><enclosure url="https://audio.example.com/1.mp3"/></item>
  </channel></rss>`;
  const xmlWithImg = xmlWithoutImg.replace("</item>", `<itunes:image href="${epImg}"/></item>`);
  const [ep1] = (await parseFeed(xmlWithImg)).episodes;
  const request = vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(xmlWithoutImg, { headers: { ETag: '"old"' } }))
    .mockImplementationOnce(async () => new Response(xmlWithImg, { headers: { ETag: '"old"' } }));
  await runInDurableObject(stub, (publisher) => { publisher.htmlFormat = 1; });
  vi.spyOn(Object.getPrototypeOf(env.SITE), "put").mockRejectedValueOnce(new Error("failed"));
  expect(await stub.publish(false)).toBe(502);
  await query(stub, "UPDATE feed SET validators = ?", JSON.stringify({ url: env.RSS_URL, etag: '"old"', parserVersion: 2 }));
  await evictDurableObject(stub);
  expect(await stub.publish(false)).toBe(200);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1][1].headers.has("If-None-Match")).toBe(false);
  expect(await (await get("/" + ep1.path)).text()).toContain(`property="og:image" content="${epImg}"`);
});

it("RSS が 304 の定期更新で podcastLabel の変更・非表示・設定解除時にトップだけを再生成し、同じ表示は再利用し、不正値は公開版を維持する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const xml = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>ラベル番組</title><description>番組の紹介</description>
    <itunes:image href="https://img.example.com/show.png"/>
    <item><guid>ep-1</guid><title>第1回</title><description>本文1</description><enclosure url="https://audio.example.com/1.mp3"/></item>
    <item><guid>ep-2</guid><title>第2回</title><description>本文2</description><enclosure url="https://audio.example.com/2.mp3"/></item>
  </channel></rss>`;
  const [ep1, ep2] = (await parseFeed(xml)).episodes;
  let responder = () => new Response(xml, { headers: { ETag: '"label-v1"' } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => responder());
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");
  const publicPuts = () => put.mock.calls
    .map(([key]) => key)
    .filter((key) => key !== "current" && !key.endsWith("/manifest.json"))
    .map((key) => key.slice(key.indexOf("/") + 1))
    .sort();

  const base = { title: "表示ラベル番組", siteUrl: "https://podcast.example.com" };
  await configure(stub, base);
  expect(await stub.publish(false)).toBe(200);
  const initialHome = await (await get("/")).text();
  const initialCss = await (await get("/style.css")).text();
  const initialEp1 = await (await get("/" + ep1.path)).text();
  const initialEp2 = await (await get("/" + ep2.path)).text();
  expect(initialHome).toContain("<small>PODCAST</small>");

  responder = () => new Response(null, { status: 304 });
  const initialCurrent = await (await env.SITE.get("current")).text();
  await configure(stub, { ...base, podcastLabel: "PODCAST" });
  put.mockClear();
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();
  expect(await (await env.SITE.get("current")).text()).toBe(initialCurrent);

  await configure(stub, { ...base, podcastLabel: "  PODCAST  " });
  put.mockClear();
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();
  expect(await (await env.SITE.get("current")).text()).toBe(initialCurrent);

  await configure(stub, { ...base, podcastLabel: "  Radio & <音声>  " });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual(["index.html"]);
  const customHome = await (await get("/")).text();
  expect(customHome).toContain("<small>Radio &amp; &lt;音声&gt;</small>");
  expect(customHome).not.toContain("<音声>");
  expect(customHome.replace("<small>Radio &amp; &lt;音声&gt;</small>", "<small>PODCAST</small>")).toBe(initialHome);
  expect(await (await get("/style.css")).text()).toBe(initialCss);
  expect(await (await get("/" + ep1.path)).text()).toBe(initialEp1);
  expect(await (await get("/" + ep2.path)).text()).toBe(initialEp2);

  const customCurrent = await (await env.SITE.get("current")).text();
  await configure(stub, { ...base, podcastLabel: "Radio & <音声>" });
  put.mockClear();
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();
  expect(await (await env.SITE.get("current")).text()).toBe(customCurrent);

  await configure(stub, { ...base, podcastLabel: "" });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual(["index.html"]);
  const hiddenHome = await (await get("/")).text();
  expect(hiddenHome).not.toMatch(/<small[\s>]|<\/small>/);
  expect(hiddenHome).toBe(initialHome.replace("<small>PODCAST</small>", ""));
  expect(await (await get("/style.css")).text()).toBe(initialCss);
  expect(await (await get("/" + ep1.path)).text()).toBe(initialEp1);
  expect(await (await get("/" + ep2.path)).text()).toBe(initialEp2);

  const hiddenCurrent = await (await env.SITE.get("current")).text();
  await configure(stub, { ...base, podcastLabel: "   " });
  put.mockClear();
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();
  expect(await (await env.SITE.get("current")).text()).toBe(hiddenCurrent);

  await configure(stub, base);
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual(["index.html"]);
  expect(await (await get("/")).text()).toBe(initialHome);

  const beforeInvalid = await (await env.SITE.get("current")).text();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  for (const invalid of [null, true, false, 123, ["Radio"], { text: "Radio" }]) {
    await configure(stub, { ...base, podcastLabel: invalid });
    put.mockClear();
    log.mockClear();
    expect((await publish()).status).toBe(422);
    await expect(tick()).rejects.toThrow("scheduled_publication_failed");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("podcastLabel"));
    expect(put).not.toHaveBeenCalled();
    expect(await (await env.SITE.get("current")).text()).toBe(beforeInvalid);
  }
  expect(await (await get("/")).text()).toBe(initialHome);
});

async function expectMatchesFull(show, cfg, customCss = "") {
  const theme = appearance(cfg, baseCss, customCss);
  expect(await (await get("/style.css")).text()).toBe(theme.css);
  const output = [...pages(show, theme)];
  for (const { path, content } of output) {
    const response = await get("/" + path);
    expect(response.status, path).toBe(200);
    expect(await response.text(), path).toBe(content);
  }
  for (const hiddenPath of show.episodes.filter((episode) => theme.hiddenEpisodes.includes(`id:${episode.key}`)).map(({ path }) => path)) {
    expect((await get("/" + hiddenPath)).status).toBe(404);
  }
  return output;
}

const statuses = async (path) => [(await get(path)).status, (await head(path)).status];
const listedPaths = (html) => [...html.matchAll(/<li><a href="([^"]+)"/g)].map((match) => match[1]);
const digestKey = async (id) => {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
  return Array.from(new Uint8Array(bytes, 0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
};
const hiddenKeyOf = async (id) => `id:${await digestKey(id)}`;
const legacyHiddenOf = async (id) => `episodes/${await digestKey(id)}.html`;
const feedOf = (ids) => buildDatedFeed({
  description: "番組の紹介",
  items: ids.map((id) => ({ id, title: `回${id}`, description: `本文${id}`, audio: `https://audio.example.com/${id}.mp3` })),
});
const pathsOf = async (xml) => new Map((await parseFeed(xml)).episodes.map((episode) => [episode.id, episode.path]));
const keysOf = async (xml) => new Map((await parseFeed(xml)).episodes.map((episode) => [episode.id, `id:${episode.key}`]));

it("分割した一覧を公開して正規のパスだけを配信し、新着・タイトル修正・設定変更では変わった一覧だけを再生成する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  let items = ["a", "b", "c", "d"].map((id) => ({ id, title: id.toUpperCase() }));
  const feed = () => buildDatedFeed({
    description: "番組の紹介",
    items: items.map(({ id, title }) => ({ id, title, description: `本文${id}`, audio: `https://audio.example.com/${id}.mp3` })),
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(feed()));
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");
  const publicPuts = () => put.mock.calls
    .map(([key]) => key)
    .filter((key) => key !== "current" && !key.endsWith("/manifest.json"))
    .map((key) => key.slice(key.indexOf("/") + 1))
    .sort();
  await configure(stub, { episodesPerPage: 2 });
  expect((await publish()).status).toBe(200);
  const pathOf = await pathsOf(feed());
  expect(publicPuts()).toEqual(["index.html", "page-2.html", "style.css", ...pathOf.values()].sort());
  const homeHtml = await (await get("/")).text();
  expect(await (await get("/index.html")).text()).toBe(homeHtml);
  expect(listedPaths(homeHtml)).toEqual([pathOf.get("a"), pathOf.get("b")]);
  expect(homeHtml).toContain('<span aria-current="page">1 / 2</span><a href="page-2.html" rel="next">Next</a></nav>');
  const secondHtml = await (await get("/page-2.html")).text();
  expect(listedPaths(secondHtml)).toEqual([pathOf.get("c"), pathOf.get("d")]);
  expect(secondHtml).toContain("<title>番組 (2/2)</title>");
  expect(secondHtml).not.toContain('href="../');
  expect(secondHtml).toContain('<nav><a href="index.html">');
  expect(await statuses("/")).toEqual([200, 200]);
  expect(await statuses("/page-2.html")).toEqual([200, 200]);
  const version = parseCurrent(await (await env.SITE.get("current")).text()).version;
  for (const path of [
    "/page-0.html", "/page-1.html", "/page-02.html", "/page-3.html", "/Page-2.html", "/page-2.html/", "/page-2.html.",
    "/page-2", "/page-2.htm", "/page-.html", "/page-%32.html", "/manifest.json", "/current", `/${version}/manifest.json`,
    `/${version}/page-2.html`, `/${version}/index.html`,
  ]) {
    expect(await statuses(path), path).toEqual([404, 404]);
  }
  expect((await query(stub, "SELECT count(*) AS n FROM owned_keys WHERE version = ?", version))[0].n).toBe(8);
  const manifest = JSON.parse(await (await env.SITE.get(`${version}/manifest.json`)).text());
  expect(Object.keys(manifest.files).sort()).toEqual(["index.html", "page-2.html", "style.css", ...pathOf.values()].sort());

  items = [{ id: "x", title: "X" }, ...items];
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  pathOf.set("x", (await pathsOf(feed())).get("x"));
  expect(publicPuts()).toEqual(["index.html", "page-2.html", "page-3.html", pathOf.get("x")].sort());
  let output = await expectMatchesFull(await parseFeed(feed()), { episodesPerPage: 2 });
  expect(output.map(({ path }) => path)).toEqual(["index.html", "page-2.html", "page-3.html", ...["x", "a", "b", "c", "d"].map((id) => pathOf.get(id))]);
  expect(listedPaths(await (await get("/page-3.html")).text())).toEqual([pathOf.get("d")]);
  const beforeRename = await Promise.all(["/", "/page-2.html", "/page-3.html"].map(async (path) => (await get(path)).text()));

  items = [{ id: "x", title: "X" }, { id: "a", title: "A" }, { id: "b", title: "B" }, { id: "c", title: "C′" }, { id: "d", title: "D" }];
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual(["page-2.html", pathOf.get("c")].sort());
  output = await expectMatchesFull(await parseFeed(feed()), { episodesPerPage: 2 });
  expect(listedPaths(output[1].content)).toEqual([pathOf.get("b"), pathOf.get("c")]);
  expect(await (await get("/")).text()).toBe(beforeRename[0]);
  expect(await (await get("/page-3.html")).text()).toBe(beforeRename[2]);

  await configure(stub, { episodesPerPage: 2, podcastLabel: "Radio" });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual(["index.html"]);
  output = await expectMatchesFull(await parseFeed(feed()), { episodesPerPage: 2, podcastLabel: "Radio" });
  expect(output[0].content).toContain("<small>Radio</small>");
  expect(output[1].content).not.toContain("<small");
  const renamedSecond = await (await get("/page-2.html")).text();
  expect(renamedSecond.replace("C′", "C")).toBe(beforeRename[1]);

  await configure(stub, { episodesPerPage: 3, podcastLabel: "Radio" });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual(["index.html", "page-2.html"]);
  output = await expectMatchesFull(await parseFeed(feed()), { episodesPerPage: 3, podcastLabel: "Radio" });
  expect(output.map(({ path }) => path).slice(0, 2)).toEqual(["index.html", "page-2.html"]);
  expect(await statuses("/page-3.html")).toEqual([404, 404]);

  await configure(stub, { podcastLabel: "Radio" });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual(["index.html"]);
  output = await expectMatchesFull(await parseFeed(feed()), { podcastLabel: "Radio" });
  expect(output.map(({ path }) => path)).toEqual(["index.html", ...["x", "a", "b", "c", "d"].map((id) => pathOf.get(id))]);
  expect(await statuses("/page-2.html")).toEqual([404, 404]);
  expect(await query(stub, "SELECT path FROM published_files WHERE path LIKE 'page-%'")).toEqual([]);

  await configure(stub, { podcastLabel: "Radio", episodesPerPage: 100 });
  put.mockClear();
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();
});

it("一覧を最大 20 件ずつ保存し、保存失敗・Alarm・Cron で進捗から再開し、途中の設定変更と旧計画は別版で再計画する", async () => {
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => new AbortController().signal);
  const stub = bindings.PUBLISHER.getByName("show");
  const logs = [];
  for (const method of ["log", "error"]) vi.spyOn(console, method).mockImplementation((line) => logs.push(line));
  const events = (name) => logs.map((line) => JSON.parse(line)).filter((entry) => entry.event === name);
  const ids = Array.from({ length: 25 }, (_, index) => `a${index}`);
  let xml = feedOf(ids);
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml, { headers: { ETag: '"v1"' } }));
  const bucket = Object.getPrototypeOf(env.SITE);
  const original = bucket.put;
  const put = vi.spyOn(bucket, "put");
  const savedPaths = () => put.mock.calls.map(([key]) => key.replace(/^[^/]+\//, ""));
  const pagesFrom = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => (from + index === 1 ? "index.html" : `page-${from + index}.html`));
  await configure(stub, { episodesPerPage: 1 });
  const parsed = await parseFeed(xml);
  const episodePaths = parsed.episodes.map(({ path }) => path);

  expect((await publish()).status).toBe(202);
  expect(savedPaths()).toEqual(pagesFrom(1, 20));
  expect(await query(stub, "SELECT phase, position, total FROM publication")).toEqual([{ phase: "lists", position: 20, total: 50 }]);
  expect(await statuses("/")).toEqual([404, 404]);

  put.mockClear();
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  expect(await query(stub, "SELECT phase, position FROM publication")).toEqual([{ phase: "episodes", position: 45 }]);
  expect(savedPaths()).toEqual([...pagesFrom(21, 25), "style.css", ...episodePaths.slice(0, 20)]);
  put.mockClear();
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  expect(savedPaths()).toEqual([...episodePaths.slice(20), "manifest.json", "current"]);
  expect(await runDurableObjectAlarm(stub)).toBe(false);
  expect(await stub.publish(false)).toBe(204);
  const initial = await expectMatchesFull(parsed, { episodesPerPage: 1 });
  expect(initial.filter(({ path }) => path.startsWith("page-"))).toHaveLength(24);
  const firstCurrent = await (await env.SITE.get("current")).text();

  xml = feedOf(["new", ...ids]);
  put.mockClear();
  put.mockImplementation(async function (key, value) {
    if (key.endsWith("/page-10.html")) throw new Error("failed");
    return original.call(this, key, value);
  });
  expect(await stub.publish(false)).toBe(502);
  put.mockImplementation(original);
  expect(await query(stub, "SELECT phase, position, total FROM publication")).toEqual([{ phase: "lists", position: 0, total: 27 }]);
  expect(await (await env.SITE.get("current")).text()).toBe(firstCurrent);
  expect(await (await get("/")).text()).toContain("1 / 25");
  expect(await statuses("/page-26.html")).toEqual([404, 404]);
  expect(events("publication_failed").at(-1)).toMatchObject({ stage: "lists", position: 0, total: 27 });

  put.mockClear();
  expect((await stub.publish(false)).status).toBe(202);
  expect(savedPaths()).toEqual(pagesFrom(1, 20));
  expect(await query(stub, "SELECT phase, position FROM publication")).toEqual([{ phase: "lists", position: 20 }]);
  put.mockClear();
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  expect(savedPaths()).toEqual([...pagesFrom(21, 26), (await pathsOf(xml)).get("new"), "manifest.json", "current"]);
  expect(await runDurableObjectAlarm(stub)).toBe(false);
  await expectMatchesFull(await parseFeed(xml), { episodesPerPage: 1 });
  expect(await (await get("/")).text()).toContain("1 / 26");

  xml = feedOf(["new2", "new", ...ids]);
  expect((await stub.publish(false)).status).toBe(202);
  const abandoned = (await query(stub, "SELECT version FROM publication"))[0].version;
  await configure(stub, { episodesPerPage: 5 });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  const switched = parseCurrent(await (await env.SITE.get("current")).text()).version;
  expect(switched).not.toBe(abandoned);
  expect(events("publication_restarted").at(-1)).toMatchObject({ previous: abandoned, reason: "appearance" });
  expect(await query(stub, "SELECT count(*) AS n FROM versions WHERE version = ?", abandoned)).toEqual([{ n: 0 }]);
  const widened = await expectMatchesFull(await parseFeed(xml), { episodesPerPage: 5 });
  expect(widened.filter(({ path }) => path.startsWith("page-")).map(({ path }) => path)).toEqual(pagesFrom(2, 6));
  expect(await statuses("/page-7.html")).toEqual([404, 404]);

  xml = feedOf(["new3", "new2", "new", ...ids]);
  await configure(stub, { episodesPerPage: 1 });
  expect((await stub.publish(false)).status).toBe(202);
  const legacyJob = (await query(stub, "SELECT version, plan FROM publication"))[0];
  await query(stub, "UPDATE publication SET plan = ?", JSON.stringify({
    changed: true,
    index: { dirty: true, fingerprint: "0".repeat(64), ownerVersion: legacyJob.version },
    css: { dirty: false, fingerprint: "1".repeat(64), ownerVersion: "11111111-1111-4111-8111-111111111111" },
    dirtyEpisodes: [{ id: "new3", path: episodePaths[0], fingerprint: "2".repeat(64) }],
    removedPaths: [],
    manifest: "{}",
  }));
  put.mockClear();
  expect((await stub.publish(false)).status).toBe(202);
  const restarted = await query(stub, "SELECT version, phase, position, total FROM publication");
  expect(restarted[0].version).not.toBe(legacyJob.version);
  expect(restarted[0]).toMatchObject({ phase: "lists", position: 20, total: 29 });
  expect(events("publication_restarted").at(-1)).toMatchObject({ previous: legacyJob.version, reason: "plan" });
  expect(await query(stub, "SELECT count(*) AS n FROM versions WHERE version = ?", legacyJob.version)).toEqual([{ n: 0 }]);
  while (await runDurableObjectAlarm(stub)) {}
  expect(await query(stub, "SELECT * FROM publication")).toEqual([]);
  const resumed = await expectMatchesFull(await parseFeed(xml), { episodesPerPage: 1 });
  expect(resumed.filter(({ path }) => path.startsWith("page-"))).toHaveLength(27);
  expect(await (await get("/")).text()).toContain("1 / 28");
  expect(await stub.publish(false)).toBe(204);
});

it("304 のまま episodesPerPage と非公開指定を変更・解除し、減った一覧を 404 にして保護した後に旧版を整理する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const ids = ["a", "b", "c", "d", "e", "f"];
  const xml = feedOf(ids);
  let call = 0;
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    call++;
    return call === 1 ? new Response(xml, { headers: { ETag: '"v1"' } }) : new Response(null, { status: 304 });
  });
  const pathOf = await pathsOf(xml);
  const keyOf = await keysOf(xml);
  const bucket = Object.getPrototypeOf(env.SITE);
  const put = vi.spyOn(bucket, "put");
  const deleteSpy = vi.spyOn(bucket, "delete");
  const publicPuts = () => put.mock.calls
    .map(([key]) => key)
    .filter((key) => key !== "current" && !key.endsWith("/manifest.json"))
    .map((key) => key.slice(key.indexOf("/") + 1))
    .sort();
  const current = async () => parseCurrent(await (await env.SITE.get("current")).text()).version;

  await configure(stub, { episodesPerPage: 2 });
  await tick();
  const v1 = await current();
  expect(listedPaths(await (await get("/page-3.html")).text())).toEqual([pathOf.get("e"), pathOf.get("f")]);
  const episodeHtml = await (await get("/" + pathOf.get("a"))).text();

  put.mockClear();
  await configure(stub, { episodesPerPage: 2, hiddenEpisodes: [keyOf.get("e"), keyOf.get("f")] });
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual(["index.html", "page-2.html"]);
  const v2 = await current();
  expect(await statuses("/page-3.html")).toEqual([404, 404]);
  expect(await statuses("/" + pathOf.get("f"))).toEqual([404, 404]);
  expect(listedPaths(await (await get("/page-2.html")).text())).toEqual([pathOf.get("c"), pathOf.get("d")]);
  expect(await (await get("/")).text()).toContain("<h2>Episodes<span>4</span></h2>");
  expect(await query(stub, "SELECT path FROM published_files WHERE path LIKE 'page-%'")).toEqual([{ path: "page-2.html" }]);
  deleteSpy.mockClear();
  await tick();
  expect(deleteSpy).not.toHaveBeenCalled();
  expect(await env.SITE.get(`${v1}/page-3.html`)).not.toBeNull();
  expect(await env.SITE.get(`${v1}/${pathOf.get("f")}`)).not.toBeNull();

  put.mockClear();
  await configure(stub, { hiddenEpisodes: [keyOf.get("e"), keyOf.get("f")] });
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual(["index.html"]);
  const v3 = await current();
  expect(await statuses("/page-2.html")).toEqual([404, 404]);
  expect(await statuses("/page-3.html")).toEqual([404, 404]);
  expect(listedPaths(await (await get("/")).text())).toEqual(ids.slice(0, 4).map((id) => pathOf.get(id)));
  expect(await statuses("/" + pathOf.get("f"))).toEqual([404, 404]);
  expect(await (await get("/" + pathOf.get("a"))).text()).toBe(episodeHtml);
  deleteSpy.mockClear();
  await tick();
  expect(await env.SITE.get(`${v1}/page-3.html`)).toBeNull();
  expect(await env.SITE.get(`${v1}/page-2.html`)).toBeNull();
  expect(await env.SITE.get(`${v1}/${pathOf.get("f")}`)).toBeNull();
  expect(await env.SITE.get(`${v1}/style.css`)).not.toBeNull();
  expect(await env.SITE.get(`${v1}/${pathOf.get("a")}`)).not.toBeNull();
  expect(await query(stub, "SELECT count(*) AS n FROM owned_keys WHERE version = ?", v1)).toEqual([{ n: 5 }]);
  expect(await query(stub, "SELECT role, version FROM versions ORDER BY role")).toEqual([
    { role: "current", version: v3 },
    { role: "previous", version: v2 },
  ]);
  expect(await (await get("/")).text()).not.toContain(pathOf.get("f"));

  put.mockClear();
  await configure(stub, { episodesPerPage: 2 });
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual(["index.html", "page-2.html", "page-3.html", pathOf.get("e"), pathOf.get("f")].sort());
  expect(await statuses("/page-3.html")).toEqual([200, 200]);
  expect(await statuses("/" + pathOf.get("f"))).toEqual([200, 200]);
  expect(await (await get("/" + pathOf.get("a"))).text()).toBe(episodeHtml);
  expect(listedPaths(await (await get("/page-3.html")).text())).toEqual([pathOf.get("e"), pathOf.get("f")]);

  const beforeInvalid = await (await env.SITE.get("current")).text();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const fetches = request.mock.calls.length;
  for (const invalid of [0, -1, 1.5, 2 ** 53, "2", true, null, [], {}]) {
    await configure(stub, { episodesPerPage: invalid });
    put.mockClear();
    log.mockClear();
    expect((await publish()).status).toBe(422);
    await expect(tick()).rejects.toThrow("scheduled_publication_failed");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("episodesPerPage"));
    expect(put).not.toHaveBeenCalled();
    expect(await (await env.SITE.get("current")).text()).toBe(beforeInvalid);
  }
  expect(request.mock.calls.length).toBe(fetches);
  expect(await statuses("/page-2.html")).toEqual([200, 200]);
  expect(await statuses("/page-3.html")).toEqual([200, 200]);
  await expectMatchesFull(await parseFeed(xml), { episodesPerPage: 2 });
});

it("掲載外の保存済み公開回と非公開回を含めて分割し、旧形式の直接配信では追加一覧を配信しない", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const pastXml = feedOf(["a", "b", "c", "d", "e"]);
  const past = await parseFeed(pastXml);
  const [a, b, c, d, e] = past.episodes;
  const config = { episodesPerPage: 2, hiddenEpisodes: [`id:${a.key}`], siteUrl: "https://podcast.example.com" };
  let xml = pastXml;
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml, { headers: { ETag: '"v1"' } }));
  await configure(stub, config);
  expect((await publish()).status).toBe(200);
  xml = feedOf(["x"]);
  expect(await stub.publish(false)).toBe(200);
  const [x] = (await parseFeed(xml)).episodes;
  const home = await (await get("/")).text();
  expect(listedPaths(home)).toEqual([x.path, b.path]);
  expect(home).toContain("<h2>Episodes<span>5</span></h2>");
  expect(home).toContain(`class="listen" href="${x.path}"`);
  expect(home).not.toContain(a.path);
  expect(listedPaths(await (await get("/page-2.html")).text())).toEqual([c.path, d.path]);
  expect(listedPaths(await (await get("/page-3.html")).text())).toEqual([e.path]);
  expect(await (await get("/page-3.html")).text()).toContain('href="index.html" rel="first"');
  expect(await statuses("/" + a.path)).toEqual([404, 404]);
  expect(await statuses("/page-4.html")).toEqual([404, 404]);
  for (const path of [x.path, b.path, e.path]) {
    expect(await (await get("/" + path)).text()).toContain('href="index.html"');
  }
  expect(await (await get("/page-2.html")).text()).toContain('property="og:url" content="https://podcast.example.com/page-2.html"');
  expect(await (await get("/")).text()).toContain('property="og:url" content="https://podcast.example.com/"');
  await expectMatchesFull({ ...past, episodes: [x, ...past.episodes] }, config);

  const legacyVersion = "11111111-1111-4111-8111-111111111111";
  await env.SITE.put("current", legacyVersion);
  await env.SITE.put(`${legacyVersion}/index.html`, "<h1>legacy</h1>");
  await env.SITE.put(`${legacyVersion}/style.css`, "body{}");
  const legacyB = await legacyHiddenOf(b.id);
  await env.SITE.put(`${legacyVersion}/${legacyB}`, "<article>legacy</article>");
  await env.SITE.put(`${legacyVersion}/page-2.html`, "<h1>legacy page 2</h1>");
  expect(await (await get("/")).text()).toBe("<h1>legacy</h1>");
  expect(await (await get("/style.css")).text()).toBe("body{}");
  expect(await (await get("/" + legacyB)).text()).toBe("<article>legacy</article>");
  for (const path of ["/page-1.html", "/page-2.html", "/page-3.html"]) {
    expect(await statuses(path), path).toEqual([404, 404]);
  }
});

it("手動公開で RSS 未変更時は HTML と CSS を再利用し、対応表と current だけを更新する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const xml = feedOf(["a", "b", "c"]);
  const modified = "Mon, 28 Dec 2026 00:00:00 GMT";
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(
    async () => new Response(xml, { headers: { ETag: '"v1"', "Last-Modified": modified } })
  );
  await configure(stub, { episodesPerPage: 2 });
  await tick();

  const pathOf = await pathsOf(xml);
  const keyOf = await keysOf(xml);
  const publicPaths = ["index.html", "page-2.html", "style.css", ...pathOf.values()].sort();
  const firstVersion = parseCurrent(await (await env.SITE.get("current")).text()).version;
  const before = new Map(await Promise.all(publicPaths.map(async (path) => [path, await (await get("/" + path)).text()])));

  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");
  request.mockClear();

  const response = await publish();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][1].headers.has("If-None-Match")).toBe(false);
  expect(request.mock.calls[0][1].headers.has("If-Modified-Since")).toBe(false);

  const second = parseCurrent(await (await env.SITE.get("current")).text());
  expect(second.format).toBe(2);
  expect(second.version).not.toBe(firstVersion);
  expect(put.mock.calls.map(([key]) => key)).toEqual([`${second.version}/manifest.json`, "current"]);
  expect((await env.SITE.list({ prefix: `${second.version}/` })).objects.map(({ key }) => key)).toEqual([`${second.version}/manifest.json`]);

  const manifest = JSON.parse(await (await env.SITE.get(`${second.version}/manifest.json`)).text());
  expect(manifest.versions).toEqual([firstVersion]);
  expect(Object.keys(manifest.files).sort()).toEqual(publicPaths);
  expect(await (await get("/")).text()).toBe(before.get("index.html"));
  for (const path of publicPaths) {
    const res = await get("/" + path);
    expect(res.status, path).toBe(200);
    expect(await res.text(), path).toBe(before.get(path));
  }
});

function captureLogs() {
  const entries = [];
  for (const level of ["log", "error"]) {
    vi.spyOn(console, level).mockImplementation((line) => entries.push({ level, line, data: JSON.parse(line) }));
  }
  return entries;
}

const allowedRetryLogKeys = ["code", "event", "operation", "position", "retries", "stage", "total", "version"];

function expectNoLogLeaks(entries, secrets) {
  const text = entries.map((entry) => entry.line).join("\n");
  for (const secret of secrets) {
    expect(text).not.toContain(secret);
  }
}

it("公開時の HTML・CSS・対応表の 10001 を重複なく再試行して自動続行し、許可項目だけをログに残す", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const xml = synthetic(21);
  const parsed = await parseFeed(xml);
  const firstEpisode = parsed.episodes[0].path;
  const secondEpisode = parsed.episodes[1].path;
  const alarmEpisode = parsed.episodes[20].path;
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));
  await configure(stub, { episodesPerPage: 15 });

  const logs = captureLogs();
  const timeout = vi.spyOn(globalThis, "setTimeout");
  const ownedInserts = [];
  await runInDurableObject(stub, (_, state) => {
    const exec = state.storage.sql.exec.bind(state.storage.sql);
    vi.spyOn(state.storage.sql, "exec").mockImplementation((statement, ...params) => {
      if (statement.includes("INSERT OR IGNORE INTO owned_keys")) ownedInserts.push(params[0]);
      return exec(statement, ...params);
    });
  });

  const secretLeak = `LEAK_${env.RSS_URL}_${bindings.PUBLISH_TOKEN}`;
  const remainingFailures = new Map([
    ["page-2.html", 1],
    ["style.css", 1],
    [secondEpisode, 2],
    [alarmEpisode, 1],
    ["manifest.json", 1],
  ]);
  const bucket = Object.getPrototypeOf(env.SITE);
  const realPut = bucket.put;
  const putCalls = [];
  vi.spyOn(bucket, "put").mockImplementation(function (key, value) {
    putCalls.push([key, value]);
    const suffix = key.includes("/") ? key.slice(key.indexOf("/") + 1) : key;
    const left = remainingFailures.get(suffix) ?? 0;
    if (left > 0) {
      remainingFailures.set(suffix, left - 1);
      throw new Error(`put: ${secretLeak} ${key} We encountered an internal error. Please try again. (10001)`);
    }
    return realPut.call(this, key, value);
  });

  const accepted = await publish();
  expect(accepted.status).toBe(202);
  expect(await runDurableObjectAlarm(stub)).toBe(true);
  expect(await runDurableObjectAlarm(stub)).toBe(false);
  expect(request).toHaveBeenCalledTimes(1);

  const version = parseCurrent(await (await env.SITE.get("current")).text()).version;
  const callsFor = (suffix) => putCalls.filter(([key]) => key === `${version}/${suffix}`);
  expect(callsFor("index.html")).toHaveLength(1);
  expect(callsFor("page-2.html")).toHaveLength(2);
  expect(callsFor("style.css")).toHaveLength(2);
  expect(callsFor(firstEpisode)).toHaveLength(1);
  expect(callsFor(secondEpisode)).toHaveLength(3);
  expect(callsFor(alarmEpisode)).toHaveLength(2);
  expect(callsFor("manifest.json")).toHaveLength(2);
  for (const suffix of ["page-2.html", "style.css", secondEpisode, alarmEpisode, "manifest.json"]) {
    const [first, ...rest] = callsFor(suffix);
    for (const call of rest) expect(call).toEqual(first);
    expect(ownedInserts.filter((key) => key === `${version}/${suffix}`)).toHaveLength(1);
  }
  expect(timeout.mock.calls.map(([, ms]) => ms)).toEqual([200, 200, 200, 500, 200, 200]);

  const retries = logs.filter((entry) => entry.data.event === "publication_retry");
  expect(retries.every((entry) => entry.level === "log")).toBe(true);
  expect(retries.map((entry) => Object.keys(entry.data).sort())).toEqual(retries.map(() => allowedRetryLogKeys));
  expect(retries.map((entry) => ({
    stage: entry.data.stage,
    operation: entry.data.operation,
    retries: entry.data.retries,
    code: entry.data.code,
  }))).toEqual([
    { stage: "lists", operation: "r2_put", retries: 1, code: 10001 },
    { stage: "css", operation: "r2_put", retries: 1, code: 10001 },
    { stage: "episodes", operation: "r2_put", retries: 1, code: 10001 },
    { stage: "episodes", operation: "r2_put", retries: 2, code: 10001 },
    { stage: "episodes", operation: "r2_put", retries: 1, code: 10001 },
    { stage: "manifest", operation: "r2_put", retries: 1, code: 10001 },
  ]);
  expect(logs.filter((entry) => entry.data.event === "publication_failed")).toEqual([]);
  expect(logs.at(-1).data).toMatchObject({ event: "publication_completed", version });
  expectNoLogLeaks(logs, [
    secretLeak,
    env.RSS_URL,
    bindings.PUBLISH_TOKEN,
    "We encountered an internal error",
    "page-2.html",
    "style.css",
    secondEpisode,
    alarmEpisode,
    "manifest.json",
    "Synthetic podcast",
    "Synthetic description",
  ]);
  expect((await get("/")).status).toBe(200);
  expect((await get("/page-2.html")).status).toBe(200);
  expect((await get("/style.css")).status).toBe(200);
  expect((await get("/" + secondEpisode)).status).toBe(200);
  expect((await get("/" + alarmEpisode)).status).toBe(200);
});

it("current の 10001 を 200・500・1000 ms で 3 回まで再試行し、4 回目で成功すれば同じ版へ切り替える", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(feed("ポインタ回復")));
  const logs = captureLogs();
  const timeout = vi.spyOn(globalThis, "setTimeout");
  const bucket = Object.getPrototypeOf(env.SITE);
  const realPut = bucket.put;
  const putCalls = [];
  let currentFailures = 3;
  vi.spyOn(bucket, "put").mockImplementation(function (key, value) {
    putCalls.push([key, value]);
    if (key === "current" && currentFailures > 0) {
      currentFailures--;
      throw new Error(`put: ${env.RSS_URL} current We encountered an internal error. Please try again. (10001)`);
    }
    return realPut.call(this, key, value);
  });

  expect((await publish()).status).toBe(200);
  const version = parseCurrent(await (await env.SITE.get("current")).text()).version;
  const currentCalls = putCalls.filter(([key]) => key === "current");
  expect(currentCalls).toHaveLength(4);
  for (const call of currentCalls) {
    expect(call).toEqual(["current", JSON.stringify({ format: 2, version })]);
  }
  expect(putCalls.filter(([key]) => key !== "current")).toHaveLength(4);
  expect(timeout.mock.calls.map(([, ms]) => ms)).toEqual([200, 500, 1000]);

  const retries = logs.filter((entry) => entry.data.event === "publication_retry");
  expect(retries.map((entry) => Object.keys(entry.data).sort())).toEqual(retries.map(() => allowedRetryLogKeys));
  expect(retries.map((entry) => ({
    stage: entry.data.stage,
    operation: entry.data.operation,
    retries: entry.data.retries,
    code: entry.data.code,
  }))).toEqual([
    { stage: "switch", operation: "r2_put", retries: 1, code: 10001 },
    { stage: "switch", operation: "r2_put", retries: 2, code: 10001 },
    { stage: "switch", operation: "r2_put", retries: 3, code: 10001 },
  ]);
  expect(logs.filter((entry) => entry.data.event === "publication_failed")).toEqual([]);
  expect(logs.at(-1).data).toMatchObject({ event: "publication_completed", version });
  expectNoLogLeaks(logs, [env.RSS_URL, bindings.PUBLISH_TOKEN, "We encountered an internal error", "current", "ポインタ回復"]);
  expect(await (await get("/")).text()).toContain("ポインタ回復");
});

it("同一書き込みで 10001 が 4 回連続すると安全に終了記録して旧版を保ち、Cron から同じ版を再開できる", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  let xml = feed("旧版");
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));
  expect((await publish()).status).toBe(200);
  const oldCurrent = await (await env.SITE.get("current")).text();
  const oldHome = await (await get("/")).text();

  xml = synthetic(21);
  const parsed = await parseFeed(xml);
  const failingEpisode = parsed.episodes[20].path;
  expect((await publish()).status).toBe(202);
  const [job] = await query(stub, "SELECT version FROM publication");

  const logs = captureLogs();
  const timeout = vi.spyOn(globalThis, "setTimeout");
  const ownedInserts = [];
  await runInDurableObject(stub, (_, state) => {
    const exec = state.storage.sql.exec.bind(state.storage.sql);
    vi.spyOn(state.storage.sql, "exec").mockImplementation((statement, ...params) => {
      if (statement.includes("INSERT OR IGNORE INTO owned_keys")) ownedInserts.push(params[0]);
      return exec(statement, ...params);
    });
  });

  const bucket = Object.getPrototypeOf(env.SITE);
  const realPut = bucket.put;
  const failedCalls = [];
  const putSpy = vi.spyOn(bucket, "put").mockImplementation(function (key, value) {
    if (key.endsWith(`/${failingEpisode}`)) {
      failedCalls.push([key, value]);
      throw new Error(`put: ${env.RSS_URL} ${bindings.PUBLISH_TOKEN} ${key} We encountered an internal error. Please try again. (10001)`);
    }
    return realPut.call(this, key, value);
  });

  expect(await runDurableObjectAlarm(stub)).toBe(true);
  expect(failedCalls).toHaveLength(4);
  expect(ownedInserts.filter((key) => key === `${job.version}/${failingEpisode}`)).toHaveLength(1);
  expect(timeout.mock.calls.map(([, ms]) => ms)).toEqual([200, 500, 1000]);
  expect(await (await env.SITE.get("current")).text()).toBe(oldCurrent);
  expect(await (await get("/")).text()).toBe(oldHome);

  const retries = logs.filter((entry) => entry.data.event === "publication_retry");
  expect(retries.map((entry) => entry.data.retries)).toEqual([1, 2, 3]);
  const failed = logs.filter((entry) => entry.data.event === "publication_failed");
  expect(failed).toHaveLength(1);
  expect(failed[0].level).toBe("error");
  expect(Object.keys(failed[0].data).sort()).toEqual(allowedRetryLogKeys);
  expect(failed[0].data).toEqual({
    event: "publication_failed",
    version: job.version,
    stage: "episodes",
    position: 21,
    total: 23,
    operation: "r2_put",
    retries: 3,
    code: 10001,
  });
  expectNoLogLeaks(logs, [
    env.RSS_URL,
    bindings.PUBLISH_TOKEN,
    "We encountered an internal error",
    failingEpisode,
    "Synthetic podcast",
    "Synthetic description",
  ]);

  putSpy.mockImplementation(realPut);
  await tick();
  expect(request).toHaveBeenCalledTimes(2);
  expect(parseCurrent(await (await env.SITE.get("current")).text()).version).toBe(job.version);
  expect(await (await get("/")).text()).toContain("Synthetic podcast");
  expect(await (await get("/" + failingEpisode)).status).toBe(200);
});

it.each(["before", "after"])("current 書き込みが 10001 上限 (%s) に達しても既存の切り替え確認で手動再開できる", async (mode) => {
  const stub = bindings.PUBLISHER.getByName("show");
  let xml = feed("旧版");
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));
  expect((await publish()).status).toBe(200);
  const oldCurrent = await (await env.SITE.get("current")).text();

  xml = feed("新版");
  const logs = captureLogs();
  const timeout = vi.spyOn(globalThis, "setTimeout");
  const bucket = Object.getPrototypeOf(env.SITE);
  const realPut = bucket.put;
  const currentCalls = [];
  const putSpy = vi.spyOn(bucket, "put").mockImplementation(async function (key, value) {
    if (key === "current") {
      currentCalls.push([key, value]);
      if (mode === "after") await realPut.call(this, key, value);
      throw new Error(`put: ${env.RSS_URL} current We encountered an internal error. Please try again. (10001)`);
    }
    return realPut.call(this, key, value);
  });

  expect((await publish()).status).toBe(502);
  const [job] = await query(stub, "SELECT version, phase FROM publication");
  expect(job.phase).toBe("switch");
  expect(currentCalls).toHaveLength(4);
  for (const call of currentCalls) {
    expect(call).toEqual(["current", JSON.stringify({ format: 2, version: job.version })]);
  }
  expect(timeout.mock.calls.map(([, ms]) => ms)).toEqual([200, 500, 1000]);
  expect((await (await env.SITE.get("current")).text()) === oldCurrent).toBe(mode === "before");

  const failed = logs.filter((entry) => entry.data.event === "publication_failed");
  expect(failed).toHaveLength(1);
  expect(failed[0].level).toBe("error");
  expect(Object.keys(failed[0].data).sort()).toEqual(allowedRetryLogKeys);
  expect(failed[0].data).toMatchObject({
    event: "publication_failed",
    version: job.version,
    stage: "switch",
    operation: "r2_put",
    retries: 3,
    code: 10001,
  });
  expectNoLogLeaks(logs, [env.RSS_URL, bindings.PUBLISH_TOKEN, "We encountered an internal error", "current", "新版"]);

  putSpy.mockImplementation(realPut).mockClear();
  expect((await publish()).status).toBe(200);
  expect(putSpy.mock.calls.map(([key]) => key)).toEqual(mode === "before" ? ["current"] : []);
  expect(parseCurrent(await (await env.SITE.get("current")).text()).version).toBe(job.version);
  expect(await (await get("/")).text()).toContain("新版");
  expect(await query(stub, "SELECT * FROM publication")).toEqual([]);
});

it("10001 以外の書き込みエラーは初回・再試行中とも即座に停止し、非 PUT の 10001 は再試行しない", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  let xml = feed("初回");
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));
  expect((await publish()).status).toBe(200);
  const oldCurrent = await (await env.SITE.get("current")).text();

  const bucket = Object.getPrototypeOf(env.SITE);
  const realPut = bucket.put;
  const logs = captureLogs();
  const timeout = vi.spyOn(globalThis, "setTimeout");

  xml = feed("対象外初回");
  await configure(stub, {}, "body { color: navy; }");
  let nonRetryableCalls = 0;
  const putSpy = vi.spyOn(bucket, "put").mockImplementation(function (key, value) {
    if (key.endsWith("/style.css")) {
      nonRetryableCalls++;
      throw new Error(`put: ${env.RSS_URL} Too many requests (10058)`);
    }
    return realPut.call(this, key, value);
  });
  expect((await publish()).status).toBe(502);
  expect(nonRetryableCalls).toBe(1);
  expect(timeout).not.toHaveBeenCalled();
  expect(await (await env.SITE.get("current")).text()).toBe(oldCurrent);
  expect(logs.filter((entry) => entry.data.event === "publication_retry")).toEqual([]);
  const firstFailed = logs.filter((entry) => entry.data.event === "publication_failed").at(-1);
  expect(firstFailed.data).toMatchObject({ stage: "css", operation: "r2_put", retries: 0 });
  expect(Object.hasOwn(firstFailed.data, "code")).toBe(false);

  logs.length = 0;
  timeout.mockClear();
  let midCalls = 0;
  putSpy.mockImplementation(function (key, value) {
    if (key.endsWith("/style.css")) {
      midCalls++;
      if (midCalls === 1) throw new Error(`put: ${env.RSS_URL} We encountered an internal error. Please try again. (10001)`);
      throw new Error(`put: ${bindings.PUBLISH_TOKEN} Access denied`);
    }
    return realPut.call(this, key, value);
  });
  expect((await publish()).status).toBe(502);
  expect(midCalls).toBe(2);
  expect(timeout.mock.calls.map(([, ms]) => ms)).toEqual([200]);
  expect(logs.filter((entry) => entry.data.event === "publication_retry")).toHaveLength(1);
  const secondFailed = logs.filter((entry) => entry.data.event === "publication_failed").at(-1);
  expect(secondFailed.data).toMatchObject({ stage: "css", operation: "r2_put", retries: 1 });
  expect(Object.hasOwn(secondFailed.data, "code")).toBe(false);
  expectNoLogLeaks(logs, [env.RSS_URL, bindings.PUBLISH_TOKEN, "Too many requests", "Access denied", "style.css"]);

  putSpy.mockImplementation(realPut);
  expect((await publish()).status).toBe(200);

  logs.length = 0;
  timeout.mockClear();
  request.mockClear();
  request.mockRejectedValueOnce(new Error("fetch: We encountered an internal error. Please try again. (10001)"));
  expect((await publish()).status).toBe(502);
  expect(request).toHaveBeenCalledTimes(1);
  expect(timeout).not.toHaveBeenCalled();
  expect(logs.filter((entry) => entry.data.event === "publication_retry")).toEqual([]);
  const fetchFailed = logs.filter((entry) => entry.data.event === "publication_failed").at(-1);
  expect(fetchFailed.data).toMatchObject({ stage: "sync" });
  expect(Object.hasOwn(fetchFailed.data, "operation")).toBe(false);

  xml = feed("読取確認");
  putSpy.mockImplementation(function (key, value) {
    if (key === "current") throw new Error("stop before switch");
    return realPut.call(this, key, value);
  });
  expect((await publish()).status).toBe(502);
  putSpy.mockImplementation(realPut);
  logs.length = 0;
  timeout.mockClear();
  const getSpy = vi.spyOn(bucket, "get").mockRejectedValueOnce(
    new Error("get: We encountered an internal error. Please try again. (10001)")
  );
  expect((await publish()).status).toBe(502);
  expect(getSpy).toHaveBeenCalledTimes(1);
  expect(timeout).not.toHaveBeenCalled();
  expect(logs.filter((entry) => entry.data.event === "publication_retry")).toEqual([]);
  const getFailed = logs.filter((entry) => entry.data.event === "publication_failed").at(-1);
  expect(getFailed.data).toMatchObject({ stage: "current_read" });
  expect(Object.hasOwn(getFailed.data, "operation")).toBe(false);
  expect((await publish()).status).toBe(200);

  xml = feed("削除確認");
  expect((await publish()).status).toBe(200);
  logs.length = 0;
  timeout.mockClear();
  const deleteSpy = vi.spyOn(bucket, "delete").mockRejectedValueOnce(
    new Error("delete: We encountered an internal error. Please try again. (10001)")
  );
  await tick();
  expect(deleteSpy).toHaveBeenCalledTimes(1);
  expect(timeout).not.toHaveBeenCalled();
  expect(logs.filter((entry) => entry.data.event === "publication_retry")).toEqual([]);
  expect(logs.filter((entry) => entry.data.event === "gc_failed")).toHaveLength(1);
  expect(await (await get("/")).text()).toContain("削除確認");
});

it("通常閲覧では DO を呼ばず、GET /publish は認証付き読み取り専用で buildId 不一致の公開要求を 412 で拒否する", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(feed("配信回")));
  expect((await publish()).status).toBe(200);

  const unauthStatus = await worker.fetch(new Request(`${origin}/publish`, { method: "GET" }), bindings);
  expect(unauthStatus.status).toBe(404);

  const wrongAuthStatus = await worker.fetch(
    new Request(`${origin}/publish`, { method: "GET", headers: { authorization: "Bearer wrong" } }),
    bindings
  );
  expect(wrongAuthStatus.status).toBe(401);

  const authStatus = await worker.fetch(
    new Request(`${origin}/publish`, { method: "GET", headers: { authorization: "Bearer local-test" } }),
    bindings
  );
  expect(authStatus.status).toBe(200);
  expect(await authStatus.json()).toEqual({
    workerBuildId: null,
    publisherBuildId: null,
    rssspoolVersion: null,
    compatibilityDate: null,
    doSchemaVersion: 1,
    targetSchemaVersion: 1,
    r2Format: 2,
    schemaCompatible: true,
  });

  const mismatchPost = await worker.fetch(
    new Request(`${origin}/publish`, {
      method: "POST",
      headers: {
        authorization: "Bearer local-test",
        "x-rssspool-build-id": "expected-new-build-id",
      },
    }),
    bindings
  );
  expect(mismatchPost.status).toBe(412);

  const doSpy = vi.spyOn(bindings.PUBLISHER, "getByName");
  expect((await get("/")).status).toBe(200);
  expect((await get("/style.css")).status).toBe(200);
  const homeHtml = await (await get("/")).text();
  const episodePath = homeHtml.match(/href="([0-9a-f]{12}\.html)"/)[1];
  expect((await get(`/${episodePath}`)).status).toBe(200);
  expect(doSpy).not.toHaveBeenCalled();
});

it("表示言語の変更・解除・RSS 変更・古い応答・同言語無変更・分割中変更・不正設定・旧解析版移行を処理する", async () => {
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => new AbortController().signal);
  const stub = bindings.PUBLISHER.getByName("show");
  const buildFeed = ({ language, lastBuildDate, items }) => `<rss version="2.0"><channel>
    <title>言語番組</title>
    ${language ? `<language>${language}</language>` : ""}
    ${lastBuildDate ? `<lastBuildDate>${lastBuildDate}</lastBuildDate>` : ""}
    ${items.map((id) => `<item><guid>${id}</guid><title>Ep ${id}</title><enclosure url="https://audio.example.com/${id}.mp3"/></item>`).join("")}
  </channel></rss>`;
  const t1 = "Thu, 01 Jan 2026 01:00:00 GMT";
  const t2 = "Thu, 01 Jan 2026 02:00:00 GMT";
  const t3 = "Thu, 01 Jan 2026 03:00:00 GMT";
  const xmlJa = buildFeed({ language: "ja", lastBuildDate: t1, items: ["a", "b", "c"] });
  const xmlJaRegion = buildFeed({ language: "ja-JP", lastBuildDate: t1, items: ["a", "b", "c"] });
  const xmlJaNew = buildFeed({ language: "ja-JP", lastBuildDate: t2, items: ["b", "c", "d"] });
  const xmlEnNew = buildFeed({ language: "en-US", lastBuildDate: t3, items: ["b", "c", "d"] });
  const xmlStaleJa = buildFeed({ language: "ja-JP", lastBuildDate: t2, items: ["b", "c", "d"] });
  const paths = new Map((await parseFeed(buildFeed({ items: ["a", "b", "c", "d"] }))).episodes.map((ep) => [ep.id, ep.path]));
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");
  const publicPuts = () => put.mock.calls
    .map(([key]) => key)
    .filter((key) => key !== "current" && !key.endsWith("/manifest.json"))
    .map((key) => key.slice(key.indexOf("/") + 1))
    .sort();
  const [epA, epB, epC, epD] = ["a", "b", "c", "d"].map((id) => paths.get(id));

  let responder = () => new Response(xmlJa, { headers: { ETag: '"1"' } });
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async () => responder());

  await configure(stub, { episodesPerPage: 2 });
  expect(await stub.publish(false)).toBe(200);
  const initialCss = await (await get("/style.css")).text();
  expect(await (await get("/")).text()).toContain('<html lang="ja">');
  expect(await (await get("/page-2.html")).text()).toContain('<html lang="ja">');
  expect(await (await get("/" + epA)).text()).toContain('<html lang="ja">');

  responder = () => new Response(xmlJaRegion, { headers: { ETag: '"2"' } });
  put.mockClear();
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();

  responder = () => new Response(null, { status: 304 });
  await configure(stub, { episodesPerPage: 2, language: "ja" });
  put.mockClear();
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();

  responder = () => new Response(xmlJaNew, { headers: { ETag: '"3"' } });
  await configure(stub, { episodesPerPage: 2, language: "en" });
  expect(await stub.publish(false)).toBe(200);
  expect(await (await get("/")).text()).toContain('<html lang="en">');
  expect(await (await get("/" + epA)).text()).toContain('<html lang="en">');
  expect(await (await get("/" + epD)).text()).toContain('<html lang="en">');

  responder = () => new Response(null, { status: 304 });
  await configure(stub, { episodesPerPage: 2 });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual(["index.html", "page-2.html", epA, epB, epC, epD].sort());
  expect(await (await get("/")).text()).toContain('<html lang="ja">');
  expect(await (await get("/page-2.html")).text()).toContain('<html lang="ja">');
  expect(await (await get("/" + epA)).text()).toContain('<html lang="ja">');
  expect(await (await get("/style.css")).text()).toBe(initialCss);

  responder = () => new Response(xmlEnNew, { headers: { ETag: '"4"' } });
  put.mockClear();
  expect(await stub.publish(false)).toBe(200);
  expect(publicPuts()).toEqual(["index.html", "page-2.html", epA, epB, epC, epD].sort());
  expect(await (await get("/")).text()).toContain('<html lang="en">');
  expect(await (await get("/" + epA)).text()).toContain('<html lang="en">');

  responder = () => new Response(xmlStaleJa, { headers: { ETag: '"stale"' } });
  put.mockClear();
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();
  expect(await (await get("/")).text()).toContain('<html lang="en">');

  const beforeInvalid = await (await env.SITE.get("current")).text();
  const errLog = vi.spyOn(console, "error").mockImplementation(() => {});
  await configure(stub, { episodesPerPage: 2, language: "ja-JP" });
  expect((await publish()).status).toBe(422);
  expect(errLog).toHaveBeenCalledWith(expect.stringContaining("language"));
  expect(await (await env.SITE.get("current")).text()).toBe(beforeInvalid);

  await query(stub, "UPDATE feed SET validators = ?", JSON.stringify({ url: env.RSS_URL, etag: '"4"', parserVersion: 3 }));
  await evictDurableObject(stub);
  await configure(stub, { episodesPerPage: 2 });
  request.mockClear();
  responder = () => new Response(xmlEnNew, { headers: { ETag: '"4"' } });
  put.mockClear();
  expect(await stub.publish(false)).toBe(204);
  expect(put).not.toHaveBeenCalled();
  expect(request.mock.calls[0][1].headers.has("If-None-Match")).toBe(false);
  expect(JSON.parse((await query(stub, "SELECT validators FROM feed WHERE id = 1"))[0].validators).parserVersion).toBe(5);
});

it("分割公開中に language が変わると旧公開版を保ったまま新言語で一貫した版を完成させる", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const ids = Array.from({ length: 25 }, (_, i) => `ep-${i}`);
  const xml = `<rss version="2.0"><channel><title>分割言語番組</title><language>ja</language>
    ${ids.map((id) => `<item><guid>${id}</guid><title>${id}</title><enclosure url="https://audio.example.com/${id}.mp3"/></item>`).join("")}
  </channel></rss>`;
  const episodes = (await parseFeed(xml)).episodes;
  let responder = () => new Response(xml, { headers: { ETag: '"split-1"' } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => responder());

  await configure(stub, { language: "ja" });
  while ((await stub.publish(false)) !== 200) {}
  expect(await (await get("/")).text()).toContain('<html lang="ja">');
  const previousCurrent = await (await env.SITE.get("current")).text();

  responder = () => new Response(null, { status: 304 });
  await configure(stub, { language: "en" });
  const firstStep = await stub.publish(false);
  expect(firstStep.status).toBe(202);
  expect(await (await env.SITE.get("current")).text()).toBe(previousCurrent);
  expect(await (await get("/")).text()).toContain('<html lang="ja">');

  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await configure(stub, { language: "en", podcastLabel: "EN" });
  const restartedStep = await stub.publish(false);
  expect(restartedStep.status).toBe(202);
  expect(log).toHaveBeenCalledWith(expect.stringContaining("publication_restarted"));
  expect(await (await get("/")).text()).toContain('<html lang="ja">');
  for (const ep of episodes) {
    expect(await (await get("/" + ep.path)).text()).toContain('<html lang="ja">');
  }

  await configure(stub, { language: "ja" });
  expect(await stub.publish(false)).toBe(204);
  expect(await (await get("/")).text()).toContain('<html lang="ja">');

  await configure(stub, { language: "en" });
  let status;
  do {
    status = await stub.publish(false);
  } while (status?.status === 202);
  expect(status).toBe(200);
  expect(await (await get("/")).text()).toContain('<html lang="en">');
  for (const ep of episodes) {
    expect(await (await get("/" + ep.path)).text()).toContain('<html lang="en">');
  }
});
