import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { runCli } from "../src/commands.js";
import { validateRssUrl } from "../src/generate.js";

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

function createCapture() {
  let text = "";
  const stream = new Writable({
    write(chunk, _, callback) {
      text += chunk.toString();
      callback();
    },
  });
  return { stream, text: () => text };
}

function createTtyInput(lines) {
  return Object.assign(Readable.from(lines), { isTTY: true });
}

async function runSubprocess(args, cwd) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [cliPath, ...args], { cwd });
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
    assert.equal(result.stderr, "");
  }

  for (const [cmd, pattern] of [
    ["init", /Usage: rssspool init <directory>/],
    ["preview", /Usage: rssspool preview/],
    ["doctor", /Usage: rssspool doctor/],
    ["deploy", /Usage: rssspool deploy/],
    ["sync", /Usage: rssspool sync/],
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
  });
  assert.deepEqual(createdPkg.dependencies, {
    cf: "1.4.0",
    rssspool: packageJson.version,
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
  const server = createServer((_, response) => {
    response.statusCode = status;
    response.end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());

  const feedUrl = `http://127.0.0.1:${server.address().port}/feed.xml`;
  const initResult = await runSubprocess(["init", "my-podcast", "--rss", feedUrl], cwd);
  assert.equal(initResult.code, 0, initResult.stderr);

  const projectDir = join(cwd, "my-podcast");
  const firstRun = await runSubprocess(["preview"], projectDir);
  assert.equal(firstRun.code, 0, firstRun.stderr);
  assert.match(firstRun.stdout, /Generated Sample Show \(2 episodes\)/);
  assert.match(firstRun.stdout, /Output: dist\/index\.html/);
  assert.ok(firstRun.stdout.includes(pathToFileURL(join(projectDir, "dist", "index.html")).href));

  const distDir = join(projectDir, "dist");
  assert.deepEqual((await readdir(distDir)).sort(), [".rssspool", "episodes", "index.html", "style.css"]);
  const episodes = (await readdir(join(distDir, "episodes"))).sort();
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
  assert.deepEqual((await readdir(distDir)).sort(), [".rssspool", "episodes", "index.html", "page-2.html", "style.css"]);

  const snapshot = async () => ({
    index: await readFile(join(distDir, "index.html"), "utf8"),
    page2: await readFile(join(distDir, "page-2.html"), "utf8"),
    css: await readFile(join(distDir, "style.css"), "utf8"),
    ep0: await readFile(join(distDir, "episodes", episodes[0]), "utf8"),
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

test("npm pack の配布ファイルは必要最小限に限定され、ライセンスと第三者通知を含む", async () => {
  const { stdout } = await execFileAsync("npm", ["pack", "--dry-run", "--json"], { cwd: repoRoot });
  const [packInfo] = JSON.parse(stdout);
  const paths = packInfo.files.map(({ path }) => path).sort();

  assert.deepEqual(paths, [
    "LICENSE",
    "README.md",
    "THIRD_PARTY_NOTICES.md",
    "package.json",
    "src/cli.js",
    "src/cloudflare.js",
    "src/commands.js",
    "src/deploy.js",
    "src/description.js",
    "src/feed.js",
    "src/generate.js",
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
