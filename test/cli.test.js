import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { runCli } from "../src/commands.js";
import { validateRssUrl } from "../src/generate.js";
import { createCapture, createTtyInput, listedPaths, startTestServer } from "./helpers.js";

const execFileAsync = promisify(execFile);
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const cliPath = fileURLToPath(new URL("../src/cli.js", import.meta.url));
const packageJson = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

const sampleFeed = `<rss version="2.0"><channel>
  <title>Sample Show</title>
  <description>A sample podcast feed.</description>
  <item>
    <guid isPermaLink="false">ep-001</guid>
    <title>Episode One</title>
    <description>First episode notes.</description>
    <pubDate>Thu, 01 Jan 2026 00:00:00 GMT</pubDate>
    <enclosure url="https://example.org/ep-001.mp3"/>
  </item>
  <item>
    <guid isPermaLink="false">ep-002</guid>
    <title>Episode Two</title>
    <description>Second episode notes.</description>
    <pubDate>Fri, 02 Jan 2026 00:00:00 GMT</pubDate>
    <enclosure url="https://example.org/ep-002.mp3"/>
  </item>
</channel></rss>`;

async function runSubprocess(args, cwd, extraEnv = {}) {
  const env = {
    ...process.env,
    LANG: "en_US.UTF-8",
    LC_ALL: "",
    LC_MESSAGES: "",
    RSSSPOOL_LANG: "",
    ...extraEnv,
  };
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [cliPath, ...args], { cwd, env });
    return { code: 0, stdout, stderr };
  } catch (error) {
    return { code: error.code ?? 1, stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
  }
}

test("CLI --help と --version を認証なしで表示し、不正なコマンドを拒否する", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "rssspool-cli-help-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));

  for (const args of [["--help"], ["-h"], ["help"]]) {
    const result = await runSubprocess(args, cwd);
    assert.equal(result.code, 0);
    assert.match(result.stdout, /Usage: rssspool <command>/);
    assert.match(result.stdout, /\binit\b/);
    assert.match(result.stdout, /\bpreview\b/);
    assert.match(result.stdout, /\bdoctor\b/);
    assert.match(result.stdout, /\bdeploy\b/);
    assert.match(result.stdout, /\bsync\b/);
    assert.match(result.stdout, /\bupgrade\b/);
    assert.equal(result.stderr, "");
  }

  for (const [cmd, pattern] of [
    ["init", /Usage: rssspool init <directory>/],
    ["preview", /Usage: rssspool preview/],
    ["doctor", /Usage: rssspool doctor/],
    ["deploy", /Usage: rssspool deploy/],
    ["sync", /Usage: rssspool sync/],
    ["upgrade", /Usage: rssspool upgrade/],
  ]) {
    for (const args of [[cmd, "--help"], ["help", cmd]]) {
      const result = await runSubprocess(args, cwd);
      assert.equal(result.code, 0);
      assert.match(result.stdout, pattern);
    }
  }

  for (const args of [["--version"], ["-v"], ["-V"]]) {
    const result = await runSubprocess(args, cwd);
    assert.equal(result.code, 0);
    assert.equal(result.stdout.trim(), packageJson.version);
    assert.equal(result.stderr, "");
  }

  for (const args of [[], ["unknown-cmd"], ["--unknown"], ["--version", "extra"]]) {
    const result = await runSubprocess(args, cwd);
    assert.notEqual(result.code, 0);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Usage: rssspool/);
  }

  for (const args of [
    ["https://alice:argsecret@example.com/feed.xml"],
    ["--rss=https://alice:argsecret@example.com/feed.xml"],
    ["help", "https://alice:argsecret@example.com/feed.xml"],
    ["init", "my-show", "--bad=https://alice:argsecret@example.com/feed.xml"],
    ["preview", "--bad=https://alice:argsecret@example.com/feed.xml"],
    ["preview", "--rss", "https://alice:argsecret@example.com/feed.xml"],
  ]) {
    const result = await runSubprocess(args, cwd);
    assert.notEqual(result.code, 0);
    assert.ok(!result.stdout.includes("argsecret"));
    assert.ok(!result.stderr.includes("argsecret"));
    assert.ok(!result.stderr.includes("alice"));
  }
});

test("validateRssUrl は公開 HTTP(S) URL を受け入れ、認証情報や不正 URL を秘密なしで拒否する", () => {
  assert.equal(validateRssUrl("https://example.com/feed.xml"), "https://example.com/feed.xml");
  assert.equal(validateRssUrl("http://127.0.0.1:8080/rss.xml?a=1&b=2"), "http://127.0.0.1:8080/rss.xml?a=1&b=2");
  assert.equal(validateRssUrl("https://example.com/@show/feed.xml"), "https://example.com/@show/feed.xml");

  const secretInputs = [
    "https://user:supersecret@example.com/feed.xml",
    "https://token98765@example.com/feed.xml",
    "https://@example.com/feed.xml",
    "http://:passonly@example.com/feed.xml",
  ];
  for (const input of secretInputs) {
    assert.throws(
      () => validateRssUrl(input),
      (error) => {
        assert.match(error.message, /credentials/i);
        assert.ok(!error.message.includes("supersecret"));
        assert.ok(!error.message.includes("token98765"));
        assert.ok(!error.message.includes("passonly"));
        assert.ok(!error.message.includes("example.com"));
        return true;
      }
    );
  }

  for (const invalid of [
    "",
    "   ",
    null,
    undefined,
    "ftp://example.com/feed.xml",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "https:example.com/feed.xml",
    "https:///feed.xml",
    "https://example.com/feed with space",
    "https://example.com/feed\n.xml",
    "https://example.com\\@evil",
    "not-a-url",
  ]) {
    assert.throws(() => validateRssUrl(invalid), /Invalid RSS URL/);
  }
});

test("rssspool init は非対話・対話の両方で独立プロジェクトを作成し、シェルへ URL を埋め込まない", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "rssspool-cli-init-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));

  const feedUrl = "https://example.com/feed.xml?a=1&b=$(id)";
  const result = await runSubprocess(["init", "My Show!", "--rss", feedUrl], cwd);
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /Next steps:/);
  assert.match(result.stdout, /cd 'My Show!'/);
  assert.match(result.stdout, /npm install/);
  assert.match(result.stdout, /npm run preview/);

  const projectDir = join(cwd, "My Show!");
  assert.deepEqual((await readdir(projectDir)).sort(), [
    ".gitignore",
    "custom.css",
    "package.json",
    "rssspool.feed.json",
    "rssspool.json",
  ]);

  const createdPkg = JSON.parse(await readFile(join(projectDir, "package.json"), "utf8"));
  assert.equal(createdPkg.name, "my-show");
  assert.equal(createdPkg.private, true);
  assert.deepEqual(createdPkg.scripts, {
    preview: "rssspool preview",
    doctor: "rssspool doctor",
    deploy: "rssspool deploy",
    sync: "rssspool sync",
    upgrade: "rssspool upgrade",
  });
  assert.deepEqual(createdPkg.dependencies, {
    cf: "~1.4.0",
    rssspool: packageJson.version,
  });
  assert.deepEqual(createdPkg.allowScripts, {
    esbuild: false,
    workerd: false,
  });
  assert.deepEqual(createdPkg.overrides, {
    miniflare: {
      "ws@>=8.0.0 <=8.23.3": "^8.23.4",
    },
  });
  assert.ok(!JSON.stringify(createdPkg.scripts).includes("example.com"));

  const createdFeed = JSON.parse(await readFile(join(projectDir, "rssspool.feed.json"), "utf8"));
  assert.deepEqual(createdFeed, { rssUrl: feedUrl });
  assert.deepEqual(JSON.parse(await readFile(join(projectDir, "rssspool.json"), "utf8")), {});
  assert.equal((await readFile(join(projectDir, "custom.css"), "utf8")).trim(), "");
  const gitignore = await readFile(join(projectDir, ".gitignore"), "utf8");
  assert.match(gitignore, /node_modules\//);
  assert.match(gitignore, /\/dist\//);
  assert.match(gitignore, /\/\.rssspool-\*\//);
  assert.match(gitignore, /\/\.dev\.vars\*/);

  const emptyDir = join(cwd, "interactive-show");
  await mkdir(emptyDir);
  const stdout = createCapture();
  const stderr = createCapture();
  const code = await runCli(["init", "."], {
    cwd: emptyDir,
    env: { LANG: "en_US.UTF-8" },
    stdin: createTtyInput(["  https://example.org/podcast.xml  \n"]),
    stdout: stdout.stream,
    stderr: stderr.stream,
  });
  assert.equal(code, 0, stderr.text());
  assert.match(stdout.text(), /Public RSS URL:/);
  assert.doesNotMatch(stdout.text(), /\bcd\b/);
  assert.match(stdout.text(), /npm install/);
  assert.match(stdout.text(), /npm run preview/);
  const interactivePkg = JSON.parse(await readFile(join(emptyDir, "package.json"), "utf8"));
  assert.equal(interactivePkg.name, "interactive-show");
  assert.equal(interactivePkg.dependencies.rssspool, packageJson.version);
  assert.deepEqual(
    JSON.parse(await readFile(join(emptyDir, "rssspool.feed.json"), "utf8")),
    { rssUrl: "https://example.org/podcast.xml" }
  );
});

test("rssspool init は既存ファイルの上書き、不正入力、非対話の入力不足を拒否し秘密を表示しない", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "rssspool-cli-guard-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));

  const nonEmpty = join(cwd, "existing");
  await mkdir(nonEmpty);
  await writeFile(join(nonEmpty, "rssspool.json"), '{"title":"Keep Me"}\n');
  const existingResult = await runSubprocess(["init", "existing", "--rss", "https://example.com/feed.xml"], cwd);
  assert.notEqual(existingResult.code, 0);
  assert.match(existingResult.stderr, /not empty/i);
  assert.deepEqual(await readdir(nonEmpty), ["rssspool.json"]);
  assert.equal(await readFile(join(nonEmpty, "rssspool.json"), "utf8"), '{"title":"Keep Me"}\n');

  const dotfileDir = join(cwd, "has-dotfile");
  await mkdir(dotfileDir);
  await writeFile(join(dotfileDir, ".env"), "SECRET=1\n");
  const dotfileResult = await runSubprocess(["init", "has-dotfile", "--rss", "https://example.com/feed.xml"], cwd);
  assert.notEqual(dotfileResult.code, 0);
  assert.deepEqual(await readdir(dotfileDir), [".env"]);
  assert.equal(await readFile(join(dotfileDir, ".env"), "utf8"), "SECRET=1\n");

  const existingFile = join(cwd, "plain-file");
  await writeFile(existingFile, "keep");
  const fileResult = await runSubprocess(["init", "plain-file", "--rss", "https://example.com/feed.xml"], cwd);
  assert.notEqual(fileResult.code, 0);
  assert.equal(await readFile(existingFile, "utf8"), "keep");

  const emptyTarget = join(cwd, "empty-target");
  await mkdir(emptyTarget);
  await symlink(emptyTarget, join(cwd, "link-target"));
  const linkResult = await runSubprocess(["init", "link-target", "--rss", "https://example.com/feed.xml"], cwd);
  assert.notEqual(linkResult.code, 0);
  assert.deepEqual(await readdir(emptyTarget), []);

  const missingRss = await runSubprocess(["init", "no-rss-show"], cwd);
  assert.notEqual(missingRss.code, 0);
  assert.match(missingRss.stderr, /--rss/);
  assert.ok(!(await readdir(cwd)).includes("no-rss-show"));

  const missingDir = await runSubprocess(["init", "--rss", "https://example.com/feed.xml"], cwd);
  assert.notEqual(missingDir.code, 0);
  assert.match(missingDir.stderr, /<directory>/);

  const secretUrl = "https://alice:topsecretpass@example.com/private.xml";
  const credResult = await runSubprocess(["init", "secret-show", "--rss", secretUrl], cwd);
  assert.notEqual(credResult.code, 0);
  assert.match(credResult.stderr, /credentials/i);
  assert.ok(!credResult.stdout.includes("topsecretpass"));
  assert.ok(!credResult.stderr.includes("topsecretpass"));
  assert.ok(!credResult.stderr.includes("alice"));
  assert.ok(!(await readdir(cwd)).includes("secret-show"));

  const invalidResult = await runSubprocess(["init", "bad-url-show", "--rss", "ftp://example.com/feed.xml"], cwd);
  assert.notEqual(invalidResult.code, 0);
  assert.ok(!(await readdir(cwd)).includes("bad-url-show"));

  for (const lines of [["\n"], [], ["https://bob:promptsecret@example.com/feed.xml\n"]]) {
    const stdout = createCapture();
    const stderr = createCapture();
    const code = await runCli(["init", "tty-fail"], {
      cwd,
      stdin: createTtyInput(lines),
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    assert.notEqual(code, 0);
    assert.ok(!stderr.text().includes("promptsecret"));
    assert.ok(!stdout.text().includes("promptsecret"));
    assert.ok(!(await readdir(cwd)).includes("tty-fail"));
  }
});

test("rssspool preview は利用者の設定と CSS で生成し、失敗時は既存出力と設定を保持する", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "rssspool-cli-preview-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));

  let status = 200;
  let body = sampleFeed;
  const { origin } = await startTestServer(t, (_, response) => {
    response.statusCode = status;
    response.end(body);
  });

  const feedUrl = `${origin}/feed.xml`;
  const initResult = await runSubprocess(["init", "my-podcast", "--rss", feedUrl], cwd);
  assert.equal(initResult.code, 0, initResult.stderr);

  const projectDir = join(cwd, "my-podcast");
  const firstRun = await runSubprocess(["preview"], projectDir);
  assert.equal(firstRun.code, 0, firstRun.stderr);
  assert.match(firstRun.stdout, /Generated Sample Show \(2 episodes\)/);
  assert.match(firstRun.stdout, /Output: dist\/index\.html/);
  assert.ok(firstRun.stdout.includes(pathToFileURL(join(projectDir, "dist", "index.html")).href));

  const distDir = join(projectDir, "dist");
  const episodeFiles = async () => (await readdir(distDir)).filter((name) => name.endsWith(".html") && name !== "index.html" && !name.startsWith("page-")).sort();
  const episodes = await episodeFiles();
  assert.deepEqual((await readdir(distDir)).sort(), [".rssspool", ...episodes, "index.html", "style.css"]);
  assert.equal(episodes.length, 2);
  assert.match(await readFile(join(distDir, "style.css"), "utf8"), /box-sizing/);

  const customConfig = JSON.stringify({
    title: "Custom Show Title",
    accentColor: "#245abc",
    podcastLabel: "RADIO",
    episodesPerPage: 1,
    siteUrl: "https://podcast.example.com",
  }, null, 2);
  const customCss = "body { letter-spacing: 0.01em; }\n";
  await writeFile(join(projectDir, "rssspool.json"), customConfig);
  await writeFile(join(projectDir, "custom.css"), customCss);

  const customRun = await runSubprocess(["preview"], projectDir);
  assert.equal(customRun.code, 0, customRun.stderr);
  assert.deepEqual((await readdir(distDir)).filter((name) => !name.endsWith(".html") || name === "index.html" || name.startsWith("page-")).sort(), [".rssspool", "index.html", "page-2.html", "style.css"]);

  const snapshot = async () => ({
    index: await readFile(join(distDir, "index.html"), "utf8"),
    page2: await readFile(join(distDir, "page-2.html"), "utf8"),
    css: await readFile(join(distDir, "style.css"), "utf8"),
    ep0: await readFile(join(distDir, episodes[0]), "utf8"),
  });
  const before = await snapshot();
  assert.match(before.index, /<h1>Custom Show Title<\/h1>/);
  assert.match(before.index, /<small>RADIO<\/small>/);
  assert.match(before.index, /https:\/\/podcast\.example\.com\//);
  assert.match(before.css, /#245abc/);
  assert.match(before.css, /letter-spacing: 0\.01em;/);

  await writeFile(join(projectDir, "rssspool.json"), '{"accentColor":"not-a-color"}');
  const badAppearance = await runSubprocess(["preview"], projectDir);
  assert.notEqual(badAppearance.code, 0);
  assert.match(badAppearance.stderr, /accentColor/);
  assert.deepEqual(await snapshot(), before);
  assert.equal(await readFile(join(projectDir, "rssspool.json"), "utf8"), '{"accentColor":"not-a-color"}');
  assert.equal(await readFile(join(projectDir, "custom.css"), "utf8"), customCss);

  await writeFile(join(projectDir, "rssspool.json"), customConfig);
  await writeFile(join(projectDir, "rssspool.feed.json"), JSON.stringify({
    rssUrl: "https://user:leakedpass@example.com/feed.xml",
  }));
  const credFeed = await runSubprocess(["preview"], projectDir);
  assert.notEqual(credFeed.code, 0);
  assert.match(credFeed.stderr, /credentials/i);
  assert.ok(!credFeed.stderr.includes("leakedpass"));
  assert.deepEqual(await snapshot(), before);

  await writeFile(join(projectDir, "rssspool.feed.json"), JSON.stringify({ rssUrl: feedUrl }));
  status = 500;
  body = "";
  const fetchFail = await runSubprocess(["preview"], projectDir);
  assert.notEqual(fetchFail.code, 0);
  assert.match(fetchFail.stderr, /HTTP 500/);
  assert.deepEqual(await snapshot(), before);

  status = 200;
  body = "<rss><broken>";
  const parseFail = await runSubprocess(["preview"], projectDir);
  assert.notEqual(parseFail.code, 0);
  assert.match(parseFail.stderr, /XML/);
  assert.deepEqual(await snapshot(), before);

  status = 200;
  body = sampleFeed;
  await rm(join(distDir, ".rssspool"));
  const unmanaged = await runSubprocess(["preview"], projectDir);
  assert.notEqual(unmanaged.code, 0);
  assert.match(unmanaged.stderr, /unmanaged/i);
  assert.deepEqual(await snapshot(), before);

  const fileDistProject = join(cwd, "file-dist");
  const initFileDist = await runSubprocess(["init", "file-dist", "--rss", feedUrl], cwd);
  assert.equal(initFileDist.code, 0, initFileDist.stderr);
  await writeFile(join(fileDistProject, "dist"), "manual file");
  const fileDistFail = await runSubprocess(["preview"], fileDistProject);
  assert.notEqual(fileDistFail.code, 0);
  assert.equal(await readFile(join(fileDistProject, "dist"), "utf8"), "manual file");

  const projectEntries = await readdir(projectDir);
  assert.ok(!projectEntries.some((entry) => entry.startsWith(".rssspool-")));
});

test("preview はネストした命名規則と相対リンク、CSV 対応表をローカルに出力する", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "rssspool-cli-nested-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  function parseCsvRecords(text) {
    const rows = [];
    let row = [];
    let field = "";
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') {
          field += '"';
          i++;
        } else if (ch === '"') {
          quoted = false;
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === ",") {
        row.push(field);
        field = "";
      } else if (ch === "\n") {
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
      } else {
        field += ch;
      }
    }
    return rows;
  }
  const body = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"><channel>
  <title>Nested Show</title>
  <item><guid>n-1</guid><title>2024-11 &amp; 特別回</title><pubDate>Tue, 05 Nov 2024 10:00:00 GMT</pubDate><itunes:episode>8</itunes:episode><enclosure url="https://example.org/8.mp3"/></item>
  <item><guid>n-2</guid><title>=Oops 顶部</title><enclosure url="https://example.org/9.mp3"/></item>
  <item><guid>n-3</guid><title>Quotes, "quotes"
and newline</title><enclosure url="https://example.org/10.mp3"/></item>
</channel></rss>`;
  const { origin } = await startTestServer(t, (_, response) => response.end(body));
  const projectDir = join(cwd, "nested");
  await runSubprocess(["init", "nested", "--rss", `${origin}/feed.xml`], cwd);
  await writeFile(join(projectDir, "rssspool.json"), JSON.stringify({ episodeUrlPattern: "/{year}/{month}/ep{episode}.html" }));
  const run = await runSubprocess(["preview"], projectDir);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /Episode list CSV/);
  const distDir = join(projectDir, "dist");
  const nestedHtml = await readFile(join(distDir, "2024", "11", "ep8.html"), "utf8");
  assert.match(nestedHtml, /<link rel="stylesheet" href="\.\.\/\.\.\/style\.css"\/>/);
  assert.match(nestedHtml, /<nav><a href="\.\.\/\.\.\/index\.html">/);
  const csv = await readFile(join(projectDir, ".rssspool", "episodes.csv"), "utf8");
  const records = parseCsvRecords(csv);
  assert.deepEqual(records[0], ["title", "pubDate", "hiddenKey", "path"]);
  assert.equal(records.length, 4);
  assert.equal(records[1][0], "2024-11 & 特別回");
  assert.equal(records[2][0], "'=Oops 顶部");
  assert.equal(records[3][0], "Quotes, \"quotes\"\nand newline");
  for (const record of records.slice(1)) assert.match(record[2], /^id:[0-9a-f]{32}$/);
  const csvPaths = records.slice(1).map((record) => record[3]);
  const listed = listedPaths(await readFile(join(distDir, "index.html"), "utf8"));
  assert.deepEqual(listed, csvPaths);
  assert.ok(csvPaths.includes("2024/11/ep8.html"));
  assert.equal(csvPaths.filter((path) => /^[0-9a-f]{12}\.html$/.test(path)).length, 2);
  for (const [from] of [["index.html"], ["2024/11/ep8.html"]]) {
    const html = await readFile(join(distDir, ...from.split("/")), "utf8");
    for (const [, href] of html.matchAll(/href="([^"]+)"/g)) {
      if (/^https?:/.test(href)) continue;
      const target = decodeURIComponent(new URL(href, `file://${join(distDir, from)}`).pathname);
      await readFile(target, "utf8");
    }
  }
  const distEntries = await readdir(distDir);
  assert.ok(!distEntries.includes("episodes.csv"));
  assert.deepEqual((await readdir(join(projectDir, ".rssspool"))).sort(), [".generated", "episodes.csv"]);
});

test("preview は管理外の .rssspool を上書きせず、不正な命名規則と転送を出力前に拒否する", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "rssspool-cli-guard-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const { origin } = await startTestServer(t, (_, response) => response.end(sampleFeed));
  const projectDir = join(cwd, "guarded");
  await runSubprocess(["init", "guarded", "--rss", `${origin}/feed.xml`], cwd);

  for (const [label, file, content, pattern] of [
    ["episodeUrlPattern", "rssspool.json", JSON.stringify({ episodeUrlPattern: "/../{id}.html" }), /episodeUrlPattern/],
    ["redirects", "redirects.txt", "/a -> /b\n/b -> /c", /redirects\.txt/],
    ["redirects-external", "redirects.txt", "/a -> https://evil.example/", /redirects\.txt/],
  ]) {
    await writeFile(join(projectDir, "rssspool.json"), "{}");
    await writeFile(join(projectDir, file), content);
    const bad = await runSubprocess(["preview"], projectDir);
    assert.notEqual(bad.code, 0, label);
    assert.match(bad.stderr, pattern, label);
  }
  const csvGuard = join(projectDir, ".rssspool");
  await writeFile(join(projectDir, "redirects.txt"), "");
  await mkdir(csvGuard);
  await writeFile(join(csvGuard, "user-notes.txt"), "keep me");
  const unmanaged = await runSubprocess(["preview"], projectDir);
  assert.notEqual(unmanaged.code, 0);
  assert.match(unmanaged.stderr, /\.rssspool/);
  assert.equal(await readFile(join(csvGuard, "user-notes.txt"), "utf8"), "keep me");
  const csv = join(csvGuard, "episodes.csv");
  await rm(join(csvGuard, "user-notes.txt"));
  await writeFile(csv, "keep me");
  assert.notEqual((await runSubprocess(["preview"], projectDir)).code, 0);
  assert.equal(await readFile(csv, "utf8"), "keep me");
  await rm(csv);
  assert.equal((await runSubprocess(["preview"], projectDir)).code, 0);
  const index = join(projectDir, "dist", "index.html");
  const before = await readFile(index, "utf8");
  await writeFile(join(projectDir, "rssspool.json"), '{"title":"New"}');
  await writeFile(csv, "edited");
  assert.notEqual((await runSubprocess(["preview"], projectDir)).code, 0);
  assert.equal(await readFile(csv, "utf8"), "edited");
  assert.equal(await readFile(index, "utf8"), before);
  await rm(csv);
  await symlink(index, csv);
  assert.notEqual((await runSubprocess(["preview"], projectDir)).code, 0);
  assert.equal(await readFile(index, "utf8"), before);
});

test("npm pack の配布ファイルは必要最小限に限定され、ライセンスと第三者通知を含む", async () => {
  const { stdout } = await execFileAsync("npm", ["pack", "--dry-run", "--json"], { cwd: repoRoot });
  const [packInfo] = JSON.parse(stdout);
  const paths = packInfo.files.map(({ path }) => path).sort();

  assert.deepEqual(paths, [
    "LICENSE",
    "README.md",
    "THIRD_PARTY_NOTICES.md",
    "package.json",
    "src/ci.js",
    "src/cli.js",
    "src/cloudflare.js",
    "src/commands.js",
    "src/deploy.js",
    "src/description.js",
    "src/feed.js",
    "src/generate.js",
    "src/i18n.js",
    "src/naming.js",
    "src/publication.js",
    "src/site.js",
    "src/style.css",
    "src/worker-build.js",
    "src/worker-core.js",
  ]);
  for (const forbidden of [
    /^test\//,
    /^workers\//,
    /^docs\//,
    /^openspec\//,
    /^benchmark\//,
    /^\.github\//,
    /^\.agents\//,
    /^\.claude\//,
    /^dist\//,
    /wrangler/,
    /\.dev\.vars/,
    /\.env/,
    /^rssspool\.json$/,
    /^custom\.css$/,
    /^src\/worker\.js$/,
  ]) {
    assert.ok(!paths.some((entry) => forbidden.test(entry)), `unexpected packed file matching ${forbidden}`);
  }
});

test("CLI の操作言語はサイトから独立し、優先順位・前後指定・全案内・エラー翻訳・秘密保護を満たす", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "rssspool-cli-i18n-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));

  const { origin } = await startTestServer(t, (_, response) => {
    response.statusCode = 200;
    response.end(sampleFeed);
  });
  const feedUrl = `${origin}/feed.xml`;

  const jaHelpBefore = await runSubprocess(["--lang", "ja", "--help"], cwd, { LANG: "en_US.UTF-8" });
  assert.equal(jaHelpBefore.code, 0);
  assert.match(jaHelpBefore.stdout, /使い方: rssspool/);

  const jaHelpAfter = await runSubprocess(["preview", "--lang=ja", "--help"], cwd, { LANG: "en_US.UTF-8" });
  assert.equal(jaHelpAfter.code, 0);
  assert.match(jaHelpAfter.stdout, /静的サイトを生成/);

  const priorityJa = await runSubprocess(["--lang", "ja", "help"], cwd, { RSSSPOOL_LANG: "en", LANG: "ja_JP.UTF-8" });
  assert.match(priorityJa.stdout, /使い方:/);
  const priorityEn = await runSubprocess(["help"], cwd, { RSSSPOOL_LANG: "en", LANG: "ja_JP.UTF-8" });
  assert.match(priorityEn.stdout, /Usage:/);
  const priorityOs = await runSubprocess(["help"], cwd, { LANG: "ja_JP.UTF-8" });
  assert.match(priorityOs.stdout, /使い方:/);
  const unsupportedEnv = await runSubprocess(["help"], cwd, { RSSSPOOL_LANG: "fr", LANG: "ja_JP.UTF-8" });
  assert.match(unsupportedEnv.stdout, /使い方:/);
  const unsupportedBoth = await runSubprocess(["help"], cwd, { RSSSPOOL_LANG: "fr", LANG: "de_DE.UTF-8" });
  assert.match(unsupportedBoth.stdout, /Usage:/);

  for (const [cmd, jaPattern, enPattern] of [
    ["init", /独立した番組サイト/, /standalone podcast/],
    ["preview", /静的サイトを生成/, /local static site/],
    ["doctor", /読み取り専用で診断/, /read-only diagnostics/],
    ["deploy", /公開計画を承認/, /Confirm deployment plan/],
    ["sync", /手動更新を要求/, /manual publication/],
    ["upgrade", /非破壊同期/, /non-destructively sync/],
    ["ci", /GitHub Actions ワークフロー/, /GitHub Actions workflow/],
  ]) {
    const jaRes = await runSubprocess([cmd, "--help", "--lang", "ja"], cwd);
    const enRes = await runSubprocess([cmd, "--help", "--lang", "en"], cwd);
    assert.equal(jaRes.code, 0);
    assert.equal(enRes.code, 0);
    assert.match(jaRes.stdout, jaPattern);
    assert.match(enRes.stdout, enPattern);
  }

  const doctorHelpJa = await runSubprocess(["doctor", "--help", "--lang", "ja"], cwd);
  const doctorHelpEn = await runSubprocess(["doctor", "--help", "--lang", "en"], cwd);
  assert.equal(doctorHelpJa.code, 0);
  assert.equal(doctorHelpEn.code, 0);
  for (const res of [doctorHelpJa, doctorHelpEn]) {
    assert.match(res.stdout, /--no-update-check/);
    assert.match(res.stdout, /RSSSPOOL_NO_UPDATE_CHECK=1/);
    assert.match(res.stdout, /NO_UPDATE_NOTIFIER=1/);
    assert.match(res.stdout, /\bCI\b/);
  }

  for (const args of [
    ["help", "ci"],
    ["help", "ci", "init"],
    ["ci", "init", "--help"],
  ]) {
    const jaRes = await runSubprocess([...args, "--lang", "ja"], cwd);
    const enRes = await runSubprocess([...args, "--lang", "en"], cwd);
    assert.equal(jaRes.code, 0);
    assert.equal(enRes.code, 0);
    assert.match(jaRes.stdout, /--force/);
    assert.match(enRes.stdout, /--dry-run/);
  }
  const ciMissingSub = await runSubprocess(["ci", "--lang", "en"], cwd);
  assert.equal(ciMissingSub.code, 1);
  assert.match(ciMissingSub.stderr, /rssspool ci <subcommand>/);
  const ciUnknownSub = await runSubprocess(["ci", "unknown", "--lang", "ja"], cwd);
  assert.equal(ciUnknownSub.code, 1);
  assert.match(ciUnknownSub.stderr, /不明なコマンド/);

  const invalidCi = await runSubprocess(["init", "bad-ci", "--rss", feedUrl, "--ci", "gitlab", "--lang", "ja"], cwd);
  assert.notEqual(invalidCi.code, 0);
  assert.match(invalidCi.stderr, /github/);
  assert.ok(!(await readdir(cwd)).includes("bad-ci"));

  const initWithCi = await runSubprocess(["init", "ci-show", "--rss", feedUrl, "--ci", "github", "--lang", "ja"], cwd);
  assert.equal(initWithCi.code, 0, initWithCi.stderr);
  assert.match(initWithCi.stdout, /空のプレースホルダー/);
  assert.match(initWithCi.stdout, /CLOUDFLARE_API_TOKEN/);
  assert.match(initWithCi.stdout, /RSSSPOOL_PUBLISH_TOKEN/);
  const ciShowDir = join(cwd, "ci-show");
  const ciShowWorkflow = await readFile(join(ciShowDir, ".github", "workflows", "rssspool.yml"), "utf8");
  assert.match(ciShowWorkflow, /RSSSPOOL_DOMAIN: ""/);
  assert.match(ciShowWorkflow, /CLOUDFLARE_ACCOUNT_ID: ""/);
  assert.match(await readFile(join(ciShowDir, ".github", "dependabot.yml"), "utf8"), /rssspool-runtime/);
  assert.match(await readFile(join(ciShowDir, ".gitignore"), "utf8"), /!\/\.rssspool-state\/deploy\.json/);

  const ciConflict = await runSubprocess(["ci", "init", "--lang", "en"], ciShowDir);
  assert.equal(ciConflict.code, 1);
  assert.match(ciConflict.stderr, /--force/);
  const ciForce = await runSubprocess(["ci", "init", "--force", "--lang", "en"], ciShowDir);
  assert.equal(ciForce.code, 0, ciForce.stderr);
  assert.match(ciForce.stdout, /Generated GitHub Actions configuration/);
  const ciDry = await runSubprocess(["ci", "init", "--dry-run", "--lang", "ja"], ciShowDir);
  assert.equal(ciDry.code, 0, ciDry.stderr);
  assert.match(ciDry.stdout, /ファイルは作成・変更されていません/);

  for (const args of [
    ["--lang", "fr", "init", "should-not-exist", "--rss", feedUrl],
    ["--lang=ja-JP", "init", "should-not-exist", "--rss", feedUrl],
    ["--lang"],
    ["--lang=https://alice:langsecret@example.com/feed.xml", "help"],
  ]) {
    const res = await runSubprocess(args, cwd, { LANG: "ja_JP.UTF-8" });
    assert.notEqual(res.code, 0);
    assert.match(res.stderr, /en.*ja/);
    assert.ok(!res.stderr.includes("langsecret"));
    assert.ok(!res.stdout.includes("langsecret"));
  }
  assert.ok(!(await readdir(cwd)).includes("should-not-exist"));

  const initJa = await runSubprocess(["init", "en-show", "--rss", feedUrl, "--lang", "ja"], cwd, { LANG: "ja_JP.UTF-8" });
  assert.equal(initJa.code, 0, initJa.stderr);
  assert.match(initJa.stdout, /RssSpool プロジェクトを作成しました/);
  const projectDir = join(cwd, "en-show");
  assert.deepEqual(JSON.parse(await readFile(join(projectDir, "rssspool.json"), "utf8")), {});

  const previewJa = await runSubprocess(["preview", "--lang", "ja"], projectDir);
  assert.equal(previewJa.code, 0, previewJa.stderr);
  assert.match(previewJa.stdout, /Sample Show（2 件）を生成しました/);
  const snapshot = async () => {
    const distDir = join(projectDir, "dist");
    const epFiles = (await readdir(distDir)).filter((name) => name.endsWith(".html") && name !== "index.html" && !name.startsWith("page-")).sort();
    return {
      index: await readFile(join(distDir, "index.html"), "utf8"),
      css: await readFile(join(distDir, "style.css"), "utf8"),
      episodes: await Promise.all(epFiles.map((file) => readFile(join(distDir, file), "utf8"))),
    };
  };
  const afterJa = await snapshot();
  assert.match(afterJa.index, /^<!doctype html><html lang="en">/);

  const previewEn = await runSubprocess(["preview", "--lang", "en"], projectDir);
  assert.equal(previewEn.code, 0, previewEn.stderr);
  assert.match(previewEn.stdout, /Generated Sample Show \(2 episodes\)/);
  assert.deepEqual(await snapshot(), afterJa);
  assert.deepEqual(JSON.parse(await readFile(join(projectDir, "rssspool.json"), "utf8")), {});

  await writeFile(join(projectDir, "rssspool.json"), '{"language":"ja-JP"}');
  const badConfigJa = await runSubprocess(["preview", "--lang", "ja"], projectDir);
  const badConfigEn = await runSubprocess(["preview", "--lang", "en"], projectDir);
  assert.equal(badConfigJa.code, badConfigEn.code);
  assert.notEqual(badConfigJa.code, 0);
  assert.match(badConfigJa.stderr, /language.*"en".*"ja"/);
  assert.match(badConfigEn.stderr, /language.*"en".*"ja"/);

  const syncJa = await runSubprocess(["sync", "--lang", "ja"], projectDir);
  const syncEn = await runSubprocess(["sync", "--lang", "en"], projectDir);
  assert.equal(syncJa.code, syncEn.code);
  assert.notEqual(syncJa.code, 0);
  assert.match(syncJa.stderr, /公開先は記録されていません/);
  assert.match(syncEn.stderr, /No deployed target/);

  await writeFile(join(projectDir, "rssspool.json"), "{}");
  const netJa = await runSubprocess(["preview", "--lang", "ja", "--rss", "http://127.0.0.1:1/test"], projectDir);
  const netEn = await runSubprocess(["preview", "--lang", "en", "--rss", "http://127.0.0.1:1/test"], projectDir);
  assert.equal(netJa.code, 1);
  assert.equal(netEn.code, 1);
  assert.match(netJa.stderr, /RSS フィードへの接続に失敗しました/);
  assert.match(netJa.stderr, /URL/);
  assert.ok(!netJa.stderr.includes("fetch failed"));
  assert.match(netEn.stderr, /Failed to connect to the RSS feed URL/);
  assert.match(netEn.stderr, /URL/);
  assert.ok(!netEn.stderr.includes("fetch failed"));
});
