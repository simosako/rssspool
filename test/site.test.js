import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Parser } from "htmlparser2";
import { descriptionParts } from "../src/description.js";
import { mergeEpisodes, parseFeed, parseFeedDocument, requestFeed } from "../src/feed.js";
import { parseBuildDate } from "../src/naming.js";
import { appearance, episodePage, listPath, listPathPattern, listPage, paginate, pages, visibleEpisodes } from "../src/site.js";
import { listedPaths, startTestServer } from "./helpers.js";

test("RSS の 304 は条件付き取得でのみ未変更として扱う", async (t) => {
  const url = "https://example.org/podcast.xml";
  const requests = [];
  t.mock.method(globalThis, "fetch", async (_, { headers }) => {
    requests.push(Object.fromEntries(headers));
    return new Response(null, { status: 304 });
  });
  const etag = '"episode-37"';
  const modified = "Wed, 30 Dec 2026 22:28:57 GMT";
  await assert.rejects(requestFeed(url), /HTTP 304/);
  assert.equal(await requestFeed(url, { etag, modified }), null);
  assert.equal(await requestFeed(url, { modified }), null);
  assert.deepEqual(requests, [{}, { "if-none-match": etag }, { "if-modified-since": modified }]);
});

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
    { hiddenEpisodes: ["episodes/0123456789abcdef0123456789abcdef.html "] },
    { hiddenEpisodes: ["id:0123456789abcdef0123456789abcde"] },
    { hiddenEpisodes: ["id:0123456789ABCDEF0123456789abcdef"] },
    { hiddenEpisodes: ["id:"] },
    { episodeUrlPattern: "ep{id}.html" },
    { episodeUrlPattern: "/{id}.htm" },
    { episodeUrlPattern: "/.html" },
    { episodeUrlPattern: "/{unknown}.html" },
    { episodeUrlPattern: "/{Episode}.html" },
    { episodeUrlPattern: "/{id}.html?x=1" },
    { episodeUrlPattern: "/{id}.html#top" },
    { episodeUrlPattern: "/https://evil.example/{id}.html" },
    { episodeUrlPattern: "/../{id}.html" },
    { episodeUrlPattern: "/./{id}.html" },
    { episodeUrlPattern: "/a%2F{id}.html" },
    { episodeUrlPattern: "/a\\b{id}.html" },
    { episodeUrlPattern: "/index.html" },
    { episodeUrlPattern: "/style.css" },
    { episodeUrlPattern: "/{id}" },
    { episodeUrlPattern: "https://evil.example/{id}.html" },
    { episodeUrlPattern: 123 },
    { episodeUrlPattern: null },
    { episodeUrlPattern: [] },
    { siteUrl: null },
    { siteUrl: 123 },
    { siteUrl: ["https://podcast.example.com"] },
    { siteUrl: "" },
    { siteUrl: "   " },
    { siteUrl: "http://podcast.example.com" },
    { siteUrl: "https://user:pass@podcast.example.com" },
    { siteUrl: "https://user@podcast.example.com" },
    { siteUrl: "https://@podcast.example.com" },
    { siteUrl: "https://podcast.example.com/show" },
    { siteUrl: "https://podcast.example.com/show/" },
    { siteUrl: "https://podcast.example.com//" },
    { siteUrl: "https://podcast.example.com?a=1" },
    { siteUrl: "https://podcast.example.com?" },
    { siteUrl: "https://podcast.example.com#top" },
    { siteUrl: "https://podcast.example.com#" },
    { siteUrl: "https://podcast.example.com/?" },
    { siteUrl: "https://podcast.example.com/#" },
    { siteUrl: " https://podcast.example.com " },
    { siteUrl: "https:///podcast.example.com" },
    { siteUrl: "https:podcast.example.com" },
    { siteUrl: "https://podcast.example.com\\" },
    { podcastLabel: null },
    { podcastLabel: true },
    { podcastLabel: false },
    { podcastLabel: 123 },
    { podcastLabel: ["Radio"] },
    { podcastLabel: { text: "Radio" } },
    { episodesPerPage: 0 },
    { episodesPerPage: -1 },
    { episodesPerPage: 1.5 },
    { episodesPerPage: 2 ** 53 },
    { episodesPerPage: Number.MAX_SAFE_INTEGER + 2 },
    { episodesPerPage: "25" },
    { episodesPerPage: true },
    { episodesPerPage: null },
    { episodesPerPage: [] },
    { episodesPerPage: [25] },
    { episodesPerPage: { count: 25 } },
    { language: null },
    { language: "" },
    { language: " " },
    { language: "ja-JP" },
    { language: "en-US" },
    { language: "JA" },
    { language: "EN" },
    { language: "fr" },
    { language: 123 },
    { language: true },
    { language: ["ja"] },
    { language: { code: "ja" } }]) {
    assert.throws(() => appearance(value, "", ""), /rssspool.json/);
  }
  assert.throws(() => appearance({ siteUrl: "http://podcast.example.com" }, "", ""), /siteUrl/);
  assert.throws(() => appearance({ podcastLabel: 123 }, "", ""), /podcastLabel/);
  assert.throws(() => appearance({ episodesPerPage: "25" }, "", ""), /episodesPerPage/);
  assert.throws(() => appearance({ language: "ja-JP" }, "", ""), /language/);
  assert.equal("language" in appearance({}, "", ""), false);
  assert.equal(appearance({ language: "en" }, "", "").language, "en");
  assert.equal(appearance({ language: "ja" }, "", "").language, "ja");
  const pathA = "episodes/0123456789abcdef0123456789abcdef.html";
  const pathB = "episodes/fedcba9876543210fedcba9876543210.html";
  const keyA = "id:0123456789abcdef0123456789abcdef";
  const keyB = "id:fedcba9876543210fedcba9876543210";
  assert.deepEqual(appearance({}, "", "").hiddenEpisodes, []);
  assert.deepEqual(appearance({ hiddenEpisodes: [] }, "", "").hiddenEpisodes, []);
  assert.deepEqual(
    appearance({ hiddenEpisodes: [pathB, pathA, pathB] }, "", "").hiddenEpisodes,
    [keyA, keyB]
  );
  assert.deepEqual(
    appearance({ hiddenEpisodes: [pathA, keyA, keyB] }, "", "").hiddenEpisodes,
    [keyA, keyB]
  );
  assert.equal("episodeUrlPattern" in appearance({}, "", ""), false);
  assert.equal(appearance({ episodeUrlPattern: "/{year}/{month}/ep{episode}.html" }, "", "").episodeUrlPattern, "/{year}/{month}/ep{episode}.html");
  assert.equal(appearance({}, "", "").siteUrl, undefined);
  assert.equal(appearance({ siteUrl: "https://podcast.example.com" }, "", "").siteUrl, "https://podcast.example.com");
  assert.equal(appearance({ siteUrl: "https://podcast.example.com/" }, "", "").siteUrl, "https://podcast.example.com");
  assert.equal(appearance({ siteUrl: "https://PODCAST.EXAMPLE.COM:443/" }, "", "").siteUrl, "https://podcast.example.com");
  assert.equal(appearance({ siteUrl: "https://podcast.example.com:8443/" }, "", "").siteUrl, "https://podcast.example.com:8443");
  assert.equal("podcastLabel" in appearance({}, "", ""), false);
  assert.equal("podcastLabel" in appearance({ podcastLabel: "PODCAST" }, "", ""), false);
  assert.equal("podcastLabel" in appearance({ podcastLabel: "  PODCAST\t\n" }, "", ""), false);
  assert.equal(appearance({ podcastLabel: "podcast" }, "", "").podcastLabel, "podcast");
  assert.equal(appearance({ podcastLabel: "  Radio & <音声>  " }, "", "").podcastLabel, "Radio & <音声>");
  assert.equal(appearance({ podcastLabel: "" }, "", "").podcastLabel, "");
  assert.equal(appearance({ podcastLabel: " \t\n " }, "", "").podcastLabel, "");
  assert.equal("episodesPerPage" in appearance({}, "", ""), false);
  assert.equal(appearance({ episodesPerPage: 25 }, "", "").episodesPerPage, 25);
  assert.equal(appearance({ episodesPerPage: 1 }, "", "").episodesPerPage, 1);
  assert.equal(appearance({ episodesPerPage: Number.MAX_SAFE_INTEGER }, "", "").episodesPerPage, Number.MAX_SAFE_INTEGER);
});

function syntheticShow(count) {
  return {
    title: "合成番組",
    description: "番組の紹介",
    author: "演者",
    cover: "https://img.example.com/show.png",
    episodes: Array.from({ length: count }, (_, index) => ({
      id: `ep-${index}`,
      key: index.toString(16).padStart(32, "0"),
      path: `episodes/${index.toString(16).padStart(32, "0")}.html`,
      title: `第${index}回`,
      description: `本文${index}`,
      date: "Thu, 01 Jan 2026 00:00:00 GMT",
      audio: `https://audio.example.com/${index}.mp3`,
    })),
  };
}

test("公開回を指定件数で重複・欠落なく分割し、先頭は index.html・以降は page-N.html にする", () => {
  const ranges = (lists) => lists.flatMap(({ start, end }) => Array.from({ length: end - start }, (_, index) => start + index));
  for (const [total, perPage, expected] of [
    [0, 2, [[]]],
    [1, 2, [[0]]],
    [2, 2, [[0, 1]]],
    [3, 2, [[0, 1], [2]]],
    [5, 2, [[0, 1], [2, 3], [4]]],
    [4, 4, [[0, 1, 2, 3]]],
    [5, undefined, [[0, 1, 2, 3, 4]]],
    [0, undefined, [[]]],
    [5, 1, [[0], [1], [2], [3], [4]]],
    [500, 25, Array.from({ length: 20 }, (_, index) => Array.from({ length: 25 }, (_, i) => index * 25 + i))],
  ]) {
    const lists = paginate(total, perPage);
    assert.deepEqual(lists.map((list) => Array.from({ length: list.end - list.start }, (_, index) => list.start + index)), expected);
    assert.ok(lists.every(({ pages }) => pages === lists.length), `${total}/${perPage}`);
    assert.ok(lists.every(({ total: count }) => count === total));
    assert.deepEqual(ranges(lists), Array.from({ length: total }, (_, index) => index));
    assert.deepEqual(lists.map(({ page }) => listPath(page)),
      expected.map((_, index) => (index === 0 ? "index.html" : `page-${index + 1}.html`)));
  }
  for (const canonical of ["page-2.html", "page-9.html", "page-10.html", "page-99.html", "page-100.html", "page-1234567890.html"]) {
    assert.equal(listPathPattern.test(canonical), true, canonical);
  }
  for (const invalid of ["page-0.html", "page-1.html", "page-01.html", "page-02.html", "page-2.htm", "page-2.html.html", "page-.html", "page-2.html/", "/page-2.html", "Page-2.html", "page-2.HTML", "page-+2.html", "page-٢.html", "page- 2.html", "page-2 .html", "index.html", "episodes/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.html"]) {
    assert.equal(listPathPattern.test(invalid), false, invalid);
  }
});

test("分割した一覧に移動・現在位置・総ページ数を出し、トップの総件数と再生案内と共有情報を保つ", async () => {
  const letters = ["A", "B", "C", "D", "E", "F"];
  const xml = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>分割番組</title><description>番組の紹介</description><itunes:author>演者</itunes:author>
    <itunes:image href="https://img.example.com/show.png"/>
    ${letters.map((letter) => `<item><guid>${letter}</guid><title>${letter}</title><description>本文${letter}</description><enclosure url="https://audio.example.com/${letter}.mp3"/></item>`).join("")}
  </channel></rss>`;
  const show = await parseFeed(xml);
  const [a, b, c, d, e, f] = show.episodes;
  const base = { siteUrl: "https://podcast.example.com", hiddenEpisodes: [`id:${a.key}`] };
  const theme = appearance({ ...base, episodesPerPage: 2, language: "ja" }, "", "");
  const output = [...pages(show, theme)];
  assert.deepEqual(output.map(({ path }) => path), ["index.html", "page-2.html", "page-3.html", b.path, c.path, d.path, e.path, f.path]);
  const [home, second, third] = output;
  assert.deepEqual(listedPaths(home.content), [b.path, c.path]);
  assert.deepEqual(listedPaths(second.content), [d.path, e.path]);
  assert.deepEqual(listedPaths(third.content), [f.path]);
  assert.match(home.content, /<h2>エピソード<span>5<\/span><\/h2>/);
  assert.match(home.content, new RegExp(`class="listen" href="${b.path}"`));
  assert.doesNotMatch(home.content, new RegExp(a.path));

  assert.match(home.content, /<nav class="pages" aria-label="ページ移動"><span aria-current="page">1 \/ 3<\/span><a href="page-2\.html" rel="next">次へ<\/a><a href="page-3\.html" rel="last">末尾<\/a><\/nav><ol>/);
  assert.match(second.content, /<nav class="pages" aria-label="ページ移動"><a href="index\.html" rel="prev">前へ<\/a><span aria-current="page">2 \/ 3<\/span><a href="page-3\.html" rel="next">次へ<\/a><\/nav><ol>/);
  assert.match(third.content, /<nav class="pages" aria-label="ページ移動"><a href="index\.html" rel="first">先頭<\/a><a href="page-2\.html" rel="prev">前へ<\/a><span aria-current="page">3 \/ 3<\/span><\/nav><ol>/);
  assert.match(third.content, /<nav><a href="index\.html">←　<img src="https:\/\/img\.example\.com\/show\.png"[^>]*>分割番組<\/a><\/nav><h1>エピソード<\/h1>/);
  assert.match(second.content, /<title>分割番組 \(2\/3\)<\/title>/);
  assert.match(second.content, /<link rel="stylesheet" href="style\.css"\/>/);
  assert.doesNotMatch(second.content + third.content, /<header|<small|class="listen"|<h2|演者|<audio/);

  const secondHead = parseHeadMeta(second.content);
  assert.deepEqual(secondHead.eventAttrs, []);
  for (const [key, count] of secondHead.counts) assert.equal(count, 1, key);
  assert.equal(secondHead.meta.get("og:type"), "website");
  assert.equal(secondHead.meta.get("og:site_name"), "分割番組");
  assert.equal(secondHead.meta.get("og:title"), "分割番組 (2/3)");
  assert.equal(secondHead.meta.get("og:description"), "番組の紹介");
  assert.equal(secondHead.meta.get("og:image"), "https://img.example.com/show.png");
  assert.equal(secondHead.meta.get("og:url"), "https://podcast.example.com/page-2.html");
  assert.equal(secondHead.meta.get("twitter:card"), "summary");
  assert.equal(secondHead.meta.get("twitter:title"), secondHead.meta.get("og:title"));
  assert.equal(secondHead.meta.get("twitter:description"), secondHead.meta.get("og:description"));
  assert.equal(secondHead.meta.get("twitter:image"), secondHead.meta.get("og:image"));
  assert.equal(parseHeadMeta(third.content).meta.get("og:url"), "https://podcast.example.com/page-3.html");

  const [fullHome, fullEpisode] = pages(show, appearance({ ...base, language: "ja" }, "", ""));
  const header = (html) => html.slice(0, html.indexOf("<ol>")).replace(/<nav class="pages"[^>]*>.*<\/nav>/, "");
  assert.equal(header(home.content), fullHome.content.slice(0, fullHome.content.indexOf("<ol>")));
  const homeHead = parseHeadMeta(home.content);
  assert.equal(homeHead.meta.get("og:title"), "分割番組");
  assert.equal(homeHead.meta.get("og:url"), "https://podcast.example.com/");
  assert.match(home.content, /<small>PODCAST<\/small>/);
  assert.match(home.content, /<strong>演者<\/strong>/);
  for (const page of output.slice(3)) {
    assert.match(page.content, /href="index\.html"/);
    assert.match(page.content, /<link rel="stylesheet" href="style\.css"\/>/);
  }
  assert.equal(output[3].content, fullEpisode.content);
});

test("ページ移動は同じ移動先をまとめてリンク数を一定にし、一覧が一つのときは要素を作らない", () => {
  const render = (count, perPage, page, language = "ja") => {
    const show = syntheticShow(count);
    const list = paginate(count, perPage)[page - 1];
    return listPage({ ...show, episodes: show.episodes.slice(list.start, list.end) }, list, { language }).content;
  };
  const links = (html) => [...html.matchAll(/<a href="([^"]+)" rel="(\w+)">([^<]+)<\/a>/g)].map((match) => [match[1], match[2], match[3]]);
  const position = (html) => html.match(/<span aria-current="page">([^<]+)<\/span>/)?.[1];

  const first = render(500, 25, 1);
  const middle = render(500, 25, 10);
  const last = render(500, 25, 20);
  assert.deepEqual(links(first), [["page-2.html", "next", "次へ"], ["page-20.html", "last", "末尾"]]);
  assert.deepEqual(links(middle), [["index.html", "first", "先頭"], ["page-9.html", "prev", "前へ"], ["page-11.html", "next", "次へ"], ["page-20.html", "last", "末尾"]]);
  assert.deepEqual(links(last), [["index.html", "first", "先頭"], ["page-19.html", "prev", "前へ"]]);
  assert.deepEqual([position(first), position(middle), position(last)], ["1 / 20", "10 / 20", "20 / 20"]);
  assert.deepEqual(links(render(500, 25, 19)), [["index.html", "first", "先頭"], ["page-18.html", "prev", "前へ"], ["page-20.html", "next", "次へ"]]);
  assert.deepEqual(links(render(500, 25, 2)), [["index.html", "prev", "前へ"], ["page-3.html", "next", "次へ"], ["page-20.html", "last", "末尾"]]);
  assert.deepEqual(links(render(4, 2, 1)), [["page-2.html", "next", "次へ"]]);
  assert.deepEqual(links(render(4, 2, 2)), [["index.html", "prev", "前へ"]]);
  assert.deepEqual(links(render(6, 2, 2)), [["index.html", "prev", "前へ"], ["page-3.html", "next", "次へ"]]);
  assert.deepEqual(listedPaths(first), syntheticShow(500).episodes.slice(0, 25).map(({ path }) => path));
  assert.deepEqual(listedPaths(last), syntheticShow(500).episodes.slice(475).map(({ path }) => path));
  assert.equal(listedPaths(last).length, 25);

  for (const [count, perPage] of [[0, 2], [1, 2], [2, 2], [3, 3], [3, 100], [3, undefined]]) {
    const output = [...pages(syntheticShow(count), appearance({ episodesPerPage: perPage }, "", ""))];
    assert.deepEqual(output.map(({ path }) => path), ["index.html", ...syntheticShow(count).episodes.map(({ path }) => path)], `${count}/${perPage}`);
    assert.doesNotMatch(output[0].content, /class="pages"|page-\d+\.html|aria-current/, `${count}/${perPage}`);
  }
  assert.deepEqual([...pages(syntheticShow(0), appearance({}, "", ""))].map(({ path }) => path), ["index.html"]);
  assert.doesNotMatch([...pages(syntheticShow(0))][0].content, /class="listen"|episodes\//);

  const four = syntheticShow(4);
  const hidden = appearance({ episodesPerPage: 2, hiddenEpisodes: [`id:${four.episodes[1].key}`] }, "", "");
  const split = [...pages(four, hidden)];
  assert.deepEqual(split.map(({ path }) => path), ["index.html", "page-2.html", four.episodes[0].path, four.episodes[2].path, four.episodes[3].path]);
  assert.deepEqual(split.map(({ content }) => listedPaths(content)).slice(0, 2), [[four.episodes[0].path, four.episodes[2].path], [four.episodes[3].path]]);
  assert.equal(split[0].content.match(/<h2>Episodes<span>(\d+)<\/span>/)[1], "3");
  assert.deepEqual(links(split[0].content), [["page-2.html", "next", "Next"]]);
  assert.deepEqual(links(split[1].content), [["index.html", "prev", "Previous"]]);

  const allHidden = [...pages(four, appearance({ episodesPerPage: 2, hiddenEpisodes: four.episodes.map(({ key }) => `id:${key}`) }, "", ""))];
  assert.deepEqual(allHidden.map(({ path }) => path), ["index.html"]);
  assert.match(allHidden[0].content, /<h1>合成番組<\/h1>/);
  assert.doesNotMatch(allHidden[0].content, /class="listen"|episodes\/|class="pages"/);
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
  await assert.rejects(parseFeed(feed.replace(item, item + item)), /Duplicate/i);
  await assert.rejects(parseFeed(`<!DOCTYPE rss>${feed}`), /XML/);
});

test("一覧と詳細を相互に参照し、説明と音源を安全に表示する", async () => {
  const show = await parseFeed(feed.replace("日本語の回", "&lt;script&gt;"));
  const [home, detail] = pages(show);
  assert.equal(home.path, "index.html");
  assert.ok(home.content.includes(`href="${detail.path}"`));
  assert.match(detail.content, /<nav><a href="index\.html">/);
  assert.match(detail.content, /<link rel="stylesheet" href="style\.css"\/>/);
  assert.match(detail.content, /開始\s+終了/);
  assert.doesNotMatch(home.content + detail.content, /<script>|onerror/);
  assert.match(detail.content, /&lt;script&gt;/);
  assert.match(detail.content, /<audio controls[^>]*src="https:\/\/example.org\/1.mp3\?a=1&amp;b=2"/);
});

test("CLI は再生成でき、取得・解析失敗時は前回の出力を保持する", async (t) => {
  const cwd = await mkdtemp(`${tmpdir()}/rssspool-`);
  t.after(() => rm(cwd, { recursive: true, force: true }));
  let body = feed;
  const { origin } = await startTestServer(t, (request, response) => {
    response.statusCode = body ? 200 : 500;
    response.end(body);
  });
  const cli = fileURLToPath(new URL("../src/generate.js", import.meta.url));
  const url = `${origin}/`;
  const run = () => promisify(execFile)(process.execPath, [cli, url], { cwd });
  const output = `${cwd}/dist`;
  const read = (path) => readFile(`${output}/${path}`, "utf8");
  const settings = `${cwd}/rssspool.json`;
  await writeFile(settings, "{}");
  await writeFile(`${cwd}/custom.css`, "");
  await run();
  const episode = (await readdir(output)).find((name) => name.endsWith(".html") && name !== "index.html");
  await writeFile(settings, JSON.stringify({ title: "夜のラジオ", accentColor: "#245abc" }));
  await writeFile(`${cwd}/custom.css`, "small { color: purple; }");
  body = feed.replace("日本語の回", "修正後");
  await run();
  assert.match(await read(episode), /修正後/);
  assert.deepEqual((await readdir(output)).sort(), [".rssspool", episode, "index.html", "style.css"]);
  const snapshot = () => Promise.all(["index.html", "style.css", episode].map(read));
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
  await writeFile(settings, '{"siteUrl":"http://podcast.example.com"}');
  await assert.rejects(run(), /siteUrl/);
  assert.deepEqual(await snapshot(), before);
  await writeFile(settings, '{"siteUrl":"https://podcast.example.com/sub"}');
  await assert.rejects(run(), /siteUrl/);
  assert.deepEqual(await snapshot(), before);
  await writeFile(settings, '{"podcastLabel":null}');
  await assert.rejects(run(), /podcastLabel/);
  assert.deepEqual(await snapshot(), before);
  await writeFile(settings, '{"podcastLabel":["Radio"]}');
  await assert.rejects(run(), /podcastLabel/);
  assert.deepEqual(await snapshot(), before);
  await writeFile(settings, '{"podcastLabel":true}');
  await assert.rejects(run(), /podcastLabel/);
  assert.deepEqual(await snapshot(), before);
  await writeFile(settings, '{"podcastLabel":42}');
  await assert.rejects(run(), /podcastLabel/);
  assert.deepEqual(await snapshot(), before);
  await writeFile(settings, '{"podcastLabel":{}}');
  await assert.rejects(run(), /podcastLabel/);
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
  for (const theme of [{}, { title: "別名" }, { episodesPerPage: 1 }, { episodesPerPage: 2 }, { hiddenEpisodes: [`id:${episodes[0].key}`] }]) {
    const visible = visibleEpisodes(episodes, theme.hiddenEpisodes);
    const split = [
      ...paginate(visible.length, theme.episodesPerPage).map((list) => listPage({ ...show, episodes: visible.slice(list.start, list.end) }, list, theme)),
      ...visible.map(e => episodePage(info, e, theme)),
    ];
    assert.deepEqual(split.map(p => p.path), [...paginate(visible.length, theme.episodesPerPage).map(({ page }) => listPath(page)), ...visible.map(e => e.path)]);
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
  const { origin } = await startTestServer(t, (_, response) => {
    response.statusCode = 200;
    response.end(twoFeed);
  });
  const cli = fileURLToPath(new URL("../src/generate.js", import.meta.url));
  const url = `${origin}/`;
  const run = () => promisify(execFile)(process.execPath, [cli, url], { cwd });
  const output = `${cwd}/dist`;
  const settings = `${cwd}/rssspool.json`;
  await writeFile(`${cwd}/custom.css`, "");

  await writeFile(settings, "{}");
  await run();
  const episodeFiles = async () => (await readdir(output)).filter((name) => name.endsWith(".html") && name !== "index.html").sort();
  assert.deepEqual(await episodeFiles(), [first.path, second.path].sort());

  await writeFile(settings, JSON.stringify({ hiddenEpisodes: [`id:${first.key}`] }));
  await run();
  assert.deepEqual(await episodeFiles(), [second.path]);
  const hideFirstHtml = await readFile(`${output}/index.html`, "utf8");
  assert.ok(!hideFirstHtml.includes(first.path));
  assert.match(hideFirstHtml, new RegExp(`class="listen" href="${second.path}"`));
  assert.match(hideFirstHtml, /<h2>Episodes<span>1<\/span><\/h2>/);

  await writeFile(settings, JSON.stringify({ hiddenEpisodes: [`id:${first.key}`, `episodes/${second.key}.html`] }));
  await run();
  assert.deepEqual(await episodeFiles(), []);
  const hideAllHtml = await readFile(`${output}/index.html`, "utf8");
  assert.match(hideAllHtml, /<h1>番組<\/h1>/);
  assert.ok(!hideAllHtml.includes('class="listen"'));
  assert.ok(!hideAllHtml.includes("episodes/"));
  assert.match(hideAllHtml, /<h2>Episodes<span>0<\/span><\/h2>/);
  assert.ok((await readFile(`${output}/style.css`, "utf8")).includes("box-sizing"));

  await writeFile(settings, JSON.stringify({ hiddenEpisodes: [] }));
  await run();
  assert.deepEqual(await episodeFiles(), [first.path, second.path].sort());
  const restoredHtml = await readFile(`${output}/index.html`, "utf8");
  assert.match(restoredHtml, new RegExp(`class="listen" href="${first.path}"`));
  assert.match(await readFile(`${output}/${first.path}`, "utf8"), /先頭回/);
});

test("episodesPerPage でローカル生成を分割して相対リンクで移動でき、縮小・解除で不要な一覧を取り除く", async (t) => {
  const letters = ["A", "B", "C", "D", "E"];
  const fiveFeed = `<rss><channel><title>番組</title>${letters.map((letter, index) =>
    `<item><guid>${letter}</guid><title>${letter}</title><enclosure url="https://example.org/${index}.mp3"/></item>`).join("")}</channel></rss>`;
  const [a, b, c, d, e] = (await parseFeed(fiveFeed)).episodes;
  const cwd = await mkdtemp(`${tmpdir()}/rssspool-pages-`);
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const { origin } = await startTestServer(t, (_, response) => response.end(fiveFeed));
  const cli = fileURLToPath(new URL("../src/generate.js", import.meta.url));
  const run = () => promisify(execFile)(process.execPath, [cli, `${origin}/`], { cwd });
  const output = `${cwd}/dist`;
  const settings = `${cwd}/rssspool.json`;
  const files = async () => (await readdir(output)).sort();
  const read = (path) => readFile(`${output}/${path}`, "utf8");
  await writeFile(`${cwd}/custom.css`, "");

  await writeFile(settings, '{"episodesPerPage":2}');
  await run();
  assert.deepEqual((await files()).filter((name) => !name.endsWith(".html") || name === "index.html" || name.startsWith("page-")), [".rssspool", "index.html", "page-2.html", "page-3.html", "style.css"]);
  const [home, second, third] = await Promise.all(["index.html", "page-2.html", "page-3.html"].map(read));
  assert.deepEqual([home, second, third].map(listedPaths), [[a.path, b.path], [c.path, d.path], [e.path]]);
  assert.match(home, /href="page-2\.html" rel="next">Next<\/a><a href="page-3\.html" rel="last">Last/);
  assert.match(second, /<a href="index\.html" rel="prev">Previous<\/a>.*<a href="page-3\.html" rel="next">Next/s);
  assert.match(third, /<a href="index\.html" rel="first">First<\/a>/);
  for (const [path, html] of [["index.html", home], ["page-2.html", second], ["page-3.html", third], [c.path, await read(c.path)]]) {
    for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
      if (/^https?:/.test(href)) continue;
      const target = decodeURIComponent(new URL(href, `file://${output}/${path}`).pathname);
      assert.ok(target.startsWith(`${output}/`), href);
      await readFile(target, "utf8");
    }
  }
  assert.match(await read(c.path), /<nav><a href="index\.html">/);

  await writeFile(settings, '{"episodesPerPage":3}');
  await run();
  assert.deepEqual((await files()).filter((name) => !name.endsWith(".html") || name === "index.html" || name.startsWith("page-")), [".rssspool", "index.html", "page-2.html", "style.css"]);
  assert.deepEqual(listedPaths(await read("index.html")), [a.path, b.path, c.path]);
  assert.deepEqual(listedPaths(await read("page-2.html")), [d.path, e.path]);

  await writeFile(settings, '{"episodesPerPage":5}');
  await run();
  assert.deepEqual((await files()).filter((name) => !name.endsWith(".html") || name === "index.html" || name.startsWith("page-")), [".rssspool", "index.html", "style.css"]);
  const single = await read("index.html");
  assert.deepEqual(listedPaths(single), [a.path, b.path, c.path, d.path, e.path]);
  assert.doesNotMatch(single, /class="pages"/);

  await writeFile(settings, "{}");
  await run();
  assert.equal(await read("index.html"), single);
  for (const invalid of [0, -2, 2.5, "2", true, null, [], {}]) {
    await writeFile(settings, JSON.stringify({ episodesPerPage: invalid }));
    await assert.rejects(run(), /episodesPerPage/);
    assert.equal(await read("index.html"), single);
    assert.deepEqual((await files()).filter((name) => !name.endsWith(".html") || name === "index.html" || name.startsWith("page-")), [".rssspool", "index.html", "style.css"]);
  }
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
    assert.doesNotMatch([...pages(show)][0].content, /example.org/);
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
  const body = html.slice(html.indexOf("<body>"));
  assert.equal(body.match(/https:\/\/invalid.org/g).length, invalid.length);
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

function parseHeadMeta(html) {
  const meta = new Map();
  const counts = new Map();
  const headTags = [];
  const eventAttrs = [];
  let inHead = false;
  new Parser({
    onopentag(name, attributes) {
      if (name === "head") {
        inHead = true;
        return;
      }
      for (const attr of Object.keys(attributes)) {
        if (attr.toLowerCase().startsWith("on")) eventAttrs.push(`${name}:${attr}`);
      }
      if (!inHead) return;
      headTags.push(name);
      if (name !== "meta") return;
      const key = attributes.property || attributes.name;
      if (!key) return;
      counts.set(key, (counts.get(key) ?? 0) + 1);
      meta.set(key, attributes.content);
    },
    onclosetag(name) {
      if (name === "head") inHead = false;
    },
  }).end(html);
  return { meta, counts, headTags, eventAttrs };
}

test("トップと各回の head に重複なく Open Graph と X 向けメタデータを出力する", async () => {
  const longText = "🎧".repeat(210);
  const xml = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>元番組</title>
    <description><![CDATA[<p>番組の   紹介文</p><p>${longText}</p>]]></description>
    <itunes:image href="https://img.example.com/show.png?w=600&amp;h=600"/>
    <item>
      <guid>ep-1</guid>
      <title>第1回</title>
      <description><![CDATA[<p>導入の   文章</p><p><a href="https://example.org/ref">参考資料</a>\n\t${longText}</p>]]></description>
      <enclosure url="https://audio.example.com/1.mp3"/>
    </item>
  </channel></rss>`;
  const show = await parseFeed(xml);
  const theme = appearance({ title: "表示用の番組名", siteUrl: "https://podcast.example.com/" }, "", "");
  const [home, episode] = pages(show, theme);

  const homeHead = parseHeadMeta(home.content);
  assert.deepEqual(homeHead.eventAttrs, []);
  for (const [key, count] of homeHead.counts) assert.equal(count, 1, key);
  assert.equal(homeHead.meta.get("og:type"), "website");
  assert.equal(homeHead.meta.get("og:site_name"), "表示用の番組名");
  assert.equal(homeHead.meta.get("og:title"), "表示用の番組名");
  assert.equal(homeHead.meta.get("og:image"), "https://img.example.com/show.png?w=600&h=600");
  assert.equal(homeHead.meta.get("og:url"), "https://podcast.example.com/");
  assert.equal(homeHead.meta.get("twitter:card"), "summary");
  assert.equal(homeHead.meta.get("twitter:title"), homeHead.meta.get("og:title"));
  assert.equal(homeHead.meta.get("twitter:description"), homeHead.meta.get("og:description"));
  assert.equal(homeHead.meta.get("twitter:image"), homeHead.meta.get("og:image"));
  assert.equal(Array.from(homeHead.meta.get("og:description")).length, 200);
  assert.ok(homeHead.meta.get("og:description").startsWith("番組の 紹介文 🎧"));
  assert.doesNotMatch(homeHead.meta.get("og:description"), /\s{2,}|\n/);

  const epHead = parseHeadMeta(episode.content);
  assert.deepEqual(epHead.eventAttrs, []);
  for (const [key, count] of epHead.counts) assert.equal(count, 1, key);
  assert.equal(epHead.meta.get("og:type"), "article");
  assert.equal(epHead.meta.get("og:site_name"), "表示用の番組名");
  assert.equal(epHead.meta.get("og:title"), "第1回 | 表示用の番組名");
  assert.equal(epHead.meta.get("og:image"), "https://img.example.com/show.png?w=600&h=600");
  assert.equal(epHead.meta.get("og:url"), `https://podcast.example.com/${episode.path}`);
  assert.equal(epHead.meta.get("twitter:card"), "summary");
  assert.equal(epHead.meta.get("twitter:title"), epHead.meta.get("og:title"));
  assert.equal(epHead.meta.get("twitter:description"), epHead.meta.get("og:description"));
  assert.equal(epHead.meta.get("twitter:image"), epHead.meta.get("og:image"));
  assert.equal(Array.from(epHead.meta.get("og:description")).length, 200);
  assert.ok(epHead.meta.get("og:description").startsWith("導入の 文章 参考資料 🎧"));
  assert.ok(!epHead.meta.get("og:description").includes("example.org/ref"));
  assert.ok(episode.content.includes('<a href="https://example.org/ref">参考資料</a>'));
  assert.ok(episode.content.includes('src="https://audio.example.com/1.mp3"'));

  const [noUrlHome, noUrlEpisode] = pages(show, appearance({ title: "表示用の番組名" }, "", ""));
  assert.equal(parseHeadMeta(noUrlHome.content).meta.has("og:url"), false);
  assert.equal(parseHeadMeta(noUrlEpisode.content).meta.has("og:url"), false);
});

test("説明や画像が欠落し、タイトルに引用符やタグに見える文字があっても安全に出力する", async () => {
  const dangerousTitle = 'A "quoted" <script>alert(1)</script> & \'x\' onload=alert(1)';
  const xml = `<rss version="2.0"><channel>
    <title><![CDATA[${dangerousTitle}]]></title>
    <description>   </description>
    <image><url>javascript:alert(1)</url></image>
    <item>
      <guid>ep-empty</guid>
      <title><![CDATA[回 "1" <img src=x onerror=alert(1)>]]></title>
      <description>   </description>
      <enclosure url="https://audio.example.com/1.mp3"/>
    </item>
  </channel></rss>`;
  const show = await parseFeed(xml);
  const [home, episode] = pages(show, appearance({}, "", ""));
  for (const [pageResult, expectedTitle] of [
    [home, dangerousTitle],
    [episode, `回 "1" <img src=x onerror=alert(1)> | ${dangerousTitle}`],
  ]) {
    const parsed = parseHeadMeta(pageResult.content);
    assert.deepEqual(parsed.eventAttrs, []);
    assert.deepEqual([...new Set(parsed.headTags)].sort(), ["link", "meta", "title"]);
    assert.equal(parsed.meta.get("og:title"), expectedTitle);
    assert.equal(parsed.meta.get("twitter:title"), expectedTitle);
    assert.equal(parsed.meta.has("og:description"), false);
    assert.equal(parsed.meta.has("twitter:description"), false);
    assert.equal(parsed.meta.has("og:image"), false);
    assert.equal(parsed.meta.has("twitter:image"), false);
    assert.equal(parsed.meta.has("og:url"), false);
  }
  const epWithShowDesc = await parseFeed(`<rss version="2.0"><channel>
    <title>番組</title><description>番組の紹介文</description>
    <item><guid>ep-no-desc</guid><title>説明なしの回</title><enclosure url="https://audio.example.com/1.mp3"/></item>
  </channel></rss>`);
  const [, epNoDesc] = pages(epWithShowDesc);
  assert.equal(parseHeadMeta(epNoDesc.content).meta.has("og:description"), false);
  assert.equal(parseHeadMeta(epNoDesc.content).meta.has("twitter:description"), false);
});

test("各回の itunes:image を検証し、共有画像だけ個別優先・番組カバー代替・両方欠落時省略にする", async () => {
  const showCover = "https://img.example.com/show.png";
  const epImage = "https://img.example.com/ep1.jpg?size=600&v=1";
  const httpEpImage = "http://img.example.com/ep2.png";
  const invalidImages = [
    'href="javascript:alert(1)"',
    'href="data:image/png;base64,AAA"',
    'href="/relative.png"',
    'href="//cdn.example.com/ep.png"',
    'href="https://user:pass@img.example.com/ep.png"',
    'href="ftp://img.example.com/ep.png"',
    "",
  ];
  const xmlWithCover = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>番組</title>
    <itunes:image href="${showCover}"/>
    <item>
      <guid>ep-https</guid><title>個別HTTPS</title>
      <itunes:image href="${epImage.replace("&", "&amp;")}"/>
      <enclosure url="https://audio.example.com/1.mp3"/>
    </item>
    <item>
      <guid>ep-http</guid><title>個別HTTP</title>
      <itunes:image href="${httpEpImage}"/>
      <enclosure url="https://audio.example.com/2.mp3"/>
    </item>
    <item>
      <guid>ep-none</guid><title>個別なし</title>
      <enclosure url="https://audio.example.com/3.mp3"/>
    </item>
    ${invalidImages.map((attrs, i) => `<item>
      <guid>ep-bad-${i}</guid><title>不正${i}</title>
      <itunes:image ${attrs}/>
      <enclosure url="https://audio.example.com/bad-${i}.mp3"/>
    </item>`).join("")}
  </channel></rss>`;

  const show = await parseFeed(xmlWithCover);
  assert.equal(show.episodes[0].image, epImage);
  assert.equal(show.episodes[1].image, httpEpImage);
  assert.equal("image" in show.episodes[2], false);
  for (let i = 0; i < invalidImages.length; i++) {
    assert.equal("image" in show.episodes[3 + i], false);
  }

  const rendered = [...pages(show)];
  const home = rendered[0];
  const homeHead = parseHeadMeta(home.content);
  assert.equal(homeHead.meta.get("og:image"), showCover);
  assert.equal(homeHead.meta.get("twitter:image"), showCover);
  assert.ok(!home.content.includes(epImage));

  const ep0 = rendered[1];
  const ep0Head = parseHeadMeta(ep0.content);
  assert.equal(ep0Head.meta.get("og:image"), epImage);
  assert.equal(ep0Head.meta.get("twitter:image"), epImage);
  const ep0Body = ep0.content.slice(ep0.content.indexOf("<body>"));
  assert.ok(ep0Body.includes(`src="${showCover}"`));
  assert.ok(!ep0Body.includes(epImage));

  const ep1Head = parseHeadMeta(rendered[2].content);
  assert.equal(ep1Head.meta.get("og:image"), httpEpImage);
  assert.equal(ep1Head.meta.get("twitter:image"), httpEpImage);

  for (const fallbackPage of rendered.slice(3)) {
    const head = parseHeadMeta(fallbackPage.content);
    assert.equal(head.meta.get("og:image"), showCover);
    assert.equal(head.meta.get("twitter:image"), showCover);
  }

  const xmlWithoutCover = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>番組</title>
    <item>
      <guid>ep-only</guid><title>個別のみ</title>
      <itunes:image href="${epImage.replace("&", "&amp;")}"/>
      <enclosure url="https://audio.example.com/1.mp3"/>
    </item>
    <item>
      <guid>ep-neither</guid><title>画像なし</title>
      <itunes:image href="https://user:pass@img.example.com/secret.png"/>
      <enclosure url="https://audio.example.com/2.mp3"/>
    </item>
  </channel></rss>`;
  const noCoverShow = await parseFeed(xmlWithoutCover);
  const [noCoverHome, onlyEp, neitherEp] = pages(noCoverShow);
  assert.equal(parseHeadMeta(noCoverHome.content).meta.has("og:image"), false);
  assert.equal(parseHeadMeta(noCoverHome.content).meta.has("twitter:image"), false);
  assert.equal(parseHeadMeta(onlyEp.content).meta.get("og:image"), epImage);
  assert.equal(parseHeadMeta(onlyEp.content).meta.get("twitter:image"), epImage);
  assert.ok(!onlyEp.content.slice(onlyEp.content.indexOf("<body>")).includes("<img"));
  assert.equal(parseHeadMeta(neitherEp.content).meta.has("og:image"), false);
  assert.equal(parseHeadMeta(neitherEp.content).meta.has("twitter:image"), false);
});

test("トップの podcastLabel を条件付きで描画し、他の表示内容と各回の HTML を変えない", async () => {
  const xml = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>番組タイトル</title>
    <description>番組の紹介文</description>
    <itunes:image href="https://img.example.com/show.png"/>
    <item>
      <guid>ep-1</guid><title>第1回</title>
      <description>本文</description>
      <enclosure url="https://audio.example.com/1.mp3"/>
    </item>
  </channel></rss>`;
  const show = await parseFeed(xml);
  const base = { title: "表示番組", siteUrl: "https://podcast.example.com" };
  const [defaultHome, defaultEp] = pages(show, appearance(base, "", ""));
  assert.match(defaultHome.content, /<small>PODCAST<\/small>/);

  const [explicitHome, explicitEp] = pages(show, appearance({ ...base, podcastLabel: "  PODCAST  " }, "", ""));
  assert.equal(explicitHome.content, defaultHome.content);
  assert.equal(explicitEp.content, defaultEp.content);

  const [customHome, customEp] = pages(show, appearance({ ...base, podcastLabel: "  Radio & <音声>  " }, "", ""));
  assert.match(customHome.content, /<small>Radio &amp; &lt;音声&gt;<\/small>/);
  assert.doesNotMatch(customHome.content, /<音声>/);
  assert.equal(customEp.content, defaultEp.content);
  assert.equal(
    customHome.content.replace(/<small>Radio &amp; &lt;音声&gt;<\/small>/, "<small>PODCAST</small>"),
    defaultHome.content
  );

  const [lowerHome] = pages(show, appearance({ ...base, podcastLabel: "podcast" }, "", ""));
  assert.match(lowerHome.content, /<small>podcast<\/small>/);

  const [hiddenHome, hiddenEp] = pages(show, appearance({ ...base, podcastLabel: "" }, "", ""));
  assert.doesNotMatch(hiddenHome.content, /<small[\s>]|<\/small>/);
  assert.equal(hiddenEp.content, defaultEp.content);
  assert.equal(hiddenHome.content, defaultHome.content.replace("<small>PODCAST</small>", ""));

  const [blankHome, blankEp] = pages(show, appearance({ ...base, podcastLabel: " \t\n " }, "", ""));
  assert.equal(blankHome.content, hiddenHome.content);
  assert.equal(blankEp.content, defaultEp.content);

  const [restoredHome, restoredEp] = pages(show, appearance(base, "", ""));
  assert.equal(restoredHome.content, defaultHome.content);
  assert.equal(restoredEp.content, defaultEp.content);
});

test("サイト表示は英語・日本語を切り替え、原文・独自ラベル・共有情報・URL を保持する", async () => {
  const xml = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>日本語の番組</title>
    <language>JA-jp</language>
    <description>番組の紹介文です。</description>
    <itunes:author>出演者</itunes:author>
    <itunes:image href="https://img.example.com/show.png"/>
    <item>
      <guid>ep-1</guid>
      <title>第1回</title>
      <description><![CDATA[本文と <a href="https://example.org/doc">参考資料</a>]]></description>
      <enclosure url="https://audio.example.com/1.mp3"/>
    </item>
    <item>
      <guid>ep-2</guid>
      <title>音源なしの回</title>
      <description>説明のみ。</description>
    </item>
    <item>
      <guid>ep-3</guid>
      <title>第3回</title>
      <description>本文3。</description>
      <enclosure url="https://audio.example.com/3.mp3"/>
    </item>
  </channel></rss>`;
  const show = await parseFeed(xml);
  assert.equal(show.language, "JA-jp");
  const baseConfig = { episodesPerPage: 1, siteUrl: "https://podcast.example.com", podcastLabel: "  Radio & <音声>  " };

  const enPages = [...pages(show, appearance({ ...baseConfig, language: "en" }, "", ""))];
  const [enHome, enPage2, enPage3, enEp1, enEp2] = enPages;
  for (const entry of enPages) {
    assert.match(entry.content, /^<!doctype html><html lang="en">/);
  }
  assert.match(enHome.content, /<small>Radio &amp; &lt;音声&gt;<\/small>/);
  assert.match(enHome.content, /<h1>日本語の番組<\/h1>/);
  assert.match(enHome.content, /<strong>出演者<\/strong>/);
  assert.match(enHome.content, /▶ Listen to episode/);
  assert.match(enHome.content, /<h2>Episodes<span>3<\/span><\/h2>/);
  assert.match(enHome.content, /aria-label="Pagination"/);
  assert.match(enHome.content, /rel="next">Next<\/a><a href="page-3\.html" rel="last">Last<\/a>/);
  assert.match(enPage2.content, /<h1>Episodes<\/h1>/);
  assert.match(enPage2.content, /rel="prev">Previous<\/a><span aria-current="page">2 \/ 3<\/span><a href="page-3\.html" rel="next">Next<\/a>/);
  assert.match(enPage3.content, /rel="first">First<\/a><a href="page-2\.html" rel="prev">Previous<\/a>/);
  assert.match(enEp1.content, /日本語の番組 \/ Episodes<\/a>/);
  assert.match(enEp1.content, /<h1>第1回<\/h1>/);
  assert.match(enEp1.content, /<a href="https:\/\/example\.org\/doc">参考資料<\/a>/);
  assert.match(enEp1.content, /property="og:title" content="第1回 \| 日本語の番組"/);
  assert.match(enEp1.content, new RegExp(`property="og:url" content="https://podcast\\.example\\.com/${enEp1.path}"`));
  assert.match(enEp2.content, /No playable audio is available\./);

  const jaPages = [...pages(show, appearance(baseConfig, "", ""))];
  const [jaHome, jaPage2, , jaEp1, jaEp2] = jaPages;
  for (const entry of jaPages) {
    assert.match(entry.content, /^<!doctype html><html lang="ja">/);
  }
  assert.match(jaHome.content, /<small>Radio &amp; &lt;音声&gt;<\/small>/);
  assert.match(jaHome.content, /▶　エピソードを聴く/);
  assert.match(jaHome.content, /<h2>エピソード<span>3<\/span><\/h2>/);
  assert.match(jaHome.content, /aria-label="ページ移動"/);
  assert.match(jaPage2.content, /<h1>エピソード<\/h1>/);
  assert.match(jaEp1.content, /日本語の番組 \/ 一覧<\/a>/);
  assert.match(jaEp2.content, /再生できる音源がありません。/);

  assert.deepEqual(enPages.map((p) => p.path), jaPages.map((p) => p.path));

  for (const lang of ["en", "ja"]) {
    const defaultLabelHome = [...pages(show, appearance({ language: lang }, "", ""))][0].content;
    const hiddenLabelHome = [...pages(show, appearance({ language: lang, podcastLabel: "" }, "", ""))][0].content;
    assert.match(defaultLabelHome, /<small>PODCAST<\/small>/);
    assert.doesNotMatch(hiddenLabelHome, /<small>/);
  }

  for (const tag of ["en-US", "fr", " ", "ja_JP", "ja-", "ja-1", "ja-x", "ja-JP-JP"]) {
    const parsed = await parseFeed(xml.replace("JA-jp", tag));
    const [home] = pages(parsed);
    assert.match(home.content, /^<!doctype html><html lang="en">/, tag);
  }
});

test("requestFeed はネットワーク障害・タイムアウト・本文読込失敗を構造化エラーに変換する", async (t) => {
  const url = "https://example.org/feed.xml";

  t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("fetch failed", {
      cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1"), { code: "ECONNREFUSED" }),
    });
  });
  await assert.rejects(
    requestFeed(url),
    (error) => error.code === "feed_network_error_code" && error.params.code === "ECONNREFUSED"
  );

  t.mock.restoreAll();
  t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("fetch failed");
  });
  await assert.rejects(requestFeed(url), (error) => error.code === "feed_network_error");

  t.mock.restoreAll();
  t.mock.method(globalThis, "fetch", async () => {
    throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
  });
  await assert.rejects(requestFeed(url), (error) => error.code === "feed_timeout");

  t.mock.restoreAll();
  t.mock.method(globalThis, "fetch", async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    text: async () => {
      throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    },
  }));
  await assert.rejects(
    requestFeed(url),
    (error) => error.code === "feed_read_error_code" && error.params.code === "ECONNRESET"
  );

  t.mock.restoreAll();
  t.mock.method(globalThis, "fetch", async () => ({
    ok: true,
    status: 200,
    headers: new Headers(),
    text: async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    },
  }));
  await assert.rejects(requestFeed(url), (error) => error.code === "feed_timeout");
});

test("URL 認証構文・不正な入力・応答ストリーム解放・範囲外の年を安全に扱う", async (t) => {
  const html = await renderDescription(
    '<a href="https://@example.com/a">空認証</a> <a href="https://:@example.com/b">空パス</a> ' +
    '<a href="https://example.com/@show/notes">ハンドル</a> https://@example.com/plain https://example.com/@show'
  );
  assert.deepEqual(html.match(/<a href="https?:.*?<\/a>/g), [
    '<a href="https://example.com/@show/notes">ハンドル</a>',
    '<a href="https://example.com/@show">https://example.com/@show</a>',
  ]);
  assert.deepEqual(
    [...descriptionParts({
      description: "hello world",
      links: [
        { start: 6, end: 11, href: "https://example.org" },
        { start: 0, end: 5, href: "https://out-of-order.example.org" },
        { start: 0, end: 999, href: "https://overflow.example.org" },
      ],
    })],
    [
      { text: "hello " },
      { text: "world", href: "https://example.org" },
      { text: "" },
    ]
  );

  for (const invalidXml of [null, undefined, 123, {}]) {
    await assert.rejects(
      () => parseFeedDocument(invalidXml),
      (error) => error.code === "feed_invalid_xml"
    );
  }

  const badMediaFeed = `<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
    <title>番組</title>
    <itunes:image href="https://@img.example.com/cover.png"/>
    <item>
      <guid>g1</guid><title>回1</title>
      <itunes:image href="https:img.example.com/ep.png"/>
      <enclosure url="https://@audio.example.com/1.mp3"/>
    </item>
    <item>
      <guid>g2</guid><title>回2</title>
      <enclosure url="https://audio.example.com/a\\b.mp3"/>
    </item>
  </channel></rss>`;
  const parsed = await parseFeed(badMediaFeed);
  assert.equal(parsed.cover, undefined);
  assert.equal(parsed.episodes[0].image, undefined);
  assert.equal(parsed.episodes[0].audio, undefined);
  assert.equal(parsed.episodes[1].audio, undefined);

  for (const invalidUrl of ["https://@example.com/feed.xml", "https:example.com/feed.xml", "https://example.com/a b.xml"]) {
    await assert.rejects(() => requestFeed(invalidUrl), (error) => error.code === "feed_invalid_url");
  }

  const cancelled = [];
  t.mock.method(globalThis, "fetch", async () => ({
    ok: false,
    status: 500,
    headers: new Headers(),
    body: { cancel: async () => { cancelled.push(500); } },
  }));
  await assert.rejects(() => requestFeed("https://example.org/feed.xml"), (error) => error.code === "feed_http_error");
  t.mock.restoreAll();
  t.mock.method(globalThis, "fetch", async () => ({
    ok: false,
    status: 304,
    headers: new Headers(),
    body: { cancel: async () => { cancelled.push(304); } },
  }));
  assert.equal(await requestFeed("https://example.org/feed.xml", { etag: '"v1"' }), null);
  assert.deepEqual(cancelled, [500, 304]);

  const show = {
    title: "番組",
    description: "",
    episodes: [
      { id: "far", key: "0".repeat(32), path: "ep1.html", title: "遠い未来", description: "", date: "+010000-01-01T00:00:00Z" },
      { id: "neg", key: "1".repeat(32), path: "ep2.html", title: "紀元前", description: "", date: "-000001-01-01T00:00:00Z" },
    ],
  };
  for (const page of pages(show)) {
    assert.doesNotMatch(page.content, /<time\b/);
  }
});
