import { feed as synthetic } from "../benchmark/fixtures.js";
import { env } from "cloudflare:workers";
import { createScheduledController, evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeEach, expect, it, vi } from "vitest";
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
  const version = await (await env.SITE.get("current")).text();
  const home = await (await env.SITE.get(`${version}/index.html`)).text();
  expect(home).toContain("初回");
  expect((await env.SITE.list({ prefix: `${version}/` })).objects).toHaveLength(3);
});

it("取得・解析・途中の保存に失敗しても公開版を保ち、再公開できる", async () => {
  let body = feed("初回");
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(body, { status: body ? 200 : 500 }));
  const current = async () => (await env.SITE.get("current")).text();
  expect((await publish()).status).toBe(200);
  const old = await current();
  for (body of [null, "<rss>"]) {
    expect((await publish()).status).toBe(502);
    expect(await current()).toBe(old);
  }
  const bucket = Object.getPrototypeOf(env.SITE);
  const put = bucket.put;
  const failure = vi.spyOn(bucket, "put").mockImplementation(function (key, value) {
    if (key.endsWith("/style.css")) throw new Error("write failed");
    return put.call(this, key, value);
  });
  body = feed("修正");
  expect((await publish()).status).toBe(502);
  failure.mockRestore();
  expect(await current()).toBe(old);
  expect((await env.SITE.list()).objects).toHaveLength(5);
  expect(await (await env.SITE.get(`${old}/index.html`)).text()).toContain("初回");
  expect((await publish()).status).toBe(200);
  expect(await current()).not.toBe(old);
});

function query(stub, statement) {
  return runInDurableObject(stub, (_, state) => state.storage.sql.exec(statement).toArray());
}

it("旧形式の公開待ちを再起動後の 304 で作業に移行する", async () => {
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => new AbortController().signal);
  const stub = bindings.PUBLISHER.getByName("show");
  vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(feed("旧形式"), { headers: { ETag: '"v1"' } }))
    .mockImplementation(async () => new Response(null, { status: 304 }));
  await tick();
  await query(stub, "DROP TABLE publication");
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
  expect(spy.mock.calls.map(([key]) => key)).toEqual(
    point === "episode" ? [episodeKey, "current"] : point === "before" ? ["current"] : []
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
  expect(put).toHaveBeenCalledTimes(22);
  expect(request).toHaveBeenCalledTimes(1);
  await tick();
  await tick();
  expect(await stub.publish()).toBe(200);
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
