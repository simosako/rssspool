import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { mergeEpisodes, parseFeed } from "../src/feed.js";
import { pages } from "../src/site.js";

test("最新の掲載順に続けて過去回を残し、再掲載時は既存の回を更新する", async () => {
  const saved = [{ id: "b" }, { id: "a" }];
  const merged = mergeEpisodes([{ id: "c" }, { id: "b" }], saved);
  assert.deepEqual(merged.map(({ id }) => id), ["c", "b", "a"]);
  assert.deepEqual(mergeEpisodes([{ id: "a", title: "訂正" }], merged),
    [{ id: "a", title: "訂正" }, { id: "c" }, { id: "b" }]);
});

test("GUID がない回は音源 URL が同じなら重複しない", async () => {
  const { episodes } = await parseFeed(`<rss><channel><title>番組</title><item>
    <title>A</title><enclosure url="https://example.org/a.mp3"/></item></channel></rss>`);
  assert.equal(episodes[0].id, "https://example.org/a.mp3");
  assert.deepEqual(mergeEpisodes(episodes, episodes), episodes);
});

const item = `<item>
  <guid isPermaLink="false">001</guid><title>日本語の回</title>
  <description><![CDATA[<p>開始</p><img src=x onerror=alert(1)>終了]]></description>
  <enclosure url="https://example.org/1.mp3?a=1&amp;b=2"/>
</item>`;
const feed = `<rss version="2.0"><channel><title>番組</title>${item}</channel></rss>`;

test("画像なしの日本語番組とタイトル変更後の URL", async () => {
  const show = await parseFeed(feed);
  assert.equal(show.title, "番組");
  assert.equal(show.cover, undefined);
  assert.equal(show.episodes[0].id, "001");
  assert.equal(show.episodes[0].title, "日本語の回");
  const updated = await parseFeed(feed.replace(item,
    `<item><title>新着</title><enclosure url="https://example.org/2.mp3"/></item>${item.replace("日本語", "修正")}`));
  assert.equal(updated.episodes[1].path, show.episodes[0].path);
  assert.notEqual(updated.episodes[0].path, show.episodes[0].path);
});

test("危険な URL と不正な入力を除外する", async () => {
  const unsafe = feed.replace("<channel>", '<channel><image><url>javascript:alert(1)</url></image>')
    .replace("https://example.org/", "data:");
  const show = await parseFeed(unsafe);
  assert.equal(show.cover, undefined);
  assert.equal(show.episodes[0].audio, undefined);
  await assert.rejects(parseFeed(feed.replace(item, item + item)), /重複/);
  await assert.rejects(parseFeed(`<!DOCTYPE rss>${feed}`), /XML/);
});

test("一覧と詳細を相互に参照し、説明と音源を安全に表示する", async () => {
  const show = await parseFeed(feed.replace("日本語の回", "&lt;script&gt;"));
  const [home, detail] = pages(show);
  assert.equal(home.path, "index.html");
  assert.ok(home.content.includes(`href="${detail.path}"`));
  assert.match(detail.content, /href="\.\.\/index.html"/);
  assert.match(detail.content, /href="\.\.\/style.css"/);
  assert.match(detail.content, /開始\s+終了/);
  assert.doesNotMatch(home.content + detail.content, /<script>|onerror/);
  assert.match(detail.content, /&lt;script&gt;/);
  assert.match(detail.content, /<audio controls[^>]*src="https:\/\/example.org\/1.mp3\?a=1&amp;b=2"/);
});

test("CLI は再生成でき、取得・解析失敗時は前回の出力を保持する", async (t) => {
  const cwd = await mkdtemp(`${tmpdir()}/rssspool-`);
  t.after(() => rm(cwd, { recursive: true, force: true }));
  let body = feed;
  const server = createServer((request, response) => {
    response.statusCode = body ? 200 : 500;
    response.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const cli = fileURLToPath(new URL("../src/generate.js", import.meta.url));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const run = () => promisify(execFile)(process.execPath, [cli, url], { cwd });
  const output = `${cwd}/dist`;
  const read = (path) => readFile(`${output}/${path}`, "utf8");
  await run();
  const [episode] = await readdir(`${output}/episodes`);
  body = feed.replace("日本語の回", "修正後");
  await run();
  assert.match(await read(`episodes/${episode}`), /修正後/);
  assert.deepEqual((await readdir(output)).sort(), [".rssspool", "episodes", "index.html", "style.css"]);
  const snapshot = () => Promise.all(["index.html", "style.css", `episodes/${episode}`].map(read));
  const before = await snapshot();
  body = "";
  await assert.rejects(run(), /HTTP 500/);
  assert.deepEqual(await snapshot(), before);
  body = "<rss>";
  await assert.rejects(run(), /XML/);
  assert.deepEqual(await snapshot(), before);
});
