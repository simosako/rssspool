import test from "node:test";
import assert from "node:assert/strict";
import {
  buildManifest,
  cssFingerprint,
  formatCurrent,
  htmlFormat,
  indexFingerprint,
  isOwnedKey,
  isPublicPath,
  isR2InternalError,
  isVersionId,
  manifestKeys,
  parseCurrent,
  parseManifest,
  planGarbageCollection,
  planPublication,
  R2WriteError,
  resolveManifestKey,
  retryR2Write,
} from "../src/publication.js";
import { parseFeed } from "../src/feed.js";
import { appearance } from "../src/site.js";

const v1 = "11111111-1111-4111-8111-111111111111";
const v2 = "22222222-2222-4222-8222-222222222222";
const v3 = "33333333-3333-4333-8333-333333333333";
const v4 = "44444444-4444-4444-8444-444444444444";
const epA = "episodes/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.html";
const epB = "episodes/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.html";
const epC = "episodes/cccccccccccccccccccccccccccccccc.html";

test("current の旧形式と新形式を検証して解釈する", () => {
  assert.deepEqual(parseCurrent(v1), { format: 1, version: v1 });
  assert.deepEqual(parseCurrent(formatCurrent(v2)), { format: 2, version: v2 });
  for (const invalid of ["", null, undefined, "not-a-uuid", "{}", '{"format":1,"version":"' + v1 + '"}', '{"format":2,"version":"bad"}', "[]"]) {
    assert.equal(parseCurrent(invalid), null);
  }
  assert.equal(isVersionId(v1), true);
  assert.equal(isVersionId("bad"), false);
});

test("対応表の作成・検証・解決と所有キー判定を行う", () => {
  const manifest = buildManifest(v2, [
    ["index.html", v2],
    ["page-2.html", v2],
    ["style.css", v1],
    [epA, v1],
    [epB, v2],
  ]);
  const raw = JSON.stringify(manifest);
  const parsed = parseManifest(raw, v2);
  assert.deepEqual(parsed, manifest);
  assert.equal(parseManifest(raw, v1), null);
  assert.equal(parseManifest("not-json", v2), null);
  assert.equal(parseManifest(JSON.stringify({ ...manifest, format: 1 }), v2), null);
  assert.equal(parseManifest(JSON.stringify({ ...manifest, files: { "bad.htm": 0 } }), v2), null);
  assert.equal(parseManifest(JSON.stringify({ ...manifest, files: { ".html": 0 } }), v2), null);
  assert.equal(parseManifest(JSON.stringify({ ...manifest, files: { "page-02.html": 0 } }), v2), null);
  assert.equal(parseManifest(JSON.stringify({ ...manifest, files: { "page-1.html": 0 } }), v2), null);
  assert.equal(parseManifest(JSON.stringify({ ...manifest, files: { [epA]: 99 } }), v2), null);
  assert.throws(() => buildManifest(v2, [["page-02.html", v2]]), /Invalid manifest entry/);
  assert.throws(() => buildManifest(v2, [["page-1.html", v2]]), /Invalid manifest entry/);

  assert.equal(resolveManifestKey(parsed, "index.html"), `${v2}/index.html`);
  assert.equal(resolveManifestKey(parsed, "page-2.html"), `${v2}/page-2.html`);
  assert.equal(resolveManifestKey(parsed, "style.css"), `${v1}/style.css`);
  assert.equal(resolveManifestKey(parsed, epA), `${v1}/${epA}`);
  assert.equal(resolveManifestKey(parsed, epC), null);
  assert.equal(resolveManifestKey(parsed, "page-3.html"), null);
  assert.equal(resolveManifestKey(parsed, "page-02.html"), null);
  assert.equal(resolveManifestKey(parsed, "constructor"), null);
  assert.equal(resolveManifestKey(parsed, "manifest.json"), null);

  assert.deepEqual(manifestKeys(parsed).sort(), [
    `${v1}/${epA}`,
    `${v1}/style.css`,
    `${v2}/${epB}`,
    `${v2}/index.html`,
    `${v2}/manifest.json`,
    `${v2}/page-2.html`,
  ]);

  assert.equal(isPublicPath("index.html"), true);
  assert.equal(isPublicPath("style.css"), true);
  assert.equal(isPublicPath(epA), true);
  assert.equal(isPublicPath("Page-2.html"), true);
  for (const canonical of ["page-2.html", "page-10.html", "page-12345.html"]) assert.equal(isPublicPath(canonical), true, canonical);
  for (const invalid of ["page-0.html", "page-1.html", "page-02.html", "page-2.html/", "/page-2.html", ["page-2.html"], { toString: () => "page-2.html" }]) {
    assert.equal(isPublicPath(invalid), false, String(invalid));
  }
  assert.equal(isPublicPath("index.html"), true);
  assert.equal(isPublicPath("current"), false);

  assert.equal(isOwnedKey(`${v1}/index.html`, v1), true);
  assert.equal(isOwnedKey(`${v1}/style.css`, v1), true);
  assert.equal(isOwnedKey(`${v1}/manifest.json`, v1), true);
  assert.equal(isOwnedKey(`${v1}/${epA}`, v1), true);
  assert.equal(isOwnedKey(`${v1}/page-2.html`, v1), true);
  assert.equal(isOwnedKey(`${v1}/page-02.html`, v1), false);
  assert.equal(isOwnedKey(`${v1}/page-1.html`, v1), false);
  assert.equal(isOwnedKey(`${v2}/index.html`, v1), false);
  assert.equal(isOwnedKey("current", v1), false);
  assert.equal(isOwnedKey(`${v1}/other.txt`, v1), false);
});

test("分割した一覧を一覧別の指紋で再利用判定し、設定変更・解除で消えた一覧を削除対象にする", async () => {
  const xml = `<rss><channel><title>番組</title><description>紹介</description>
    <item><guid>a</guid><title>A</title><enclosure url="https://example.org/a.mp3"/></item>
    <item><guid>b</guid><title>B</title><enclosure url="https://example.org/b.mp3"/></item>
    <item><guid>c</guid><title>C</title><enclosure url="https://example.org/c.mp3"/></item>
    <item><guid>d</guid><title>D</title><enclosure url="https://example.org/d.mp3"/></item>
  </channel></rss>`;
  const show = await parseFeed(xml);
  const [a, b, c, d] = show.episodes;
  const siteUrl = "https://podcast.example.com";
  const paged = appearance({ episodesPerPage: 2, siteUrl }, "body{}", "");
  const plan = (episodes, theme, baseVersion = null, publishedFiles = new Map(), version = v1) =>
    planPublication({ version, format: 2, info: show, episodes, theme, baseVersion, publishedFiles });
  const filesOf = (result, owner) => new Map([
    ...result.dirtyLists.map((list) => [list.path, { owner_version: owner, fingerprint: list.fingerprint }]),
    ["style.css", { owner_version: owner, fingerprint: result.css.fingerprint }],
    ...result.dirtyEpisodes.map((item) => [item.path, { owner_version: owner, fingerprint: item.fingerprint }]),
  ]);
  const paths = (result) => result.dirtyLists.map((list) => list.path);
  const applied = (published, result, owner) => {
    const next = new Map(published);
    for (const path of result.removedPaths) next.delete(path);
    for (const [path, entry] of filesOf(result, owner)) next.set(path, entry);
    return next;
  };
  const ranges = (result) => result.dirtyLists.map(({ page, pages, total, start, end }) => [page, pages, total, start, end]);

  const initial = await plan(show.episodes, paged);
  assert.equal(initial.changed, true);
  assert.deepEqual(paths(initial), ["index.html", "page-2.html"]);
  assert.deepEqual(ranges(initial), [[1, 2, 4, 0, 2], [2, 2, 4, 2, 4]]);
  assert.equal(initial.dirtyEpisodes.length, 4);
  const files = applied(new Map(), initial, v1);

  const unchanged = await plan(show.episodes, paged, v1, files, v2);
  assert.equal(unchanged.changed, false);
  assert.deepEqual(unchanged.dirtyLists, []);
  assert.deepEqual(unchanged.dirtyEpisodes, []);
  assert.deepEqual(unchanged.removedPaths, []);
  assert.deepEqual(Object.keys(JSON.parse(unchanged.manifest).files).sort(),
    ["index.html", "page-2.html", "style.css", a.path, b.path, c.path, d.path].sort());

  const fresh = { id: "x", title: "X", path: "episodes/dddddddddddddddddddddddddddddddd.html", description: "", links: [] };
  const prepended = await plan([fresh, ...show.episodes], paged, v1, files, v2);
  assert.deepEqual(paths(prepended), ["index.html", "page-2.html", "page-3.html"]);
  assert.deepEqual(prepended.dirtyEpisodes.map((item) => item.id), ["x"]);
  assert.equal(prepended.css.dirty, false);
  assert.deepEqual(prepended.removedPaths, []);

  const renamed = await plan(show.episodes.map((episode) => episode.title === "C" ? { ...episode, title: "C′" } : episode), paged, v1, files, v2);
  assert.deepEqual(paths(renamed), ["page-2.html"]);
  assert.deepEqual(renamed.dirtyEpisodes.map((item) => item.id), ["c"]);
  assert.equal(renamed.changed, true);

  const labelled = await plan(show.episodes, appearance({ episodesPerPage: 2, siteUrl, podcastLabel: "Radio" }, "body{}", ""), v1, files, v2);
  assert.deepEqual(paths(labelled), ["index.html"]);
  assert.deepEqual(labelled.dirtyEpisodes, []);
  assert.equal(labelled.css.dirty, false);

  const three = applied(files, prepended, v2);
  const shrunk = await plan(show.episodes, paged, v2, three, v3);
  assert.deepEqual(paths(shrunk), ["index.html", "page-2.html"]);
  assert.deepEqual(shrunk.dirtyEpisodes, []);
  assert.deepEqual(shrunk.removedPaths, ["page-3.html", fresh.path]);

  const widened = await plan(show.episodes, appearance({ episodesPerPage: 3, siteUrl }, "body{}", ""), v1, files, v2);
  assert.deepEqual(paths(widened), ["index.html", "page-2.html"]);
  assert.deepEqual(widened.dirtyEpisodes, []);
  assert.equal(widened.css.dirty, false);
  assert.deepEqual(ranges(widened), [[1, 2, 4, 0, 3], [2, 2, 4, 3, 4]]);

  const released = await plan(show.episodes, appearance({ siteUrl }, "body{}", ""), v1, files, v2);
  assert.deepEqual(paths(released), ["index.html"]);
  assert.deepEqual(released.dirtyEpisodes, []);
  assert.equal(released.css.dirty, false);
  assert.deepEqual(released.removedPaths, ["page-2.html"]);
  assert.equal(released.dirtyLists[0].fingerprint, await indexFingerprint(2, show, show.episodes, appearance({ siteUrl }, "body{}", "")));

  const full = applied(files, released, v2);
  for (const perPage of [4, 25, Number.MAX_SAFE_INTEGER]) {
    const refit = await plan(show.episodes, appearance({ episodesPerPage: perPage, siteUrl }, "body{}", ""), v2, full, v3);
    assert.equal(refit.changed, false, String(perPage));
    assert.deepEqual(refit.dirtyLists, []);
    assert.deepEqual(refit.removedPaths, []);
  }

  const hidden = appearance({ episodesPerPage: 2, siteUrl, hiddenEpisodes: [`id:${b.key}`] }, "body{}", "");
  const hiddenPlan = await plan(show.episodes, hidden, v1, files, v2);
  assert.deepEqual(paths(hiddenPlan), ["index.html", "page-2.html"]);
  assert.deepEqual(hiddenPlan.dirtyEpisodes, []);
  assert.deepEqual(hiddenPlan.removedPaths, [b.path]);
  assert.deepEqual(ranges(hiddenPlan), [[1, 2, 3, 0, 3], [2, 2, 3, 3, 4]]);

  const trailing = await plan(show.episodes, appearance({ episodesPerPage: 2, siteUrl, hiddenEpisodes: [`id:${d.key}`] }, "body{}", ""), v1, files, v2);
  assert.deepEqual(ranges(trailing), [[1, 2, 3, 0, 2], [2, 2, 3, 2, 3]]);
  assert.deepEqual(trailing.removedPaths, [d.path]);

  const allHidden = await plan(show.episodes, appearance({ episodesPerPage: 2, siteUrl, hiddenEpisodes: show.episodes.map(({ key }) => `id:${key}`) }, "body{}", ""), v1, files, v2);
  assert.deepEqual(paths(allHidden), ["index.html"]);
  assert.deepEqual(ranges(allHidden), [[1, 1, 0, 4, 4]]);
  assert.equal(allHidden.changed, true);
  assert.deepEqual(allHidden.removedPaths.sort(), [a.path, b.path, c.path, d.path, "page-2.html"].sort());
  const noneHidden = await plan(show.episodes, hidden, v2, applied(files, allHidden, v2), v3);
  assert.deepEqual(paths(noneHidden), ["index.html", "page-2.html"]);
  assert.deepEqual(noneHidden.dirtyEpisodes.map((item) => item.id), ["a", "c", "d"]);
});

test("描画入力の指紋比較で変更ファイルだけを再生成対象にする", async () => {
  const xml1 = `<rss><channel><title>番組</title><description>紹介</description>
    <item><guid>a</guid><title>A</title><description>本文A</description><enclosure url="https://example.org/a.mp3"/></item>
    <item><guid>b</guid><title>B</title><description>本文B</description><enclosure url="https://example.org/b.mp3"/></item>
  </channel></rss>`;
  const show1 = await parseFeed(xml1);
  const theme1 = appearance({}, "body{}", "");
  const initial = await planPublication({
    version: v1,
    format: 1,
    info: show1,
    episodes: show1.episodes,
    theme: theme1,
    baseVersion: null,
    publishedFiles: new Map(),
  });
  assert.equal(initial.changed, true);
  assert.deepEqual(initial.dirtyLists.map((list) => list.path), ["index.html"]);
  assert.equal(initial.css.dirty, true);
  assert.equal(initial.dirtyEpisodes.length, 2);

  const publishedFiles = new Map([
    ["index.html", { owner_version: v1, fingerprint: initial.dirtyLists[0].fingerprint }],
    ["style.css", { owner_version: v1, fingerprint: initial.css.fingerprint }],
    ...initial.dirtyEpisodes.map((item) => [item.path, { owner_version: v1, fingerprint: item.fingerprint }]),
  ]);

  const unchanged = await planPublication({
    version: v2,
    format: 1,
    info: show1,
    episodes: show1.episodes,
    theme: theme1,
    baseVersion: v1,
    publishedFiles,
  });
  assert.equal(unchanged.changed, false);
  assert.deepEqual(unchanged.dirtyLists, []);
  assert.equal(unchanged.css.dirty, false);
  assert.equal(unchanged.dirtyEpisodes.length, 0);

  const cssOnly = await planPublication({
    version: v2,
    format: 1,
    info: show1,
    episodes: show1.episodes,
    theme: appearance({}, "body{}", "p{color:red}"),
    baseVersion: v1,
    publishedFiles,
  });
  assert.equal(cssOnly.changed, true);
  assert.deepEqual(cssOnly.dirtyLists, []);
  assert.equal(cssOnly.css.dirty, true);
  assert.equal(cssOnly.dirtyEpisodes.length, 0);

  const reordered = await planPublication({
    version: v2,
    format: 1,
    info: show1,
    episodes: [...show1.episodes].reverse(),
    theme: theme1,
    baseVersion: v1,
    publishedFiles,
  });
  assert.equal(reordered.changed, true);
  assert.deepEqual(reordered.dirtyLists.map((list) => list.path), ["index.html"]);
  assert.equal(reordered.css.dirty, false);
  assert.equal(reordered.dirtyEpisodes.length, 0);

  const formatChanged = await planPublication({
    version: v2,
    format: 2,
    info: show1,
    episodes: show1.episodes,
    theme: theme1,
    baseVersion: v1,
    publishedFiles,
  });
  assert.deepEqual(formatChanged.dirtyLists.map((list) => list.path), ["index.html"]);
  assert.equal(formatChanged.css.dirty, true);
  assert.equal(formatChanged.dirtyEpisodes.length, 2);

  const htmlFormatChanged = await planPublication({
    version: v2,
    format: 1,
    htmlFormat: htmlFormat + 1,
    info: show1,
    episodes: show1.episodes,
    theme: theme1,
    baseVersion: v1,
    publishedFiles,
  });
  assert.equal(htmlFormatChanged.changed, true);
  assert.deepEqual(htmlFormatChanged.dirtyLists.map((list) => list.path), ["index.html"]);
  assert.equal(htmlFormatChanged.css.dirty, false);
  assert.equal(htmlFormatChanged.dirtyEpisodes.length, 2);

  const siteUrlChanged = await planPublication({
    version: v2,
    format: 1,
    info: show1,
    episodes: show1.episodes,
    theme: appearance({ siteUrl: "https://podcast.example.com/" }, "body{}", ""),
    baseVersion: v1,
    publishedFiles,
  });
  assert.equal(siteUrlChanged.changed, true);
  assert.deepEqual(siteUrlChanged.dirtyLists.map((list) => list.path), ["index.html"]);
  assert.equal(siteUrlChanged.css.dirty, false);
  assert.equal(siteUrlChanged.dirtyEpisodes.length, 2);

  const epImageAdded = await planPublication({
    version: v2,
    format: 1,
    info: show1,
    episodes: [{ ...show1.episodes[0], image: "https://img.example.com/a.png" }, show1.episodes[1]],
    theme: theme1,
    baseVersion: v1,
    publishedFiles,
  });
  assert.equal(epImageAdded.changed, true);
  assert.deepEqual(epImageAdded.dirtyLists, []);
  assert.equal(epImageAdded.css.dirty, false);
  assert.deepEqual(epImageAdded.dirtyEpisodes.map((item) => item.id), ["a"]);

  const showWithCover = await parseFeed(xml1.replace("<description>", '<itunes:image href="https://img.example.com/cover.png"/><description>'));
  const coverPlan = await planPublication({
    version: v1,
    format: 1,
    info: showWithCover,
    episodes: [{ ...showWithCover.episodes[0], image: "https://img.example.com/a.png" }, showWithCover.episodes[1]],
    theme: theme1,
    baseVersion: null,
    publishedFiles: new Map(),
  });
  const coverFiles = new Map([
    ["index.html", { owner_version: v1, fingerprint: coverPlan.dirtyLists[0].fingerprint }],
    ["style.css", { owner_version: v1, fingerprint: coverPlan.css.fingerprint }],
    ...coverPlan.dirtyEpisodes.map((item) => [item.path, { owner_version: v1, fingerprint: item.fingerprint }]),
  ]);
  const sameAsCover = await planPublication({
    version: v2,
    format: 1,
    info: showWithCover,
    episodes: [
      { ...showWithCover.episodes[0], image: "https://img.example.com/a.png" },
      { ...showWithCover.episodes[1], image: "https://img.example.com/cover.png" },
    ],
    theme: theme1,
    baseVersion: v1,
    publishedFiles: coverFiles,
  });
  assert.equal(sameAsCover.changed, false);

  const coverChanged = await planPublication({
    version: v2,
    format: 1,
    info: { ...showWithCover, cover: "https://img.example.com/cover-v2.png" },
    episodes: [{ ...showWithCover.episodes[0], image: "https://img.example.com/a.png" }, showWithCover.episodes[1]],
    theme: theme1,
    baseVersion: v1,
    publishedFiles: coverFiles,
  });
  assert.deepEqual(coverChanged.dirtyLists.map((list) => list.path), ["index.html"]);
  assert.equal(coverChanged.css.dirty, false);
  assert.deepEqual(coverChanged.dirtyEpisodes.map((item) => item.id), ["a", "b"]);

  const step17Digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([
    "index",
    2,
    htmlFormat,
    "en",
    show1.title,
    null,
    null,
    "",
    show1.description,
    show1.episodes.map((episode) => [episode.path, episode.title, episode.date]),
  ])));
  const step17IndexFp = Array.from(new Uint8Array(step17Digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const defaultTheme = appearance({}, "body{}", "");
  const explicitDefaultTheme = appearance({ podcastLabel: "  PODCAST  " }, "body{}", "");
  assert.equal(await indexFingerprint(2, show1, show1.episodes, defaultTheme), step17IndexFp);
  assert.equal(await indexFingerprint(2, show1, show1.episodes, explicitDefaultTheme), step17IndexFp);
  assert.equal(JSON.stringify({ ...explicitDefaultTheme, htmlFormat }), JSON.stringify({ ...defaultTheme, htmlFormat }));

  const labelBaseline = await planPublication({
    version: v1,
    format: 2,
    info: show1,
    episodes: show1.episodes,
    theme: defaultTheme,
    baseVersion: null,
    publishedFiles: new Map(),
  });
  const labelFiles = new Map([
    ["index.html", { owner_version: v1, fingerprint: labelBaseline.dirtyLists[0].fingerprint }],
    ["style.css", { owner_version: v1, fingerprint: labelBaseline.css.fingerprint }],
    ...labelBaseline.dirtyEpisodes.map((item) => [item.path, { owner_version: v1, fingerprint: item.fingerprint }]),
  ]);
  const explicitDefaultPlan = await planPublication({
    version: v2,
    format: 2,
    info: show1,
    episodes: show1.episodes,
    theme: explicitDefaultTheme,
    baseVersion: v1,
    publishedFiles: labelFiles,
  });
  assert.equal(explicitDefaultPlan.changed, false);

  const customLabelTheme = appearance({ podcastLabel: "  Radio & <音声>  " }, "body{}", "");
  const customLabelPlan = await planPublication({
    version: v2,
    format: 2,
    info: show1,
    episodes: show1.episodes,
    theme: customLabelTheme,
    baseVersion: v1,
    publishedFiles: labelFiles,
  });
  assert.equal(customLabelPlan.changed, true);
  assert.deepEqual(customLabelPlan.dirtyLists.map((list) => list.path), ["index.html"]);
  assert.equal(customLabelPlan.css.dirty, false);
  assert.deepEqual(customLabelPlan.dirtyEpisodes, []);
  const customLabelFiles = new Map([
    ["index.html", { owner_version: v2, fingerprint: customLabelPlan.dirtyLists[0].fingerprint }],
    ["style.css", { owner_version: v1, fingerprint: labelBaseline.css.fingerprint }],
    ...labelBaseline.dirtyEpisodes.map((item) => [item.path, { owner_version: v1, fingerprint: item.fingerprint }]),
  ]);
  const sameTrimmedLabelPlan = await planPublication({
    version: v3,
    format: 2,
    info: show1,
    episodes: show1.episodes,
    theme: appearance({ podcastLabel: "Radio & <音声>" }, "body{}", ""),
    baseVersion: v2,
    publishedFiles: customLabelFiles,
  });
  assert.equal(sameTrimmedLabelPlan.changed, false);

  const hiddenLabelPlan = await planPublication({
    version: v3,
    format: 2,
    info: show1,
    episodes: show1.episodes,
    theme: appearance({ podcastLabel: "" }, "body{}", ""),
    baseVersion: v2,
    publishedFiles: customLabelFiles,
  });
  assert.equal(hiddenLabelPlan.changed, true);
  assert.deepEqual(hiddenLabelPlan.dirtyLists.map((list) => list.path), ["index.html"]);
  assert.equal(hiddenLabelPlan.css.dirty, false);
  assert.deepEqual(hiddenLabelPlan.dirtyEpisodes, []);
  const hiddenLabelFiles = new Map([
    ["index.html", { owner_version: v3, fingerprint: hiddenLabelPlan.dirtyLists[0].fingerprint }],
    ["style.css", { owner_version: v1, fingerprint: labelBaseline.css.fingerprint }],
    ...labelBaseline.dirtyEpisodes.map((item) => [item.path, { owner_version: v1, fingerprint: item.fingerprint }]),
  ]);
  const blankLabelPlan = await planPublication({
    version: v4,
    format: 2,
    info: show1,
    episodes: show1.episodes,
    theme: appearance({ podcastLabel: "   " }, "body{}", ""),
    baseVersion: v3,
    publishedFiles: hiddenLabelFiles,
  });
  assert.equal(blankLabelPlan.changed, false);

  const restoredLabelPlan = await planPublication({
    version: v4,
    format: 2,
    info: show1,
    episodes: show1.episodes,
    theme: defaultTheme,
    baseVersion: v3,
    publishedFiles: hiddenLabelFiles,
  });
  assert.equal(restoredLabelPlan.changed, true);
  assert.deepEqual(restoredLabelPlan.dirtyLists.map((list) => list.path), ["index.html"]);
  assert.equal(restoredLabelPlan.css.dirty, false);
  assert.deepEqual(restoredLabelPlan.dirtyEpisodes, []);
  assert.equal(restoredLabelPlan.dirtyLists[0].fingerprint, step17IndexFp);

  const lowerLabelPlan = await planPublication({
    version: v2,
    format: 2,
    info: show1,
    episodes: show1.episodes,
    theme: appearance({ podcastLabel: "podcast" }, "body{}", ""),
    baseVersion: v1,
    publishedFiles: labelFiles,
  });
  assert.equal(lowerLabelPlan.changed, true);
  assert.deepEqual(lowerLabelPlan.dirtyLists.map((list) => list.path), ["index.html"]);
  assert.equal(lowerLabelPlan.css.dirty, false);
  assert.deepEqual(lowerLabelPlan.dirtyEpisodes, []);
});

test("削除計画で共有・直前版・作業中・放棄版・所有不明キーを正しく分類する", () => {
  const m1 = JSON.stringify(buildManifest(v1, [
    ["index.html", v1],
    ["style.css", v1],
    [epA, v1],
    [epB, v1],
  ]));
  const m2 = JSON.stringify(buildManifest(v2, [
    ["index.html", v2],
    ["style.css", v1],
    [epA, v1],
    [epB, v2],
  ]));
  const m3 = JSON.stringify(buildManifest(v3, [
    ["index.html", v3],
    ["style.css", v1],
    [epA, v1],
    [epB, v3],
    [epC, v3],
  ]));
  const stagingVersion = "55555555-5555-4555-8555-555555555555";
  const mStaging = JSON.stringify(buildManifest(stagingVersion, [
    ["index.html", stagingVersion],
    ["style.css", v1],
    [epA, v1],
    [epB, v3],
    [epC, v3],
  ]));

  const ownedKeys = [
    { key: `${v1}/index.html`, version: v1 },
    { key: `${v1}/style.css`, version: v1 },
    { key: `${v1}/${epA}`, version: v1 },
    { key: `${v1}/${epB}`, version: v1 },
    { key: `${v1}/manifest.json`, version: v1 },
    { key: `${v2}/index.html`, version: v2 },
    { key: `${v2}/${epB}`, version: v2 },
    { key: `${v2}/manifest.json`, version: v2 },
    { key: `${v3}/index.html`, version: v3 },
    { key: `${v3}/${epB}`, version: v3 },
    { key: `${v3}/${epC}`, version: v3 },
    { key: `${v3}/manifest.json`, version: v3 },
    { key: `${v4}/index.html`, version: v4 },
    { key: `${v4}/${epC}`, version: v4 },
    { key: `${stagingVersion}/index.html`, version: stagingVersion },
  ];
  const bucketKeys = [
    "current",
    ...ownedKeys.map((entry) => entry.key),
    "66666666-6666-4666-8666-666666666666/index.html",
    "unmanaged/notes.txt",
  ];
  const versions = [
    { version: v3, format: 2, role: "current", manifest: m3 },
    { version: v2, format: 2, role: "previous", manifest: m2 },
    { version: stagingVersion, format: 2, role: "staging", manifest: mStaging },
  ];

  const result = planGarbageCollection({
    currentR2: { format: 2, version: v3 },
    versions,
    ownedKeys,
    bucketKeys,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.candidates, [
    `${v1}/${epB}`,
    `${v1}/index.html`,
    `${v1}/manifest.json`,
    `${v4}/${epC}`,
    `${v4}/index.html`,
  ]);
  assert.equal(result.protectedKeys.has(`${v1}/style.css`), true);
  assert.equal(result.protectedKeys.has(`${v1}/${epA}`), true);
  assert.equal(result.protectedKeys.has(`${v2}/index.html`), true);
  assert.equal(result.protectedKeys.has(`${v2}/${epB}`), true);
  assert.equal(result.protectedKeys.has(`${v2}/manifest.json`), true);
  assert.equal(result.protectedKeys.has(`${stagingVersion}/index.html`), true);
  assert.deepEqual(result.unmanaged, [
    "66666666-6666-4666-8666-666666666666/index.html",
    "unmanaged/notes.txt",
  ]);

  const mismatch = planGarbageCollection({
    currentR2: { format: 2, version: v2 },
    versions,
    ownedKeys,
    bucketKeys,
  });
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.reason, "current_mismatch");
  assert.deepEqual(mismatch.candidates, []);

  const legacyProtected = planGarbageCollection({
    currentR2: { format: 2, version: v2 },
    versions: [
      { version: v2, format: 2, role: "current", manifest: m2 },
      { version: v1, format: 1, role: "previous", manifest: JSON.stringify(["index.html", "style.css", epA]) },
    ],
    ownedKeys: [
      { key: `${v1}/index.html`, version: v1 },
      { key: `${v1}/style.css`, version: v1 },
      { key: `${v1}/${epA}`, version: v1 },
      { key: `${v2}/index.html`, version: v2 },
      { key: `${v2}/${epB}`, version: v2 },
      { key: `${v2}/manifest.json`, version: v2 },
      { key: `${v4}/index.html`, version: v4 },
      { key: "current", version: v4 },
    ],
    bucketKeys: ["current", `${v1}/index.html`, `${v4}/index.html`, "legacy-unknown/index.html"],
  });
  assert.equal(legacyProtected.ok, true);
  assert.deepEqual(legacyProtected.candidates, [`${v4}/index.html`]);
  assert.equal(legacyProtected.protectedKeys.has(`${v1}/index.html`), true);
  assert.deepEqual(legacyProtected.unmanaged, ["current", "legacy-unknown/index.html"]);

  const switchingStaging = planGarbageCollection({
    currentR2: { format: 2, version: v2 },
    versions: [
      { version: v2, format: 2, role: "current", manifest: m2 },
      { version: v3, format: 2, role: "staging", manifest: m3 },
    ],
    ownedKeys: [
      { key: `${v1}/style.css`, version: v1 },
      { key: `${v1}/${epA}`, version: v1 },
      { key: `${v1}/index.html`, version: v1 },
      { key: `${v2}/index.html`, version: v2 },
      { key: `${v2}/${epB}`, version: v2 },
      { key: `${v2}/manifest.json`, version: v2 },
      { key: `${v3}/index.html`, version: v3 },
      { key: `${v3}/${epB}`, version: v3 },
      { key: `${v3}/${epC}`, version: v3 },
      { key: `${v3}/manifest.json`, version: v3 },
    ],
  });
  assert.equal(switchingStaging.ok, true);
  assert.deepEqual(switchingStaging.candidates, [`${v1}/index.html`]);
  assert.equal(switchingStaging.protectedKeys.has(`${v3}/manifest.json`), true);
  assert.equal(switchingStaging.protectedKeys.has(`${v3}/${epC}`), true);

  const corruptManifest = planGarbageCollection({
    currentR2: { format: 2, version: v2 },
    versions: [{ version: v2, format: 2, role: "current", manifest: "{bad" }],
    ownedKeys: [{ key: `${v4}/index.html`, version: v4 }],
  });
  assert.equal(corruptManifest.ok, false);
  assert.equal(corruptManifest.reason, "invalid_manifest");
  assert.deepEqual(corruptManifest.candidates, []);

  assert.ok(m1.length > 0);
});

test("表示言語の変更時だけ全 HTML を再生成し、CSS を再利用し、同じ解決言語なら差分なしにする", async () => {
  const xml = `<rss><channel><title>番組</title><language>ja</language>
    <item><guid>a</guid><title>A</title><enclosure url="https://example.org/a.mp3"/></item>
    <item><guid>b</guid><title>B</title><enclosure url="https://example.org/b.mp3"/></item>
    <item><guid>c</guid><title>C</title><enclosure url="https://example.org/c.mp3"/></item>
  </channel></rss>`;
  const show = await parseFeed(xml);
  const auto = appearance({ episodesPerPage: 2 }, "body{}", "");
  assert.equal(await cssFingerprint(2, auto), await cssFingerprint(2, appearance({ episodesPerPage: 2, language: "ja" }, "body{}", "")));
  assert.equal(await cssFingerprint(2, auto), await cssFingerprint(2, appearance({ episodesPerPage: 2, language: "en" }, "body{}", "")));
  const initial = await planPublication({
    version: v1,
    format: 2,
    info: show,
    episodes: show.episodes,
    theme: auto,
    baseVersion: null,
    publishedFiles: new Map(),
  });
  const published = new Map([
    ...initial.dirtyLists.map((item) => [item.path, { owner_version: v1, fingerprint: item.fingerprint }]),
    ["style.css", { owner_version: v1, fingerprint: initial.css.fingerprint }],
    ...initial.dirtyEpisodes.map((item) => [item.path, { owner_version: v1, fingerprint: item.fingerprint }]),
  ]);

  const sameTag = await planPublication({
    version: v2,
    format: 2,
    info: { ...show, language: "ja-JP" },
    episodes: show.episodes,
    theme: auto,
    baseVersion: v1,
    publishedFiles: published,
  });
  assert.equal(sameTag.changed, false);
  assert.deepEqual(sameTag.dirtyLists, []);
  assert.equal(sameTag.css.dirty, false);
  assert.deepEqual(sameTag.dirtyEpisodes, []);

  const explicitSame = await planPublication({
    version: v2,
    format: 2,
    info: { ...show, language: "ja-JP" },
    episodes: show.episodes,
    theme: appearance({ episodesPerPage: 2, language: "ja" }, "body{}", ""),
    baseVersion: v1,
    publishedFiles: published,
  });
  assert.equal(explicitSame.changed, false);
  assert.equal(explicitSame.css.dirty, false);

  const overrideEn = await planPublication({
    version: v2,
    format: 2,
    info: { ...show, language: "ja-JP" },
    episodes: show.episodes,
    theme: appearance({ episodesPerPage: 2, language: "en" }, "body{}", ""),
    baseVersion: v1,
    publishedFiles: published,
  });
  assert.equal(overrideEn.changed, true);
  assert.deepEqual(overrideEn.dirtyLists.map((item) => item.path), ["index.html", "page-2.html"]);
  assert.equal(overrideEn.css.dirty, false);
  assert.equal(overrideEn.dirtyEpisodes.length, 3);
});

test("R2 内部エラー 10001 の末尾表記だけを厳密に判定する", () => {
  for (const error of [
    new Error("put: We encountered an internal error. Please try again. (10001)"),
    new Error("We encountered an internal error. Please try again. (10001)"),
  ]) {
    assert.equal(isR2InternalError(error), true, error.message);
  }
  for (const error of [
    new Error("(10001)"),
    new Error(" (10001)"),
    new Error("put: We encountered an internal error.(10001)"),
    new Error("put: We encountered an internal error. 10001"),
    new Error("put: We encountered an internal error. (10001) retry"),
    new Error("put: We encountered an internal error. (10001) "),
    new Error("put: We encountered an internal error. (10001)\n"),
    new Error("put: We encountered an internal error. (10002)"),
    new Error("put: Too many requests (10058)"),
    new Error("put: We encountered an internal error. (100010)"),
    "put: We encountered an internal error. Please try again. (10001)",
    { message: "put: We encountered an internal error. Please try again. (10001)" },
    { code: 10001 },
    null,
    undefined,
    10001,
  ]) {
    assert.equal(isR2InternalError(error), false, String(error));
  }
});

test("R2 書き込み再試行は 200・500・1000 ms で最大 3 回試し、対象外エラーと上限到達で止める", async () => {
  const internalError = () => new Error("put: We encountered an internal error. Please try again. (10001)");

  const trace = [];
  let attempt = 0;
  const result = await retryR2Write(
    async () => {
      attempt++;
      trace.push(["write", attempt]);
      if (attempt <= 3) throw internalError();
      return "ok";
    },
    {
      wait: async (ms) => {
        trace.push(["wait", ms]);
      },
      onRetry: (details) => {
        trace.push(["retry", details]);
      },
    }
  );
  assert.equal(result, "ok");
  assert.deepEqual(trace, [
    ["write", 1],
    ["retry", { operation: "r2_put", retries: 1, code: 10001 }],
    ["wait", 200],
    ["write", 2],
    ["retry", { operation: "r2_put", retries: 2, code: 10001 }],
    ["wait", 500],
    ["write", 3],
    ["retry", { operation: "r2_put", retries: 3, code: 10001 }],
    ["wait", 1000],
    ["write", 4],
  ]);

  const rateLimit = new Error("put: Rate limit exceeded (10058)");
  const denied = new Error("put: Access denied");
  for (const { errors, waits, details } of [
    {
      errors: Array.from({ length: 4 }, internalError),
      waits: [200, 500, 1000],
      details: { operation: "r2_put", retries: 3, code: 10001 },
    },
    {
      errors: [rateLimit],
      waits: [],
      details: { operation: "r2_put", retries: 0 },
    },
    {
      errors: [internalError(), denied],
      waits: [200],
      details: { operation: "r2_put", retries: 1 },
    },
  ]) {
    const actualWaits = [];
    const retries = [];
    let calls = 0;
    await assert.rejects(
      () => retryR2Write(
        async () => { throw errors[calls++]; },
        {
          wait: async (ms) => actualWaits.push(ms),
          onRetry: (entry) => retries.push(entry),
        }
      ),
      (error) => {
        assert.ok(error instanceof R2WriteError);
        assert.deepEqual(error.details, details);
        assert.equal(error.cause, errors.at(-1));
        return true;
      }
    );
    assert.equal(calls, errors.length);
    assert.deepEqual(actualWaits, waits);
    assert.deepEqual(retries, waits.map((_, i) => ({ operation: "r2_put", retries: i + 1, code: 10001 })));
  }
});

test("buildManifest は redirects のキーを昇順で正規化して保存する", () => {
  const manifest = buildManifest(
    v1,
    [["index.html", v1], ["style.css", v1], ["ep1.html", v1]],
    { "/z-old.html": "/ep1.html", "/a-old.html": "/", "/m-old.html": "/ep1.html" }
  );
  assert.deepEqual(Object.keys(manifest.redirects), ["/a-old.html", "/m-old.html", "/z-old.html"]);
  assert.deepEqual(parseManifest(JSON.stringify(manifest), v1).redirects, manifest.redirects);
});
