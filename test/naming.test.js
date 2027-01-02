import test from "node:test";
import assert from "node:assert/strict";
import { parseFeed } from "../src/feed.js";
import { AppError } from "../src/i18n.js";
import {
  assertNoFileDirectoryConflicts,
  assignEpisodePaths,
  decodeSitePath,
  encodeEpisodePath,
  episodeNamingValues,
  identifierKey,
  isReservedEpisodePath,
  isValidEpisodePath,
  normalizeEpisodeNumber,
  parseRedirectsText,
  slugifyTitle,
  validateEpisodeUrlPattern,
  validateRedirects,
} from "../src/naming.js";

async function parsedFeed(items) {
  const xml = `<rss xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel><title>番組</title>
    ${items.map((item) => `<item>${item}</item>`).join("")}
  </channel></rss>`;
  return (await parseFeed(xml)).episodes;
}

const guid = (id, extra = "", title = `回 ${id}`) => `<guid>${id}</guid><title>${title}</title><enclosure url="https://audio.example.com/${id}.mp3"/>${extra}`;

const previousFrom = (rows) => new Map(rows.map(([id, path, fingerprint]) => [id, { path, fingerprint }]));

test("番号とシーズンは十進の正整数に先頭ゼロなしで正規化する", () => {
  assert.equal(normalizeEpisodeNumber("56"), "56");
  assert.equal(normalizeEpisodeNumber("056"), "56");
  assert.equal(normalizeEpisodeNumber(" 7 "), "7");
  assert.equal(normalizeEpisodeNumber("0"), null);
  assert.equal(normalizeEpisodeNumber("00"), null);
  assert.equal(normalizeEpisodeNumber("-1"), null);
  assert.equal(normalizeEpisodeNumber("1.5"), null);
  assert.equal(normalizeEpisodeNumber("六"), null);
  assert.equal(normalizeEpisodeNumber(""), null);
  assert.equal(normalizeEpisodeNumber(undefined), null);
  assert.equal(normalizeEpisodeNumber("1".repeat(16)), null);
  assert.equal(normalizeEpisodeNumber("1".repeat(15)), "1".repeat(15));
});

test("slug は NFKC 正規化・小文字化し、文字と数字以外をハイフンに置き換える", () => {
  assert.equal(slugifyTitle("第56回 Hello World!"), "第56回-hello-world");
  assert.equal(slugifyTitle("Ｈｅｌｌｏ　ＷＯＲＬＤ"), "hello-world");
  assert.equal(slugifyTitle("---あ---"), "あ");
  assert.equal(slugifyTitle("!!!"), null);
  assert.equal(slugifyTitle(""), null);
  assert.equal(slugifyTitle(undefined), null);
});

test("既定の命名はシーズンと番号の4形式を生成する", async () => {
  const episodes = await parsedFeed([
    guid("a", "<itunes:episode>56</itunes:episode>"),
    guid("b", "<itunes:season>2</itunes:season><itunes:episode>56</itunes:episode>"),
    guid("c"),
    guid("d", "<itunes:season>2</itunes:season>"),
  ]);
  const [a, b, c, d] = episodes;
  assert.equal(a.path, "ep56.html");
  assert.equal(b.path, "s2-ep56.html");
  assert.match(c.path, /^[0-9a-f]{12}\.html$/);
  assert.equal(d.path, `s2-${episodeNamingValues(d).id}.html`);
  assert.equal(isValidEpisodePath(a.path), true);
  assert.equal(decodeSitePath(`/${a.path}`), a.path);
});

test("番号欠落・不正値・GUID なしの回は音源 URL 由来の短縮 ID で命名する", async () => {
  const episodes = await parsedFeed([
    guid("a", "<itunes:episode>abc</itunes:episode>"),
    guid("b", "<itunes:season>3</itunes:season><itunes:episode>0</itunes:episode>"),
    `<title>GUID なし</title><enclosure url="https://audio.example.com/no-guid.mp3"/>`,
  ]);
  const [a, b, c] = episodes;
  assert.match(a.path, /^[0-9a-f]{12}\.html$/);
  assert.equal(b.path, `s3-${episodeNamingValues(b).id}.html`);
  const shortId = episodeNamingValues(c).id;
  assert.equal(c.path, `${shortId}.html`);
  assert.notEqual(c.path, a.path);
});

test("テンプレートの7変数と UTC 日付でパスを組み立て、欠落値は短縮 ID に戻す", async () => {
  const episodes = await parsedFeed([
    guid("dated", "<pubDate>Tue, 05 Nov 2024 10:02:00 +0900</pubDate><itunes:episode>8</itunes:episode>"),
    guid("undated", "<itunes:episode>9</itunes:episode>"),
    guid("dated-slug", "<pubDate>Wed, 06 Nov 2024 00:30:00 GMT</pubDate>", "Trailing  punct!"),
  ]);
  const pattern = "/{year}/{month}/ep{episode}.html";
  const [dated, undated, datedSlug] = episodes;
  await assignEpisodePaths(episodes, pattern);
  assert.equal(dated.path, "2024/11/ep8.html");
  assert.equal(undated.path, `${undated.key.slice(0, 12)}.html`);
  const slugValues = episodeNamingValues(datedSlug);
  assert.equal(slugValues.slug, "trailing-punct");
  assert.equal(slugValues.year, "2024");
  assert.equal(slugValues.month, "11");
  assert.equal(slugValues.day, "06");
  assert.ok(episodes.every(({ path }) => isValidEpisodePath(path)));
});

test("テンプレートは使用する値だけを反映し、未使用の訂正では改名しない", async () => {
  const initial = await parsedFeed([guid("a", "<itunes:episode>1</itunes:episode>", "初回")]);
  const { rows } = await assignEpisodePaths(initial, "/ep{episode}.html");
  const [path, fingerprint] = [rows[0][1], rows[0][2]];
  assert.equal(path, "ep1.html");

  const previous = previousFrom(rows);
  const retitled = await parsedFeed([guid("a", "<itunes:episode>1</itunes:episode>", "改題")]);
  const retitledResult = await assignEpisodePaths(retitled, "/ep{episode}.html", previous);
  assert.equal(retitled[0].path, path);
  assert.equal(retitledResult.renamed, false);

  const renumbered = await parsedFeed([guid("a", "<itunes:episode>2</itunes:episode>", "初回")]);
  const renumberedResult = await assignEpisodePaths(renumbered, "/ep{episode}.html", previous);
  assert.equal(renumbered[0].path, "ep2.html");
  assert.equal(renumberedResult.renamed, true);
});

test("既存割当を優先し、同時重複は識別子順で接尾辞を付ける", async () => {
  const first = await parsedFeed([guid("b"), guid("a")]);
  const { rows } = await assignEpisodePaths(first);
  const previous = previousFrom(rows);

  const newcomer = await parsedFeed([
    guid("z", "<itunes:episode>1</itunes:episode>"),
    guid("y", "<itunes:episode>1</itunes:episode>"),
  ]);
  await assignEpisodePaths(newcomer, undefined, previous);
  assert.equal(newcomer[1].path, "ep1.html");
  assert.equal(newcomer[0].path, `ep1-${newcomer[0].key.slice(0, 12)}.html`);
});

test("接尾辞でも重複するときは中止して既存の割当を保つ", async () => {
  const base = await parsedFeed([guid("a", "<itunes:episode>1</itunes:episode>")]);
  const { rows } = await assignEpisodePaths(base);
  const fingerprint = rows[0][2];
  const newcomer = await parsedFeed([
    guid("a", "<itunes:episode>1</itunes:episode>"),
    guid("b", "<itunes:episode>1</itunes:episode>"),
    guid("r", "<itunes:episode>1</itunes:episode>"),
  ]);
  const suffix = `ep1-${newcomer[1].key.slice(0, 12)}.html`;
  const previous = new Map([
    ["a", { path: "ep1.html", fingerprint }],
    ["r", { path: suffix, fingerprint }],
  ]);
  await assert.rejects(
    () => assignEpisodePaths(newcomer, undefined, previous),
    (error) => error instanceof AppError && error.code === "naming_path_conflict"
  );
});

test("番号の入れ替えは一括の割当で付け直す", async () => {
  const initial = await parsedFeed([
    guid("x", "<itunes:episode>1</itunes:episode>"),
    guid("y", "<itunes:episode>2</itunes:episode>"),
  ]);
  const { rows } = await assignEpisodePaths(initial);
  assert.deepEqual(initial.map(({ path }) => path), ["ep1.html", "ep2.html"]);
  const previous = previousFrom(rows);

  const swapped = await parsedFeed([
    guid("x", "<itunes:episode>2</itunes:episode>"),
    guid("y", "<itunes:episode>1</itunes:episode>"),
  ]);
  const { renamed } = await assignEpisodePaths(swapped, undefined, previous);
  assert.equal(renamed, true);
  assert.deepEqual(swapped.map(({ path }) => path), ["ep2.html", "ep1.html"]);
  assert.equal(rows.length, 2);
});

test("保存済みの割当は指紋が同じ限り維持され、掲載外の回も予約される", async () => {
  const initial = await parsedFeed([
    guid("listed", "<itunes:episode>1</itunes:episode>"),
    guid("archived", "<itunes:episode>2</itunes:episode>"),
  ]);
  const { rows } = await assignEpisodePaths(initial);
  const previous = previousFrom(rows);

  const next = await parsedFeed([guid("listed", "<itunes:episode>1</itunes:episode>")]);
  const result = await assignEpisodePaths(next, undefined, previous);
  assert.equal(next[0].path, "ep1.html");
  assert.equal(result.renamed, false);
  assert.equal(result.changed, true);
  assert.deepEqual(result.rows.map(([id, path]) => [id, path]), [["listed", "ep1.html"]]);
});

test("危険なパスと予約名を拒否する", () => {
  assert.equal(isValidEpisodePath("ep1.html"), true);
  assert.equal(isValidEpisodePath("2024/11/ep1.html"), true);
  assert.equal(isValidEpisodePath("episodes/0123456789abcdef0123456789abcdef.html"), true);
  for (const invalid of [
    "ep1.htm",
    ".html",
    "/ep1.html",
    "ep1.html/",
    "a//b.html",
    "../ep1.html",
    "a/./b.html",
    "a/../b.html",
    "a%2Fb.html",
    "a\\b.html",
    "a b.html",
    "a?b.html",
    "a#b.html",
    null,
    undefined,
    123,
  ]) {
    assert.equal(isValidEpisodePath(invalid), false, String(invalid));
  }
  for (const reserved of [
    "index.html",
    "style.css",
    "manifest.json",
    "redirects.txt",
    "current",
    "publish",
    "publish/x",
    "page-2.html",
    "page-02.html",
    "page-1.html",
  ]) {
    assert.equal(isReservedEpisodePath(reserved), true, reserved);
  }
  for (const pattern of ["/{slug}.html", "/x/{id}.html", "/s{season}-ep{episode}.html", "/{year}{month}{day}/{id}.html", "/{id}.html"]) {
    assert.doesNotThrow(() => validateEpisodeUrlPattern(pattern), pattern);
  }
  for (const pattern of [
    "/{reserved}.html",
    "/index.html/{id}.html",
    "/style.css/{slug}.html",
    "/.rssspool/{id}.html",
    "/{slug}",
    "ep{id}.html",
    "/{id}",
    "/index.html",
    "/{slug}.html?x",
    "/{slug}.html#x",
    "/{slug}\\{id}.html",
    "/{Episode}.html",
    "/{unknown}.html",
    "/./{id}.html",
    "/../{id}.html",
    "/a%2F{id}.html",
    "/.html",
    "/{id}.htm",
    "https://evil.example/{id}.html",
  ]) {
    assert.throws(() => validateEpisodeUrlPattern(pattern), AppError, pattern);
  }
});

test("生成値が予約名になる回は公開前に拒否する", async () => {
  const reserved = await parsedFeed([guid("a", "", "Page 2")]);
  await assert.rejects(
    () => assignEpisodePaths(reserved, "/{slug}.html"),
    (error) => error instanceof AppError && error.code === "naming_reserved_path"
  );

});

test("href はセグメントを URL エンコードし、配信側は正規の符号化だけを解釈する", () => {
  assert.equal(encodeEpisodePath("2024/11/ep8.html"), "2024/11/ep8.html");
  assert.equal(encodeEpisodePath("第1回/ep8.html"), "%E7%AC%AC1%E5%9B%9E/ep8.html");
  assert.equal(decodeSitePath("/"), "index.html");
  assert.equal(decodeSitePath("/2024/11/ep8.html?x=1"), null);
  assert.equal(decodeSitePath("/2024/11/ep8.html"), "2024/11/ep8.html");
  assert.equal(decodeSitePath("/%E7%AC%AC1%E5%9B%9E/ep8.html"), "第1回/ep8.html");
  assert.equal(decodeSitePath("/%e7%ac%ac1%e5%9b%9e/ep8.html"), null);
  assert.equal(decodeSitePath("/%2Fep8.html"), null);
  assert.equal(decodeSitePath("/old%2Fep8.html"), null);
  assert.equal(decodeSitePath("/%5Cep8.html"), null);
  assert.equal(decodeSitePath("/%0Aep8.html"), null);
  assert.equal(decodeSitePath("/..%2Fep8.html"), null);
  assert.equal(isValidEpisodePath("/ep8.html"), false);
  assert.equal(decodeSitePath("/%25.html"), "%.html");
  assert.equal(decodeSitePath("/a//b.html"), null);
  assert.equal(decodeSitePath("/a/"), null);
  assert.equal(decodeSitePath(""), null);
  assert.equal(decodeSitePath("/%"), null);
});

test("redirects.txt は1行1件のサイト内転送だけを解析する", () => {
  const rules = parseRedirectsText(`

# コメント
  /old/ep1.html -> /ep1.html
/a/b -> /
  # indent comment
/日本/旧 -> /新
`);
  assert.deepEqual(rules, [
    { from: "/old/ep1.html", to: "/ep1.html" },
    { from: "/a/b", to: "/" },
    { from: "/日本/旧", to: "/新" },
  ]);
  for (const invalid of [
    "/a -> b",
    "/a -> https://evil.example/",
    "a -> /b",
    "/a -> /b -> /c",
    "/a -> ",
    "-> /b",
    "/a -> /b/",
    "/a -> //b",
    "/a -> /../b",
    "/a -> /b?x",
    "/a -> /b#c",
    "/ -> /b",
    "/a -> /%2fb",
    "/a -> /b c",
  ]) {
    assert.throws(() => parseRedirectsText(`/keep -> /ep1.html\n${invalid}\n`), AppError, invalid);
  }
  assert.throws(() => parseRedirectsText("/a -> /b\tc"), AppError);
});

test("転送の重複・連鎖・管理パス・生成ページ衝突を拒否する", () => {
  const generated = new Set(["index.html", "style.css", "page-2.html", "ep1.html"]);
  assert.doesNotThrow(() => validateRedirects(parseRedirectsText("/old -> /ep1.html\n/old2 -> /"), generated));
  assert.throws(() => validateRedirects(parseRedirectsText("/a.html -> /b.html\n/a.html -> /c.html"), generated), (error) => error.code === "config_redirects_duplicate");
  assert.throws(() => validateRedirects(parseRedirectsText("/a.html -> /b.html\n/b.html -> /c.html"), generated), (error) => error.code === "config_redirects_chain");
  assert.throws(() => validateRedirects(parseRedirectsText("/a.html -> /a.html"), generated), (error) => error.code === "config_redirects_chain");
  assert.throws(() => validateRedirects(parseRedirectsText("/current -> /b.html"), generated), (error) => error.code === "config_redirects_admin_path");
  assert.throws(() => validateRedirects(parseRedirectsText("/manifest.json -> /b.html"), generated), (error) => error.code === "config_redirects_admin_path");
  assert.throws(() => validateRedirects(parseRedirectsText("/a -> /current"), generated), (error) => error.code === "config_redirects_admin_path");
  assert.throws(() => validateRedirects(parseRedirectsText("/a -> /manifest.json"), generated), (error) => error.code === "config_redirects_admin_path");
  assert.throws(() => validateRedirects(parseRedirectsText("/a -> /publish/x"), generated), (error) => error.code === "config_redirects_admin_path");
  assert.throws(() => validateRedirects(parseRedirectsText("/old2 -> /b"), generated), (error) => error.code === "config_redirects_target");
  assert.throws(() => validateRedirects(parseRedirectsText("/a -> /style.css"), generated), (error) => error.code === "config_redirects_target");
  assert.doesNotThrow(() => validateRedirects(parseRedirectsText("/a -> /page-2.html"), generated), "generated .html pages are valid targets");
  assert.doesNotThrow(() => validateRedirects(parseRedirectsText("/a -> /page-2.html"), new Set()), "targets are checked without RSS knowledge");
  assert.doesNotThrow(() => validateRedirects(parseRedirectsText("/old -> /episodes/0123456789abcdef0123456789abcdef.html"), generated));
  assert.throws(() => validateRedirects(parseRedirectsText("/ep1.html -> /b.html"), generated), (error) => error.code === "config_redirects_page_conflict");
  assert.throws(() => validateRedirects(parseRedirectsText("/index.html -> /b.html"), generated), (error) => error.code === "config_redirects_page_conflict");
  assert.throws(() => validateRedirects(parseRedirectsText("/page-2.html -> /b.html"), generated), (error) => error.code === "config_redirects_page_conflict");
  assert.throws(() => validateRedirects(parseRedirectsText("/style.css -> /b.html"), generated), (error) => error.code === "config_redirects_page_conflict");
});

test("旧形式の episodes.data でも識別子キーを id から補完して割当てる", async () => {
  const legacyHash = await identifierKey("legacy-1");
  const episodes = [
    { id: "legacy-1", title: "旧データ回", date: "Thu, 01 Jan 2026 00:00:00 GMT", path: `episodes/${legacyHash}.html` },
    { id: "fresh-2", key: await identifierKey("fresh-2"), title: "新形式回", date: "Fri, 02 Jan 2026 00:00:00 GMT", path: "ep1.html", episode: "1" },
  ];
  await assignEpisodePaths(episodes);
  assert.equal(episodes[0].key, legacyHash);
  assert.match(episodes[0].path, /^[0-9a-f]{12}\.html$/);
  assert.equal(episodes[1].path, "ep1.html");
});

test("生成パスが他の回のディレクトリと衝突する組合せを拒否する", () => {
  assert.doesNotThrow(() => assertNoFileDirectoryConflicts(["ep1.html", "2024/11/ep8.html", "index.html"]));
  assert.throws(
    () => assertNoFileDirectoryConflicts(["2024.html", "2024.html/11/ep8.html"]),
    (error) => error instanceof AppError && error.code === "naming_dir_conflict"
  );
  assert.throws(
    () => assertNoFileDirectoryConflicts(new Map([["a", "a.html"], ["b", "a.html/b.html"]])),
    (error) => error instanceof AppError && error.code === "naming_dir_conflict"
  );
});

test("テンプレートの予約プレースホルダ文字・サロゲートペア境界・転送件数上限を安全に処理する", () => {
  assert.throws(
    () => validateEpisodeUrlPattern("/\uE000/{id}.html"),
    (error) => error instanceof AppError && error.code === "config_invalid_episode_url_pattern"
  );
  const longUnicodeTitle = "𠮟".repeat(85);
  const slug = slugifyTitle(longUnicodeTitle);
  assert.equal(Array.from(slug).length, 80);
  assert.equal(slug.isWellFormed(), true);

  const tooManyRules = Array.from({ length: 10001 }, (_, index) => ({
    from: `/old-${index}.html`,
    to: "/ep1.html",
  }));
  assert.throws(
    () => validateRedirects(tooManyRules, new Set(["index.html", "style.css", "ep1.html"])),
    (error) => error instanceof AppError && error.code === "config_redirects_limit"
  );
});
