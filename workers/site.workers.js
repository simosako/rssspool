import { env } from "cloudflare:workers";
import { beforeEach, expect, it, vi } from "vitest";
import worker from "../src/worker.js";

const bindings = { ...env, PUBLISH_TOKEN: "local-test" };
const origin = "https://podcast.example.com";

beforeEach(async () => {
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
