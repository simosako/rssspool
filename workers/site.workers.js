import { env } from "cloudflare:workers";
import { createScheduledController, evictDurableObject, runInDurableObject } from "cloudflare:test";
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
  expect((await env.SITE.list()).objects).toHaveLength(6);
  expect(await (await env.SITE.get(`${old}/index.html`)).text()).toContain("初回");
  expect((await publish()).status).toBe(200);
  expect(await current()).not.toBe(old);
});
