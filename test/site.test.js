import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { mergeEpisodes, parseBuildDate, parseFeed, parseFeedDocument } from "../src/feed.js";
import { appearance, episodePage, indexPage, pages } from "../src/site.js";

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

test("番組名と配色を表示時だけ変更し、追加 CSS を最後に適用する", async () => {
  const show = await parseFeed(feed);
  const base = "small { color: red; }";
  const custom = "small { color: blue; }";
  const defaults = appearance({}, base, "");
  assert.equal(defaults.css, base);
  assert.deepEqual([...pages(show, defaults)], [...pages(show)]);
  const theme = appearance({ title: "A & <B>", accentColor: "#245abc" }, base, custom);
  assert.equal(theme.css, `${base}\n:root { --accent: #245abc; }\n${custom}`);
  const [home, episode] = pages(show, theme);
  assert.match(home.content, /<h1>A &amp; &lt;B&gt;<\/h1>/);
  assert.match(episode.content, /<title>日本語の回 \| A &amp; &lt;B&gt;<\/title>/);
  assert.equal(episode.path, show.episodes[0].path);
  assert.ok(episode.content.includes("https://example.org/1.mp3?a=1&amp;b=2"));
  assert.equal(show.title, "番組");
});

test("表示設定の形式と項目名を検証する", () => {
  for (const value of [null, [], true, { title: " " }, { title: 5 }, { color: "red" },
    { accentColor: ["#123abc"] }, { accentColor: "#123abc;}" },
    { hiddenEpisodes: "episodes/0123456789abcdef0123456789abcdef.html" },
    { hiddenEpisodes: null },
    { hiddenEpisodes: [123] },
    { hiddenEpisodes: ["/episodes/0123456789abcdef0123456789abcdef.html"] },
    { hiddenEpisodes: ["episodes/0123456789ABCDEF0123456789abcdef.html"] },
    { hiddenEpisodes: ["episodes/0123456789abcdef0123456789abcde.html"] },
    { hiddenEpisodes: ["episodes/0123456789abcdef0123456789abcdef0.html"] },
    { hiddenEpisodes: ["../episodes/0123456789abcdef0123456789abcdef.html"] },
    { hiddenEpisodes: ["index.html"] },
    { hiddenEpisodes: ["episodes/0123456789abcdef0123456789abcdef.html "] }]) {
    assert.throws(() => appearance(value, "", ""), /rssspool.json/);
  }
  const pathA = "episodes/0123456789abcdef0123456789abcdef.html";
  const pathB = "episodes/fedcba9876543210fedcba9876543210.html";
  assert.deepEqual(appearance({}, "", "").hiddenEpisodes, []);
  assert.deepEqual(appearance({ hiddenEpisodes: [] }, "", "").hiddenEpisodes, []);
  assert.deepEqual(
    appearance({ hiddenEpisodes: [pathB, pathA, pathB] }, "", "").hiddenEpisodes,
    [pathA, pathB]
  );
});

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
  const settings = `${cwd}/rssspool.json`;
  await writeFile(settings, "{}");
  await writeFile(`${cwd}/custom.css`, "");
  await run();
  const [episode] = await readdir(`${output}/episodes`);
  await writeFile(settings, JSON.stringify({ title: "夜のラジオ", accentColor: "#245abc" }));
  await writeFile(`${cwd}/custom.css`, "small { color: purple; }");
  body = feed.replace("日本語の回", "修正後");
  await run();
  assert.match(await read(`episodes/${episode}`), /修正後/);
  assert.deepEqual((await readdir(output)).sort(), [".rssspool", "episodes", "index.html", "style.css"]);
  const snapshot = () => Promise.all(["index.html", "style.css", `episodes/${episode}`].map(read));
  const before = await snapshot();
  assert.match(before[0], /夜のラジオ/);
  assert.match(before[1], /#245abc.*small \{ color: purple; \}/s);
  assert.match(before[2], /夜のラジオ/);
  await writeFile(settings, '{"accentColor":"red"}');
  await assert.rejects(run(), /accentColor/);
  assert.deepEqual(await snapshot(), before);
  await writeFile(settings, '{"hiddenEpisodes":"invalid"}');
  await assert.rejects(run(), /hiddenEpisodes/);
  assert.deepEqual(await snapshot(), before);
  await writeFile(settings, '{"hiddenEpisodes":["episodes/0123456789ABCDEF0123456789abcdef.html"]}');
  await assert.rejects(run(), /hiddenEpisodes/);
  assert.deepEqual(await snapshot(), before);
  await writeFile(settings, JSON.stringify({
    title: "夜のラジオ",
    accentColor: "#245abc",
    hiddenEpisodes: ["episodes/00000000000000000000000000000000.html"],
  }));
  await run();
  assert.deepEqual(await snapshot(), before);
  await writeFile(settings, "{}");
  body = "";
  await assert.rejects(run(), /HTTP 500/);
  assert.deepEqual(await snapshot(), before);
  body = "<rss>";
  await assert.rejects(run(), /XML/);
  assert.deepEqual(await snapshot(), before);
});

test("分割描画とローカル生成のパス、順序、HTML が一致する", async () => {
  const show = await parseFeed(feed.replace(item, item + item.replace("001", "002")));
  const { episodes, ...info } = show;
  for (const theme of [{}, { title: "別名" }]) {
    const split = [indexPage(show, theme), ...episodes.map(e => episodePage(info, e, theme))];
    assert.deepEqual(split.map(p => p.path), ["index.html", ...episodes.map(e => e.path)]);
    assert.deepEqual(split, [...pages(show, theme)]);
  }
});

test("hiddenEpisodes で先頭回と全回を除外し、残存ファイルを解消して解除時に同じ URL へ戻す", async (t) => {
  const twoFeed = feed.replace(
    item,
    `<item><guid isPermaLink="false">002</guid><title>先頭回</title><enclosure url="https://example.org/2.mp3"/></item>${item}`
  );
  const show = await parseFeed(twoFeed);
  const [first, second] = show.episodes;
  const cwd = await mkdtemp(`${tmpdir()}/rssspool-hidden-`);
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const server = createServer((_, response) => {
    response.statusCode = 200;
    response.end(twoFeed);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const cli = fileURLToPath(new URL("../src/generate.js", import.meta.url));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const run = () => promisify(execFile)(process.execPath, [cli, url], { cwd });
  const output = `${cwd}/dist`;
  const settings = `${cwd}/rssspool.json`;
  await writeFile(`${cwd}/custom.css`, "");

  await writeFile(settings, "{}");
  await run();
  assert.deepEqual(
    (await readdir(`${output}/episodes`)).sort(),
    [first.path.slice(9), second.path.slice(9)].sort()
  );

  await writeFile(settings, JSON.stringify({ hiddenEpisodes: [first.path] }));
  await run();
  assert.deepEqual(await readdir(`${output}/episodes`), [second.path.slice(9)]);
  const hideFirstHtml = await readFile(`${output}/index.html`, "utf8");
  assert.ok(!hideFirstHtml.includes(first.path));
  assert.match(hideFirstHtml, new RegExp(`class="listen" href="${second.path}"`));
  assert.match(hideFirstHtml, /<h2>エピソード<span>1<\/span><\/h2>/);

  await writeFile(settings, JSON.stringify({ hiddenEpisodes: [first.path, second.path] }));
  await run();
  assert.deepEqual(await readdir(`${output}/episodes`), []);
  const hideAllHtml = await readFile(`${output}/index.html`, "utf8");
  assert.match(hideAllHtml, /<h1>番組<\/h1>/);
  assert.ok(!hideAllHtml.includes('class="listen"'));
  assert.ok(!hideAllHtml.includes("episodes/"));
  assert.match(hideAllHtml, /<h2>エピソード<span>0<\/span><\/h2>/);
  assert.ok((await readFile(`${output}/style.css`, "utf8")).includes("box-sizing"));

  await writeFile(settings, JSON.stringify({ hiddenEpisodes: [] }));
  await run();
  assert.deepEqual(
    (await readdir(`${output}/episodes`)).sort(),
    [first.path.slice(9), second.path.slice(9)].sort()
  );
  const restoredHtml = await readFile(`${output}/index.html`, "utf8");
  assert.match(restoredHtml, new RegExp(`class="listen" href="${first.path}"`));
  assert.match(await readFile(`${output}/${first.path}`, "utf8"), /先頭回/);
});

test("CDATA と XML エスケープのリンク範囲は改行と空白を整えた本文に対応する", async () => {
  const html = ' <p>🎧&nbsp;紹介</p><br><br><a title=">" href="https://example.org/?x=1&amp;y=2"><b>参考</b>資料</a><br>終 ';
  const escaped = html.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  for (const value of [`<![CDATA[${html}]]>`, escaped]) {
    const show = await parseFeed(`<rss><channel><title>番組</title>
      <description><![CDATA[<a href="https://example.org">紹介</a><br>本文]]></description>
      <item><title>回</title><guid>1</guid><itunes:summary>${value}</itunes:summary>
      <content:encoded>予備</content:encoded></item></channel></rss>`);
    const [episode] = show.episodes;
    assert.equal(episode.description, "🎧 紹介\n\n参考資料\n終");
    assert.deepEqual(episode.links, [{ start: 7, end: 11, href: "https://example.org/?x=1&y=2" }]);
    assert.equal(show.description, "紹介\n本文");
    assert.doesNotMatch(indexPage(show).content, /example.org/);
  }
});

async function renderDescription(html) {
  const show = await parseFeed(feed.replace(/<!\[CDATA\[.*?\]\]>/, `<![CDATA[${html}]]>`));
  return episodePage(show, show.episodes[0]).content;
}

test("本文の URL は対応する括弧とクエリを保ち、外の句読点を除く", async () => {
  const html = await renderDescription("資料（https://example.org/a(b)?x=1&y=2#top）。<br>(http://example.org/b).、https://example.org/c！");
  const first = "https://example.org/a(b)?x=1&amp;y=2#top";
  assert.ok(html.includes(`資料（<a href="${first}">${first}</a>）。\n` +
    '(<a href="http://example.org/b">http://example.org/b</a>).、<a href="https://example.org/c">https://example.org/c</a>！'));
});

test("既存リンクは属性を引き継がず、表示 URL と無効なリンクを再リンクしない", async () => {
  const invalid = ["javascript:alert(1)", "data:text/html,abc", "/path", "//example.org",
    "https://user:pass@example.org", "https:example.org", "https:///a", "http://[bad", "https://bad host"];
  const html = await renderDescription(
    '<a onclick="alert(1)" href="https://example.org/?x=1&amp;y=2" target="_blank">https://label.org</a>' +
    invalid.map(url => `<a href='${url}'>https://invalid.org</a>`).join(" ") +
    ' <a data-href="https://other.org">表示</a> https://user@example.org http://[bad');
  assert.deepEqual(html.match(/<a href="https?:.*?<\/a>/g),
    ['<a href="https://example.org/?x=1&amp;y=2">https://label.org</a>']);
  assert.equal(html.match(/https:\/\/invalid.org/g).length, invalid.length);
  assert.doesNotMatch(html, /onclick|target=|data-href|javascript:|data:text/);
  assert.match(html, /表示 https:\/\/user@example.org http:\/\/\[bad/);
});

test("channel/lastBuildDate を描画入力と分けて UTC ミリ秒に正規化する", async () => {
  const now = Date.UTC(2026, 11, 31, 12, 0, 0);
  const expected = Date.UTC(2026, 11, 31, 12, 0, 0);

  for (const value of [
    "Thu, 31 Dec 2026 12:00:00 GMT",
    "Thu, 31 Dec 2026 12:00:00 UTC",
    "Thu, 31 Dec 2026 12:00:00 +0000",
    "Thu, 31 Dec 2026 21:00:00 +0900",
    "Thu, 31 Dec 2026 07:00:00 -0500",
    "Thu, 31 Dec 2026 07:00:00 EST",
    "31 Dec 26 12:00 GMT",
    "2026-12-31T12:00:00Z",
    "2026-12-31T21:00:00+09:00",
  ]) {
    assert.equal(parseBuildDate(value, now), expected, value);
  }

  assert.equal(parseBuildDate("Thu, 31 Dec 2026 12:15:00 GMT", now), now + 15 * 60 * 1000);
  assert.equal(parseBuildDate("Thu, 31 Dec 2026 12:15:01 GMT", now), null);
  assert.equal(parseBuildDate("2026-12-31T12:15:00.000Z", now), now + 15 * 60 * 1000);
  assert.equal(parseBuildDate("2026-12-31T12:15:00.001Z", now), null);

  for (const invalid of [
    undefined,
    null,
    "",
    "   ",
    "invalid date",
    "2026-12-31",
    "2026-12-31T12:00:00",
    "Thu, 31 Dec 2026 12:00:00",
    "Thu, 31 Dec 2026 12:00:00 JST",
    "Thu, 31 Dec 2026 12:00:00 +2400",
    "Thu, 31 Dec 2026 12:00:00 +0960",
    "Thu, 31 Dec 2026 24:00:00 GMT",
    "Sat, 29 Feb 2026 12:00:00 GMT",
    "2026-02-29T12:00:00Z",
    "2026-13-01T12:00:00Z",
  ]) {
    assert.equal(parseBuildDate(invalid, now), null, String(invalid));
  }

  const withBuildDate = `<rss version="2.0"><channel><title>番組</title>
    <lastBuildDate>Thu, 31 Dec 2026 21:00:00 +0900</lastBuildDate>
    <item><guid>001</guid><title>回</title><pubDate>Thu, 31 Dec 2026 23:00:00 +0900</pubDate>
    <enclosure url="https://example.org/1.mp3"/></item></channel></rss>`;
  const withoutBuildDate = `<rss version="2.0"><channel><title>番組</title>
    <pubDate>Thu, 31 Dec 2026 21:00:00 +0900</pubDate>
    <item><guid>001</guid><title>回</title><pubDate>Thu, 31 Dec 2026 23:00:00 +0900</pubDate>
    <lastBuildDate>Thu, 31 Dec 2026 21:00:00 +0900</lastBuildDate>
    <enclosure url="https://example.org/1.mp3"/></item></channel></rss>`;

  const doc1 = await parseFeedDocument(withBuildDate, now);
  const doc2 = await parseFeedDocument(withoutBuildDate, now);
  assert.equal(doc1.lastBuildDate, expected);
  assert.equal(doc2.lastBuildDate, null);
  assert.equal("lastBuildDate" in doc1.show, false);
  assert.deepEqual(doc1.show, doc2.show);
  assert.equal(doc1.show.episodes[0].date, "Thu, 31 Dec 2026 23:00:00 +0900");
});
