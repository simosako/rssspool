import { env } from "cloudflare:workers";
import { createScheduledController, evictDurableObject, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeEach, expect, it, vi } from "vitest";
import { parseCurrent } from "../src/publication.js";
import { parseFeed } from "../src/feed.js";
import { appearance, pages } from "../src/site.js";
import baseCss from "../src/style.css";
import { createPublisher, createWorker } from "../src/worker-core.js";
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

function get(path) {
  return worker.fetch(new Request(origin + path), bindings);
}

function head(path) {
  return worker.fetch(new Request(origin + path, { method: "HEAD" }), bindings);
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

async function query(stub, statement, ...params) {
  return runInDurableObject(stub, (_, state) => state.storage.sql.exec(statement, ...params).toArray());
}

const statuses = async (path) => [(await get(path)).status, (await head(path)).status];
const listedPaths = (html) => [...html.matchAll(/<li><a href="([^"]+)"/g)].map((match) => match[1]);
const digestKey = async (id) => {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
  return Array.from(new Uint8Array(bytes, 0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const numberedFeed = (items, title = "番組") => `<rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>${title}</title>${items.join("")}</channel></rss>`;
const numberedItem = (id, { episode, season, title = `回${id}` } = {}) => `<item><guid>${id}</guid><title>${title}</title><enclosure url="https://audio.example.com/${id}.mp3"/>${season ? `<itunes:season>${season}</itunes:season>` : ""}${episode ? `<itunes:episode>${episode}</itunes:episode>` : ""}</item>`;
const numberedPaths = async (xml) => new Map((await parseFeed(xml)).episodes.map((episode) => [episode.id, episode.path]));
const setRedirects = (stub, text) => runInDurableObject(stub, (publisher) => { publisher.redirects = text; });

it("SQLite の割当は再起動後も維持し、番号の入れ替えは一括で付け直す", async () => {
  const stub = bindings.PUBLISHER.getByName(crypto.randomUUID());
  let xml = numberedFeed([
    numberedItem("keep", { episode: 2 }),
    numberedItem("old", { episode: 3 }),
    numberedItem("new", { episode: 1 }),
  ]);
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));
  expect((await publish()).status).toBe(200);
  const firstPaths = await numberedPaths(xml);
  expect(firstPaths.get("new")).toBe("ep1.html");
  expect(firstPaths.get("keep")).toBe("ep2.html");
  expect(firstPaths.get("old")).toBe("ep3.html");
  expect((await query(stub, "SELECT id, path FROM episode_paths ORDER BY id")).map((row) => [row.id, row.path])).toEqual([
    ["keep", "ep2.html"],
    ["new", "ep1.html"],
    ["old", "ep3.html"],
  ]);

  xml = numberedFeed([numberedItem("keep", { episode: 2 }), numberedItem("new", { episode: 1 })]);
  await tick();
  expect((await get("/" + firstPaths.get("old"))).status).toBe(200);
  expect(await (await get("/" + firstPaths.get("old"))).text()).toContain("回old");
  expect(await (await get("/" + firstPaths.get("keep"))).text()).toContain("回keep");

  xml = numberedFeed([
    numberedItem("keep", { episode: 1 }),
    numberedItem("new", { episode: 2 }),
    numberedItem("old", { episode: 3 }),
  ]);
  const put = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");
  put.mockClear();
  await tick();
  expect(await (await get("/ep1.html")).text()).toContain("回keep");
  expect(await (await get("/ep2.html")).text()).toContain("回new");
  expect(await (await get("/ep3.html")).text()).toContain("回old");
  expect((await query(stub, "SELECT id, path FROM episode_paths ORDER BY id")).map((row) => [row.id, row.path])).toEqual([
    ["keep", "ep1.html"],
    ["new", "ep2.html"],
    ["old", "ep3.html"],
  ]);
  const renamedHtmlPuts = put.mock.calls
    .filter(([key]) => key.endsWith(".html"))
    .map(([key]) => key.split("/").slice(1).join("/"));
  expect(renamedHtmlPuts).toEqual(expect.arrayContaining(["index.html", "ep1.html", "ep2.html", "ep3.html"]));
  vi.restoreAllMocks();
});

it("304 中の規則変更は保存済みデータで全回を再計算し、全 HTML を分割生成して旧 URL を消す", async () => {
  const stub = bindings.PUBLISHER.getByName(crypto.randomUUID());
  const xml = numberedFeed([
    numberedItem("first", { episode: 8 }),
    numberedItem("second", { episode: 9, season: 2 }),
    numberedItem("undated", { }),
  ]);
  vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(xml, { headers: { ETag: '"v1"' } }))
    .mockImplementation(async () => new Response(null, { status: 304 }));
  await tick();
  const initial = await numberedPaths(xml);
  expect(initial.get("second")).toBe("s2-ep9.html");
  const undatedPath = initial.get("undated");
  const bucket = Object.getPrototypeOf(env.SITE);
  const put = vi.spyOn(bucket, "put");
  put.mockClear();

  await configure(stub, { episodeUrlPattern: "/s{season}/{episode}.html" });
  expect(await stub.publish(false)).toBe(200);
  const savedPaths = put.mock.calls
    .filter(([key]) => key.endsWith(".html"))
    .map(([key]) => key.split("/").slice(1).join("/"))
    .sort();
  const firstFallback = `${(await parseFeed(xml)).episodes.find(({ id }) => id === "first").key.slice(0, 12)}.html`;
  expect(savedPaths).toEqual(["index.html", "s2/9.html", firstFallback, undatedPath].sort());
  expect(await statuses("/s2/9.html")).toEqual([200, 200]);
  expect(await statuses("/" + firstFallback)).toEqual([200, 200]);
  expect(await statuses("/" + initial.get("second"))).toEqual([404, 404]);
  expect(await statuses("/" + undatedPath)).toEqual([200, 200]);
  const listed = listedPaths(await (await get("/")).text());
  expect(listed).toContain("s2/9.html");
  expect(listed).not.toContain(initial.get("second"));
  expect((await (await get("/s2/9.html")).text()).match(/<link rel="stylesheet" href="([^"]+)"/)[1]).toBe("../style.css");
  expect((await (await get("/s2/9.html")).text())).toContain('href="../index.html"');
  expect(await stub.publish(false)).toBe(204);
  put.mockRestore();

  await configure(stub, {});
  await tick();
  expect(await statuses("/" + initial.get("second"))).toEqual([200, 200]);
  expect(await statuses("/s2/9.html")).toEqual([404, 404]);
  expect(await stub.publish(false)).toBe(204);
});

it("改名の途中で失敗しても旧版を配信し、再開して全件成功した時点で切り替わる", async () => {
  const stub = bindings.PUBLISHER.getByName(crypto.randomUUID());
  const xml = numberedFeed([numberedItem("one", { episode: 1 }), numberedItem("two", { episode: 2 })]);
  vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(xml, { headers: { ETag: '"v1"' } }))
    .mockImplementation(async () => new Response(null, { status: 304 }));
  await tick();
  const initial = await numberedPaths(xml);
  const homeBefore = await (await get("/")).text();

  await configure(stub, { episodeUrlPattern: "/p{episode}.html" });
  const bucket = Object.getPrototypeOf(env.SITE);
  const originalPut = bucket.put;
  const put = vi.spyOn(bucket, "put").mockImplementation(function (key, value) {
    if (key.endsWith("/index.html")) throw new Error("interrupted");
    return originalPut.call(this, key, value);
  });
  await expect(tick()).rejects.toThrow("scheduled_publication_failed");
  expect(await (await get("/")).text()).toBe(homeBefore);
  expect(await statuses("/" + initial.get("one"))).toEqual([200, 200]);
  expect(await statuses("/p1.html")).toEqual([404, 404]);
  put.mockRestore();
  await tick();
  expect(await statuses("/p1.html")).toEqual([200, 200]);
  expect(await statuses("/p2.html")).toEqual([200, 200]);
  expect(await statuses("/" + initial.get("one"))).toEqual([404, 404]);
  expect(await stub.publish(false)).toBe(204);
});

it("改名しても非公開を維持し、解除後に新しい URL で公開する", async () => {
  const stub = bindings.PUBLISHER.getByName(crypto.randomUUID());
  const xml = numberedFeed([
    numberedItem("secret", { episode: 5 }),
    numberedItem("public", { episode: 6 }),
  ]);
  vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(xml, { headers: { ETag: '"v1"' } }))
    .mockImplementation(async () => new Response(null, { status: 304 }));
  await tick();
  const initial = await numberedPaths(xml);
  const secretLegacy = `episodes/${await digestKey("secret")}.html`;

  await configure(stub, { hiddenEpisodes: [secretLegacy] });
  expect(await stub.publish(false)).toBe(200);
  expect(await statuses("/" + initial.get("secret"))).toEqual([404, 404]);

  await configure(stub, { episodeUrlPattern: "/ep{episode}.html", hiddenEpisodes: [secretLegacy] });
  await tick();
  expect(await statuses("/ep5.html")).toEqual([404, 404]);
  expect(await statuses("/" + initial.get("secret"))).toEqual([404, 404]);
  const listed = listedPaths(await (await get("/")).text());
  expect(listed).toEqual(["ep6.html"]);

  await configure(stub, { episodeUrlPattern: "/ep{episode}.html", hiddenEpisodes: [] });
  expect(await stub.publish(false)).toBe(200);
  expect(await statuses("/ep5.html")).toEqual([200, 200]);
  expect(listedPaths(await (await get("/")).text())).toEqual(["ep5.html", "ep6.html"]);
  expect(await stub.publish(false)).toBe(204);
});

it("redirects.txt を版ごとに反映し、GET と HEAD の 301 でクエリを保持する", async () => {
  const stub = bindings.PUBLISHER.getByName(crypto.randomUUID());
  const xml = numberedFeed([numberedItem("one", { episode: 8 })]);
  vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(xml, { headers: { ETag: '"v1"' } }))
    .mockImplementation(async () => new Response(null, { status: 304 }));
  await tick();
  const initial = await numberedPaths(xml);

  await setRedirects(stub, `# 移行用\n/2024/11/ep8.html -> /${initial.get("one")}\n/legacy -> /\n`);
  expect(await stub.publish(false)).toBe(200);
  const moved = await get("/2024/11/ep8.html?ref=blog");
  expect(moved.status).toBe(301);
  expect(moved.headers.get("location")).toBe(`/${initial.get("one")}?ref=blog`);
  expect((await head("/2024/11/ep8.html")).status).toBe(301);
  const top = await get("/legacy?x=1");
  expect(top.status).toBe(301);
  expect(top.headers.get("location")).toBe("/?x=1");
  expect((await get("/2024/11/ep8.html")).headers.get("location")).toBe(`/${initial.get("one")}`);
  expect((await get("/2024/11/ep9.html")).status).toBe(404);

  await setRedirects(stub, "");
  expect(await stub.publish(false)).toBe(200);
  expect(await statuses("/2024/11/ep8.html")).toEqual([404, 404]);
  expect(await stub.publish(false)).toBe(204);

  await setRedirects(stub, `/${initial.get("one")} -> /${initial.get("one")}`);
  expect(await stub.publish(false)).toBe(422);
  const currentAfterInvalid = await (await env.SITE.get("current")).text();
  expect(currentAfterInvalid).not.toContain("redirects");
  await setRedirects(stub, "");
  expect(await stub.publish(false)).toBe(204);
});

it("転送先が未公開・非公開なら転送元も 404 になり、不正な転送は公開前に拒否する", async () => {
  const stub = bindings.PUBLISHER.getByName(crypto.randomUUID());
  const xml = numberedFeed([numberedItem("one", { episode: 8 })]);
  vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(xml, { headers: { ETag: '"v1"' } }))
    .mockImplementation(async () => new Response(null, { status: 304 }));
  await tick();
  const initial = await numberedPaths(xml);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});

  await setRedirects(stub, "/old -> /missing.html");
  expect(await stub.publish(false)).toBe(200);
  expect(await statuses("/old")).toEqual([404, 404]);

  await setRedirects(stub, `/old -> /${initial.get("one")}`);
  expect(await stub.publish(false)).toBe(200);
  expect(await statuses("/old")).toEqual([301, 301]);

  await configure(stub, { hiddenEpisodes: [`id:${(await parseFeed(xml)).episodes[0].key}`] });
  expect(await stub.publish(false)).toBe(200);
  expect(await statuses("/old")).toEqual([404, 404]);
  await configure(stub, {});
  expect(await stub.publish(false)).toBe(200);

  for (const invalid of [
    "/a -> /b\n/b -> /c",
    "/a -> /b\n/a -> /c",
    "/a -> /current",
    "/index.html -> /b",
    "/a -> https://evil.example/",
    `/${initial.get("one")} -> /b`,
  ]) {
    await setRedirects(stub, invalid);
    expect(await stub.publish(false)).toBe(422, invalid);
  }
  expect(log).toHaveBeenCalledWith(expect.stringContaining("redirects.txt"));
  expect(await statuses("/" + initial.get("one"))).toEqual([200, 200]);
  log.mockRestore();
  await setRedirects(stub, "");
  await tick();
});

const legacyFeedXml = (items) => `<rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>番組</title>${items.join("")}</channel></rss>`;
const legacyItem = (id, episode) => `<item><guid>${id}</guid><title>回${id}</title><pubDate>Thu, 01 Jan 2026 00:00:00 GMT</pubDate>${episode ? `<itunes:episode>${episode}</itunes:episode>` : ""}<enclosure url="https://audio.example.com/${id}.mp3"/></item>`;

it("旧形式の episodes.data（キーなし）から移行し、掲載外の回の改名も SQL に保存する", async () => {
  const stub = bindings.PUBLISHER.getByName(crypto.randomUUID());
  let xml = legacyFeedXml([legacyItem("live1", "1")]);
  vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(xml, { headers: { ETag: '"v1"' } }))
    .mockImplementationOnce(async () => new Response(xml, { headers: { ETag: '"v2"' } }))
    .mockImplementation(async () => new Response(null, { status: 304 }));

  for (const [id, title, episode] of [["live1", "回live1", "1"], ["past1", "回past1", "5"]]) {
    const legacyRow = {
      id,
      audio: `https://audio.example.com/${id}.mp3`,
      path: `episodes/${await digestKey(id)}.html`,
      title,
      description: `本文${id}`,
      date: "Thu, 01 Jan 2026 00:00:00 GMT",
    };
    await query(stub, "INSERT INTO episodes VALUES (?, ?)", id, JSON.stringify(legacyRow));
  }
  await query(
    stub,
    "INSERT INTO feed VALUES (1, ?, ?, 1)",
    JSON.stringify({ info: { title: "番組" }, order: ["live1", "past1"] }),
    JSON.stringify({ url: env.RSS_URL, etag: '"v0"', modified: null, parserVersion: 4 })
  );
  vi.spyOn(console, "log").mockImplementation(() => {});
  const errLog = vi.spyOn(console, "error").mockImplementation(() => {});

  await tick();
  const legacyRow1 = JSON.parse((await query(stub, "SELECT data FROM episodes WHERE id = 'live1'"))[0].data);
  const legacyRow2 = JSON.parse((await query(stub, "SELECT data FROM episodes WHERE id = 'past1'"))[0].data);
  expect(errLog).not.toHaveBeenCalledWith(expect.stringContaining("naming_missing_identifier"));
  expect(legacyRow1.key).toEqual(await digestKey("live1"));
  expect(legacyRow1.path).toBe("ep1.html");
  expect(legacyRow2.key).toEqual(await digestKey("past1"));
  expect(legacyRow2.path).toMatch(/^[0-9a-f]{12}\.html$/);

  expect(await statuses("/" + legacyRow2.path)).toEqual([200, 200]);

  xml = legacyFeedXml([legacyItem("live1", "1"), legacyItem("past1", "5")]);
  await tick();
  const reopenedRow2 = JSON.parse((await query(stub, "SELECT data FROM episodes WHERE id = 'past1'"))[0].data);
  expect(reopenedRow2.path).toBe("ep5.html");
  expect(await statuses("/ep5.html")).toEqual([200, 200]);

  vi.mocked(globalThis.fetch).mockImplementation(async () => new Response(null, { status: 304 }));
  await configure(stub, { episodeUrlPattern: "/p{episode}.html" });
  await tick();
  const renamedRow1 = JSON.parse((await query(stub, "SELECT data FROM episodes WHERE id = 'live1'"))[0].data);
  const renamedRow2 = JSON.parse((await query(stub, "SELECT data FROM episodes WHERE id = 'past1'"))[0].data);
  expect(renamedRow1.path).toBe("p1.html");
  expect(renamedRow2.path).toBe("p5.html");
  expect(await statuses("/p5.html")).toEqual([200, 200]);
  expect(await statuses("/ep5.html")).toEqual([404, 404]);
  expect(await statuses("/p1.html")).toEqual([200, 200]);
  errLog.mockRestore();
});

it("旧形式の版では従来の公開パスだけを直接取得でき、予期しないキーは 404 になる", async () => {
  const legacyVersion = "22222222-2222-4222-8222-222222222222";
  await env.SITE.put("current", legacyVersion);
  await env.SITE.put(`${legacyVersion}/index.html`, "<h1>legacy</h1>");
  await env.SITE.put(`${legacyVersion}/style.css`, "body{}");
  await env.SITE.put(`${legacyVersion}/episodes/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.html`, "<article>ep</article>");
  await env.SITE.put(`${legacyVersion}/manifest.json`, '{"format":2}');
  await env.SITE.put(`${legacyVersion}/current`, "stray");
  expect(await (await get("/")).text()).toBe("<h1>legacy</h1>");
  expect((await get("/style.css")).status).toBe(200);
  expect(await (await get("/episodes/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.html")).text()).toBe("<article>ep</article>");
  expect((await get("/manifest.json")).status).toBe(404);
  expect((await get("/current")).status).toBe(404);
  expect((await head(`/${legacyVersion}/index.html`)).status).toBe(404);
});

it("エンコードされた区切りを含む要求は転送せず、CSS への転送は設定時に拒否する", async () => {
  const stub = bindings.PUBLISHER.getByName(crypto.randomUUID());
  const xml = numberedFeed([numberedItem("one", { episode: 8 })]);
  vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(xml, { headers: { ETag: '"v1"' } }))
    .mockImplementation(async () => new Response(null, { status: 304 }));
  await tick();

  await setRedirects(stub, "/old/ep8.html -> /ep8.html");
  expect(await stub.publish(false)).toBe(200);
  const moved = await get("/old/ep8.html?ref=blog");
  expect(moved.status).toBe(301);
  expect(moved.headers.get("location")).toBe("/ep8.html?ref=blog");
  expect((await get("/old%2Fep8.html")).status).toBe(404);
  expect((await get("/old%2Fep8.html?ref=blog")).status).toBe(404);

  await setRedirects(stub, "/a -> /style.css");
  expect(await stub.publish(false)).toBe(422);
  expect(await statuses("/old/ep8.html")).toEqual([301, 301]);
  await setRedirects(stub, "");
  await tick();
  expect(await statuses("/old/ep8.html")).toEqual([404, 404]);
});

it("HEAD 応答は本文なしでヘッダを返し、上限超えの redirects.txt は 422 で前回版を維持する", async () => {
  const stub = bindings.PUBLISHER.getByName(crypto.randomUUID());
  const xml = numberedFeed([numberedItem("one", { episode: 8 })]);
  vi.spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => new Response(xml, { headers: { ETag: '"v1"' } }))
    .mockImplementation(async () => new Response(null, { status: 304 }));
  await tick();

  const headRes = await head("/ep8.html");
  expect(headRes.status).toBe(200);
  expect(headRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(headRes.headers.get("x-content-type-options")).toBe("nosniff");
  expect(await headRes.text()).toBe("");

  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const tooMany = Array.from({ length: 10001 }, (_, i) => `/old-${i}.html -> /ep8.html`).join("\n");
  await setRedirects(stub, tooMany);
  expect(await stub.publish(false)).toBe(422);
  expect(await statuses("/ep8.html")).toEqual([200, 200]);
  log.mockRestore();
});

it("v1.0.0 既存の schema_version 未存在データを無損失で 1 へ正規化し、認証付き GET /publish だけ実行状態を返す", async () => {
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => new AbortController().signal);
  const stub = bindings.PUBLISHER.getByName("show");
  const xml = numberedFeed([
    numberedItem("ep-a", { episode: 1 }),
    numberedItem("ep-b", { episode: 2 }),
  ]);
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));
  expect((await publish()).status).toBe(200);

  await query(stub, "DROP TABLE schema_version");
  expect(
    await query(stub, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_version'")
  ).toEqual([]);
  await evictDurableObject(stub);

  const unauthRes = await worker.fetch(new Request(`${origin}/publish`, { method: "GET" }), bindings);
  expect(unauthRes.status).toBe(404);
  expect(await unauthRes.text()).not.toContain("doSchemaVersion");

  const wrongRes = await worker.fetch(new Request(`${origin}/publish`, {
    method: "GET",
    headers: { authorization: "Bearer wrong-token" },
  }), bindings);
  expect(wrongRes.status).toBe(401);
  expect(await wrongRes.text()).not.toContain("doSchemaVersion");

  const authRes = await worker.fetch(new Request(`${origin}/publish`, {
    method: "GET",
    headers: { authorization: "Bearer local-test" },
  }), bindings);
  expect(authRes.status).toBe(200);
  expect(await authRes.json()).toEqual({
    workerBuildId: null,
    publisherBuildId: null,
    rssspoolVersion: null,
    compatibilityDate: null,
    doSchemaVersion: 1,
    targetSchemaVersion: 1,
    r2Format: 2,
    schemaCompatible: true,
  });

  expect((await query(stub, "SELECT version FROM schema_version WHERE id = 1"))[0].version).toBe(1);
  expect((await query(stub, "SELECT id, path FROM episode_paths ORDER BY id")).map((row) => [row.id, row.path])).toEqual([
    ["ep-a", "ep1.html"],
    ["ep-b", "ep2.html"],
  ]);
  expect((await publish()).status).toBe(200);
  expect(await statuses("/ep1.html")).toEqual([200, 200]);

  const legacyWorker = createWorker({ buildId: "new-build", rssspoolVersion: "1.1.0", compatibilityDate: "2026-12-28" });
  const legacyRes = await legacyWorker.fetch(new Request(`${origin}/publish`, {
    method: "GET",
    headers: { authorization: "Bearer local-test" },
  }), {
    ...bindings,
    PUBLISHER: {
      getByName: () => ({
        getStatus() {
          throw new Error("not implemented");
        },
        getBuildId() {
          return "legacy-build";
        },
      }),
    },
  });
  expect(legacyRes.status).toBe(200);
  expect(await legacyRes.json()).toEqual({
    workerBuildId: "new-build",
    publisherBuildId: "legacy-build",
  });
});

it("v1 → v2 → v3 の多段順方向マイグレーションは途中失敗でロールバックし、再起動後に残りステップから冪等に完了する", async () => {
  const stub = bindings.PUBLISHER.getByName("show");
  const xml = numberedFeed([numberedItem("ep-1", { episode: 1 })]);
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));
  expect((await publish()).status).toBe(200);

  await runInDurableObject(stub, async (_, state) => {
    expect(state.storage.sql.exec("SELECT version FROM schema_version WHERE id = 1").one().version).toBe(1);
    const executed = [];
    const FailingV3Publisher = createPublisher({
      config: {},
      custom: "",
      css: baseCss,
      buildId: "v3-build",
      rssspoolVersion: "1.2.0",
      compatibilityDate: "2026-12-28",
      targetSchemaVersion: 3,
      schemaMigrations: {
        2(sql) {
          executed.push(2);
          sql.exec("CREATE TABLE schema_v2_notes (id TEXT PRIMARY KEY, note TEXT NOT NULL)");
          sql.exec("INSERT INTO schema_v2_notes VALUES ('k1', 'migrated-v2')");
        },
        3(sql) {
          executed.push(3);
          sql.exec("CREATE TABLE schema_v3_marks (id TEXT PRIMARY KEY)");
          sql.exec("INSERT INTO schema_v3_marks VALUES ('m1')");
          throw new Error("step_3_failed");
        },
      },
    });

    let capturedError = null;
    let failPromise = Promise.resolve();
    const blockSpy = vi.spyOn(state, "blockConcurrencyWhile").mockImplementation((fn) => {
      failPromise = Promise.resolve().then(fn).catch((error) => {
        capturedError = error;
      });
      return failPromise;
    });
    new FailingV3Publisher(state, bindings);
    await failPromise;
    blockSpy.mockRestore();
    expect(capturedError?.message).toBe("step_3_failed");
    expect(executed).toEqual([2, 3]);
    expect(state.storage.sql.exec("SELECT version FROM schema_version WHERE id = 1").one().version).toBe(2);
    expect(state.storage.sql.exec("SELECT id, note FROM schema_v2_notes").toArray()).toEqual([
      { id: "k1", note: "migrated-v2" },
    ]);
    expect(
      state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'schema_v3_marks'").toArray()
    ).toEqual([]);

    const resumed = [];
    const FixedV3Publisher = createPublisher({
      config: {},
      custom: "",
      css: baseCss,
      buildId: "v3-build",
      rssspoolVersion: "1.2.0",
      compatibilityDate: "2026-12-28",
      targetSchemaVersion: 3,
      schemaMigrations: {
        2() {
          resumed.push(2);
        },
        3(sql) {
          resumed.push(3);
          sql.exec("CREATE TABLE schema_v3_marks (id TEXT PRIMARY KEY)");
          sql.exec("INSERT INTO schema_v3_marks VALUES ('m1')");
        },
      },
    });

    let initPromise = Promise.resolve();
    const okSpy = vi.spyOn(state, "blockConcurrencyWhile").mockImplementation((fn) => {
      initPromise = Promise.resolve().then(fn);
      return initPromise;
    });
    const instance1 = new FixedV3Publisher(state, bindings);
    await initPromise;
    expect(resumed).toEqual([3]);
    expect(state.storage.sql.exec("SELECT version FROM schema_version WHERE id = 1").one().version).toBe(3);
    expect(state.storage.sql.exec("SELECT id FROM schema_v3_marks").toArray()).toEqual([{ id: "m1" }]);
    expect(instance1.getStatus()).toEqual({
      buildId: "v3-build",
      rssspoolVersion: "1.2.0",
      compatibilityDate: "2026-12-28",
      doSchemaVersion: 3,
      targetSchemaVersion: 3,
      r2Format: 2,
      schemaCompatible: true,
    });

    resumed.length = 0;
    const instance2 = new FixedV3Publisher(state, bindings);
    await initPromise;
    okSpy.mockRestore();
    expect(resumed).toEqual([]);
    expect(instance2.getStatus().doSchemaVersion).toBe(3);
    expect(state.storage.sql.exec("SELECT id FROM episodes").toArray()).toEqual([{ id: "ep-1" }]);
  });
});

it("誤ダウングレード時は書き込み・公開を全拒否して schema_downgrade_rejected を記録し、R2 の GET/HEAD 配信は継続する", async () => {
  vi.spyOn(AbortSignal, "timeout").mockImplementation(() => new AbortController().signal);
  const stub = bindings.PUBLISHER.getByName("show");
  const xml = numberedFeed([numberedItem("ep-8", { episode: 8 })]);
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(xml));
  expect((await publish()).status).toBe(200);
  expect(await statuses("/")).toEqual([200, 200]);
  expect(await statuses("/ep8.html")).toEqual([200, 200]);
  const currentBefore = await (await env.SITE.get("current")).text();

  await query(stub, "INSERT OR REPLACE INTO schema_version VALUES (1, ?)", 2);
  await evictDurableObject(stub);

  const errLog = vi.spyOn(console, "error").mockImplementation(() => {});
  const putSpy = vi.spyOn(Object.getPrototypeOf(env.SITE), "put");

  const statusRes = await worker.fetch(new Request(`${origin}/publish`, {
    method: "GET",
    headers: { authorization: "Bearer local-test" },
  }), bindings);
  expect(statusRes.status).toBe(200);
  expect(await statusRes.json()).toEqual({
    workerBuildId: null,
    publisherBuildId: null,
    rssspoolVersion: null,
    compatibilityDate: null,
    doSchemaVersion: 2,
    targetSchemaVersion: 1,
    r2Format: 2,
    schemaCompatible: false,
  });
  expect(errLog).toHaveBeenCalledWith(expect.stringContaining("schema_downgrade_rejected"));

  const pubRes = await publish();
  expect(pubRes.status).toBe(426);
  await expect(tick()).rejects.toThrow("scheduled_publication_failed");
  await runInDurableObject(stub, (_, state) => state.storage.setAlarm(Date.now() + 1000));
  expect(await runDurableObjectAlarm(stub)).toBe(true);

  expect(putSpy).not.toHaveBeenCalled();
  expect(await (await env.SITE.get("current")).text()).toBe(currentBefore);
  expect((await query(stub, "SELECT version FROM schema_version WHERE id = 1"))[0].version).toBe(2);
  expect(await statuses("/")).toEqual([200, 200]);
  expect(await statuses("/ep8.html")).toEqual([200, 200]);
  expect(await (await get("/ep8.html")).text()).toContain("回ep-8");
  errLog.mockRestore();
});
