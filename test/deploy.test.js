import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare } from "miniflare";
import {
  checkCfVersionCompatibility,
  checkNodeVersionCompatibility,
  compareSemver,
  getSemverUpdateType,
  parseSemver,
  recommendedCfRange,
  recommendedNodeRange,
  redactText,
  resolveLocalCf,
} from "../src/cloudflare.js";
import { runCli } from "../src/commands.js";
import {
  checkLatestRssSpoolVersion,
  deriveResourceNames,
  executePublishRequest,
  readDeployState,
  readLocalPublishSecret,
  readTrustedTarget,
  validateHostname,
  waitForBuildPropagation,
} from "../src/deploy.js";
import { buildWorkerBundle, loadValidatedProjectInputs, workerCompatibilityDate } from "../src/worker-build.js";
import { createCapture, createTtyPair, startTestServer } from "./helpers.js";

async function setupProject(t, { rss = "https://example.com/feed.xml", config = {}, css = "" } = {}) {
  const root = await mkdtemp(join(tmpdir(), "rssspool-deploy-test-"));
  const secretDir = join(root, "user-secrets");
  const projectDir = join(root, "show");
  t.after(() => rm(root, { recursive: true, force: true }));

  const out = createCapture();
  const err = createCapture();
  const code = await runCli(["init", "show", "--rss", rss], {
    cwd: root,
    stdout: out.stream,
    stderr: err.stream,
  });
  assert.equal(code, 0, err.text());
  await writeFile(join(projectDir, "rssspool.json"), `${JSON.stringify(config, null, 2)}\n`, "utf8");
  await writeFile(join(projectDir, "custom.css"), css, "utf8");
  return { root, projectDir, secretDir };
}

function createReadyPublishFetch(mock, onPost) {
  return async (url, init = {}) => {
    const buildId = mock.state.lastBuildId;
    if (init.method === "GET") {
      return new Response(
        JSON.stringify({ workerBuildId: buildId, publisherBuildId: buildId }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }
    if (onPost) {
      return onPost(url, init, buildId);
    }
    return new Response("公開しました。", {
      status: 200,
      headers: buildId ? { "x-rssspool-build-id": buildId } : {},
    });
  };
}

function createMockCloudflare(initial = {}) {
  const state = {
    authenticated: initial.authenticated ?? true,
    tokenValid: initial.tokenValid ?? true,
    accounts: initial.accounts ?? [{ id: "acc-1", name: "Main Account" }],
    zones: initial.zones ?? [{ id: "zone-1", name: "example.com", status: "active" }],
    dnsRecords: initial.dnsRecords ?? [],
    workers: new Map((initial.workers ?? []).map((w) => [w.name, w])),
    buckets: new Map((initial.buckets ?? []).map((b) => [b.name, b])),
    r2ManagedDomains: new Map(Object.entries(initial.r2ManagedDomains ?? {})),
    r2CustomDomains: new Map(Object.entries(initial.r2CustomDomains ?? {})),
    doNamespaces: initial.doNamespaces ?? [],
    secrets: new Map(),
    errors: { ...(initial.errors ?? {}) },
    rawOverrides: { ...(initial.rawOverrides ?? {}) },
    onCall: initial.onCall ?? null,
    calls: [],
    lastBuildConfig: null,
    lastBuildFiles: null,
    lastBuildId: null,
    lastSecretsPayload: null,
  };

  async function runner(args, options = {}) {
    state.calls.push({ args: [...args], cwd: options.cwd, env: options.env });
    if (state.onCall) {
      await state.onCall(args, options, state);
    }
    const joined = args.join(" ");

    for (const [pattern, errSpec] of Object.entries(state.errors)) {
      if (joined.startsWith(pattern)) {
        if (typeof errSpec === "function") {
          const result = await errSpec(args, options, state);
          if (result) return result;
        } else {
          return {
            code: 1,
            stdout: "",
            stderr: JSON.stringify({ error: errSpec }),
            statusCode: errSpec.statusCode,
            apiCode: errSpec.code,
          };
        }
      }
    }

    for (const [pattern, override] of Object.entries(state.rawOverrides)) {
      if (joined.startsWith(pattern)) {
        const result = typeof override === "function" ? await override(args, options, state) : override;
        if (result) return result;
      }
    }

    if (args[0] === "--version") {
      return { code: 0, stdout: "1.4.0\n", stderr: "" };
    }
    if (args[0] === "auth" && args[1] === "whoami") {
      if (!state.authenticated) {
        return { code: 0, stdout: JSON.stringify({ authenticated: false, error: "Not logged in" }), stderr: "" };
      }
      return {
        code: 0,
        stdout: JSON.stringify({
          authenticated: true,
          tokenValid: state.tokenValid,
          accounts: state.accounts,
        }),
        stderr: "",
      };
    }
    if (args[0] === "auth" && args[1] === "login") {
      state.authenticated = true;
      state.tokenValid = true;
      return { code: 0, stdout: "", stderr: "Logged in via OAuth\n" };
    }
    if (args[0] === "accounts" && args[1] === "list") {
      return { code: 0, stdout: JSON.stringify(state.accounts), stderr: "" };
    }
    if (args[0] === "zones" && args[1] === "list") {
      return { code: 0, stdout: JSON.stringify(state.zones), stderr: "" };
    }
    if (args[0] === "dns" && args[1] === "records" && args[2] === "list") {
      const nameIdx = args.indexOf("--name-exact");
      const targetName = nameIdx !== -1 ? args[nameIdx + 1] : null;
      const matches = targetName
        ? state.dnsRecords.filter((r) => r.name === targetName)
        : state.dnsRecords;
      return { code: 0, stdout: JSON.stringify(matches), stderr: "" };
    }
    if (args[0] === "r2" && args[1] === "buckets" && args[2] === "list") {
      return { code: 0, stdout: JSON.stringify({ buckets: [...state.buckets.values()] }), stderr: "" };
    }
    if (args[0] === "r2" && args[1] === "buckets" && args[2] === "get") {
      const bucket = state.buckets.get(args[3]);
      if (!bucket) {
        return { code: 1, stdout: "", stderr: JSON.stringify({ error: { statusCode: 404, code: 10006, message: "Bucket not found" } }) };
      }
      return { code: 0, stdout: JSON.stringify(bucket), stderr: "" };
    }
    if (args[0] === "r2" && args[1] === "buckets" && args[2] === "create") {
      const nameIdx = args.indexOf("--name");
      const name = args[nameIdx + 1];
      const bucket = { name, creation_date: "2027-01-01T00:00:00.000Z" };
      state.buckets.set(name, bucket);
      return { code: 0, stdout: JSON.stringify(bucket), stderr: "" };
    }
    if (args[0] === "r2" && args[1] === "buckets" && args[2] === "domains" && args[3] === "managed") {
      const name = args[5];
      const managed = state.r2ManagedDomains.get(name) ?? { enabled: false };
      return { code: 0, stdout: JSON.stringify(managed), stderr: "" };
    }
    if (args[0] === "r2" && args[1] === "buckets" && args[2] === "domains" && args[3] === "custom") {
      const idx = args.indexOf("--bucket-name");
      const name = args[idx + 1];
      const domains = state.r2CustomDomains.get(name) ?? [];
      return { code: 0, stdout: JSON.stringify({ domains }), stderr: "" };
    }
    if (args[0] === "workers" && args[1] === "list") {
      return { code: 0, stdout: JSON.stringify([...state.workers.values()]), stderr: "" };
    }
    if (args[0] === "workers" && args[1] === "get") {
      const worker = state.workers.get(args[2]);
      if (!worker) {
        return { code: 1, stdout: "", stderr: JSON.stringify({ error: { statusCode: 404, code: 10007, message: "Worker not found" } }) };
      }
      return { code: 0, stdout: JSON.stringify(worker), stderr: "" };
    }
    if (args[0] === "durable-objects" && args[1] === "namespaces" && args[2] === "list") {
      return { code: 0, stdout: JSON.stringify(state.doNamespaces), stderr: "" };
    }
    if (args[0] === "deploy") {
      const workerConfigPath = join(options.cwd, ".cloudflare", "output", "v1", "workers", "default", "worker.config.json");
      const bundleDir = join(options.cwd, ".cloudflare", "output", "v1", "workers", "default", "bundle");
      const workerConfig = JSON.parse(await readFile(workerConfigPath, "utf8"));
      const indexJs = await readFile(join(bundleDir, "index.js"), "utf8");
      const buildIdMatch = indexJs.match(/buildId\s*=\s*"([0-9a-f-]{36})"/i);
      state.lastBuildId = buildIdMatch ? buildIdMatch[1] : null;
      state.lastBuildConfig = workerConfig;
      state.lastBuildFiles = {
        indexJs,
        indexJsSize: (await stat(join(bundleDir, "index.js"))).size,
        bundleEntries: (await readdir(bundleDir)).sort(),
      };
      const secretsIdx = args.indexOf("--secrets-file");
      if (secretsIdx !== -1) {
        const secretsFile = args[secretsIdx + 1];
        const fileStat = await stat(secretsFile);
        assert.equal(fileStat.mode & 0o077, 0);
        const secretJson = JSON.parse(await readFile(secretsFile, "utf8"));
        state.lastSecretsPayload = secretJson;
        state.secrets.set(workerConfig.name, secretJson.PUBLISH_TOKEN);
      }
      if (!args.includes("--dry-run")) {
        const existing = state.workers.get(workerConfig.name);
        const workerId = existing?.id ?? `worker-id-${workerConfig.name}`;
        const createdOn = existing?.created_on ?? "2027-01-01T00:00:00.000Z";
        const domain = workerConfig.domains[0];
        const matchedZone = state.zones.find((z) => domain === z.name || domain.endsWith(`.${z.name}`));
        const domainId = existing?.references?.domains?.[0]?.id ?? `cd-${domain}`;
        state.workers.set(workerConfig.name, {
          id: workerId,
          name: workerConfig.name,
          created_on: createdOn,
          references: {
            domains: [
              {
                id: domainId,
                hostname: domain,
                zone_id: matchedZone?.id ?? "zone-1",
                zone_name: matchedZone?.name ?? "example.com",
              },
            ],
          },
        });
        if (!state.dnsRecords.some((r) => r.name === domain)) {
          state.dnsRecords.push({
            id: `dns-${domain}`,
            type: "AAAA",
            name: domain,
            content: "100::",
            proxied: true,
            meta: { read_only: true, origin_worker_id: domainId },
          });
        }
        if (!state.doNamespaces.some((ns) => ns.script === workerConfig.name)) {
          state.doNamespaces.push({
            id: `do-${workerConfig.name}`,
            script: workerConfig.name,
            class: "Publisher",
            use_sqlite: true,
          });
        }
      }
      return { code: 0, stdout: "", stderr: "Deploy complete\n" };
    }
    if (args[0] === "workers" && args[1] === "triggers" && args[2] === "deploy") {
      if (!args.includes("--dry-run")) {
        if (state.errors.triggers) return { code: 1, stdout: "", stderr: "trigger deployment failed" };
        state.lastTriggersConfig = state.lastBuildConfig?.triggers ?? null;
      }
      return { code: 0, stdout: "", stderr: "Triggers dry-run ok\n" };
    }
    throw new Error(`Unexpected cf command in mock: ${joined}`);
  }

  return { state, runner };
}

test("validateHostname と deriveResourceNames はホスト名を検証し安全な識別子を生成する", () => {
  assert.equal(validateHostname("Podcast.Example.COM"), "podcast.example.com");
  const names = deriveResourceNames("podcast.example.com");
  assert.match(names.workerName, /^rssspool-[a-z0-9-]+-[0-9a-f]{8}$/);
  assert.ok(names.workerName.length <= 63);
  assert.equal(names.workerName, names.bucketName);

  for (const invalid of [
    "",
    "https://podcast.example.com",
    "podcast.example.com/path",
    "user:pass@podcast.example.com",
    "*.example.com",
    "127.0.0.1",
    "localhost",
    "-bad.example.com",
  ]) {
    assert.throws(() => validateHostname(invalid));
  }
});

test("ローカル cf が欠落している場合は PATH 上の cf を実行せず復旧方法を示して失敗する", async (t) => {
  const { root, projectDir, secretDir } = await setupProject(t);
  const fakeBinDir = join(root, "global-bin");
  const markerFile = join(root, "global-cf-ran");
  await mkdir(fakeBinDir, { recursive: true });
  const fakeGlobalCf = join(fakeBinDir, "cf");
  await writeFile(fakeGlobalCf, `#!/bin/sh\ntouch "${markerFile}"\necho "1.4.0"\n`, { mode: 0o755 });
  await chmod(fakeGlobalCf, 0o755);

  const env = {
    PATH: `${fakeBinDir}:${process.env.PATH ?? ""}`,
    CLOUDFLARE_API_TOKEN: "cf-api-secret-token-value",
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
  };

  for (const argv of [
    ["doctor", "--domain", "podcast.example.com"],
    ["deploy", "--domain", "podcast.example.com", "--yes"],
  ]) {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(argv, { cwd: projectDir, env, stdout: out.stream, stderr: err.stream });
    assert.notEqual(code, 0);
    assert.match(out.text() + err.text(), /npm install/);
    assert.ok(!(await readdir(root)).includes("global-cf-ran"));
    assert.ok(!(out.text() + err.text()).includes("cf-api-secret-token-value"));
  }
});

async function createMiniflareFromPrebuilt(bundle, publishToken) {
  const workerConfig = JSON.parse(
    await readFile(join(bundle.outputRoot, "workers", "default", "worker.config.json"), "utf8")
  );
  const modules = {};
  for (const [name, mod] of Object.entries(workerConfig.manifest.modules)) {
    modules[name] = {
      type: mod.type,
      contents: await readFile(join(bundle.bundleDir, name), "utf8"),
    };
  }
  return new Miniflare({
    workers: [
      {
        config: {
          ...workerConfig,
          env: {
            ...workerConfig.env,
            PUBLISH_TOKEN: { type: "text", value: publishToken },
          },
          manifest: {
            mainModule: workerConfig.manifest.mainModule,
            modules,
          },
        },
        dev: { rootPath: bundle.bundleDir },
      },
    ],
  });
}

test("buildWorkerBundle は node_modules を書き換えずに設定と CSS を単一 ESM へインライン化し、実 workerd で /publish が成功する", async (t) => {
  const sampleXml = `<rss version="2.0"><channel>
    <title>Feed Title</title>
    <description>Synthetic show notes.</description>
    <item>
      <guid isPermaLink="false">ep-1</guid>
      <title>Episode 1</title>
      <description>First episode body.</description>
      <pubDate>Thu, 01 Jan 2026 00:00:00 GMT</pubDate>
      <enclosure url="https://audio.example.com/1.mp3"/>
    </item>
    <item>
      <guid isPermaLink="false">ep-2</guid>
      <title>Episode 2</title>
      <description>Second episode body.</description>
      <pubDate>Fri, 02 Jan 2026 00:00:00 GMT</pubDate>
      <enclosure url="https://audio.example.com/2.mp3"/>
    </item>
  </channel></rss>`;

  const { origin } = await startTestServer(t, (_, res) => {
    res.statusCode = 200;
    res.setHeader("content-type", "application/rss+xml; charset=utf-8");
    res.end(sampleXml);
  });
  const feedUrl = `${origin}/feed.xml`;

  const { projectDir } = await setupProject(t, {
    rss: feedUrl,
    config: {
      title: "Step 16 Sample",
      accentColor: "#245abc",
      siteUrl: "https://podcast.example.com",
    },
    css: "\n",
  });
  const inputs = await loadValidatedProjectInputs(projectDir);
  const bundle = await buildWorkerBundle({
    cwd: projectDir,
    workerName: "rssspool-test-worker",
    bucketName: "rssspool-test-bucket",
    hostname: "podcast.example.com",
    accountId: "acc-1",
    feedUrl: inputs.feedUrl,
    rawConfig: inputs.rawConfig,
    customCss: inputs.customCss,
    baseCss: inputs.baseCss,
    version: "1.0.0",
  });
  try {
    const rootConfig = JSON.parse(await readFile(join(bundle.outputRoot, "config.json"), "utf8"));
    const workerConfig = JSON.parse(await readFile(join(bundle.outputRoot, "workers", "default", "worker.config.json"), "utf8"));
    assert.equal(rootConfig.settings.accountId, "acc-1");
    assert.equal(workerConfig.workersDev, false);
    assert.equal(workerConfig.previewUrls, false);
    assert.deepEqual(workerConfig.domains, ["podcast.example.com"]);
    assert.deepEqual(workerConfig.triggers, [{ type: "scheduled", schedule: "*/15 * * * *" }]);
    assert.deepEqual(workerConfig.exports.Publisher, { type: "durable-object", state: "created", storage: "sqlite" });
    assert.deepEqual(workerConfig.env.SITE, { type: "r2", name: "rssspool-test-bucket" });
    assert.deepEqual(workerConfig.env.RSS_URL, { type: "text", value: feedUrl });
    assert.deepEqual(workerConfig.manifest, {
      type: "complete",
      mainModule: "index.js",
      modules: { "index.js": { type: "esm" } },
    });
    assert.deepEqual(await readdir(bundle.bundleDir), ["index.js"]);

    const mf = await createMiniflareFromPrebuilt(bundle, "prebuilt-verify-secret-token");
    try {
      const unauthStatus = await mf.dispatchFetch("https://podcast.example.com/publish", { method: "GET" });
      assert.equal(unauthStatus.status, 404);
      const unauthBody = await unauthStatus.text();
      assert.ok(!unauthBody.includes(bundle.buildId));
      assert.ok(!unauthBody.includes("doSchemaVersion"));
      assert.ok(!unauthBody.includes(workerCompatibilityDate));

      const wrongAuthStatus = await mf.dispatchFetch("https://podcast.example.com/publish", {
        method: "GET",
        headers: { authorization: "Bearer wrong-token" },
      });
      assert.equal(wrongAuthStatus.status, 401);
      const wrongAuthBody = await wrongAuthStatus.text();
      assert.ok(!wrongAuthBody.includes(bundle.buildId));
      assert.ok(!wrongAuthBody.includes("doSchemaVersion"));
      assert.ok(!wrongAuthBody.includes(workerCompatibilityDate));

      const authStatus = await mf.dispatchFetch("https://podcast.example.com/publish", {
        method: "GET",
        headers: { authorization: "Bearer prebuilt-verify-secret-token" },
      });
      assert.equal(authStatus.status, 200);
      assert.deepEqual(await authStatus.json(), {
        workerBuildId: bundle.buildId,
        publisherBuildId: bundle.buildId,
        rssspoolVersion: "1.0.0",
        compatibilityDate: workerCompatibilityDate,
        doSchemaVersion: 1,
        targetSchemaVersion: 1,
        r2Format: 2,
        schemaCompatible: true,
      });

      const homeBeforePublish = await mf.dispatchFetch("https://podcast.example.com/");
      assert.equal(homeBeforePublish.status, 404);

      const mismatchRes = await mf.dispatchFetch("https://podcast.example.com/publish", {
        method: "POST",
        headers: {
          authorization: "Bearer prebuilt-verify-secret-token",
          "x-rssspool-build-id": "00000000-0000-4000-8000-000000000000",
        },
      });
      assert.equal(mismatchRes.status, 412);
      assert.equal((await mf.dispatchFetch("https://podcast.example.com/")).status, 404);

      const pubRes = await mf.dispatchFetch("https://podcast.example.com/publish", {
        method: "POST",
        headers: {
          authorization: "Bearer prebuilt-verify-secret-token",
          "x-rssspool-build-id": bundle.buildId,
        },
      });
      assert.equal(pubRes.status, 200, await pubRes.text());
      assert.equal(pubRes.headers.get("x-rssspool-build-id"), bundle.buildId);

      const syncRes = await mf.dispatchFetch("https://podcast.example.com/publish", {
        method: "POST",
        headers: { authorization: "Bearer prebuilt-verify-secret-token" },
      });
      assert.equal(syncRes.status, 200);

      const homeRes = await mf.dispatchFetch("https://podcast.example.com/");
      assert.equal(homeRes.status, 200);
      const homeHtml = await homeRes.text();
      assert.match(homeHtml, /<h1>Step 16 Sample<\/h1>/);
      assert.match(homeHtml, /https:\/\/podcast\.example\.com\//);
      assert.match(homeHtml, /Episode 1/);
      assert.match(homeHtml, /Episode 2/);

      const cssRes = await mf.dispatchFetch("https://podcast.example.com/style.css");
      assert.equal(cssRes.status, 200);
      const cssBody = await cssRes.text();
      assert.match(cssBody, /#245abc/);
      assert.match(cssBody, /box-sizing/);

      const epMatch = homeHtml.match(/href="([0-9a-f]{12}\.html)"/);
      assert.ok(epMatch);
      const epRes = await mf.dispatchFetch(`https://podcast.example.com/${epMatch[1]}`);
      assert.equal(epRes.status, 200);
      assert.match(await epRes.text(), /Episode 1/);
    } finally {
      await mf.dispose();
    }
  } finally {
    await bundle.cleanup();
  }

  const customCss = 'h1 { letter-spacing: 0.04em; }\n.note::after { content: "quote `tick` ${x}"; }\n';
  await writeFile(join(projectDir, "rssspool.json"), JSON.stringify({
    title: 'Show "Quotes" & <Tags>',
    accentColor: "#117733",
    podcastLabel: "LIVE",
    siteUrl: "https://podcast.example.com",
  }), "utf8");
  await writeFile(join(projectDir, "custom.css"), customCss, "utf8");
  const customInputs = await loadValidatedProjectInputs(projectDir);
  const customBundle = await buildWorkerBundle({
    cwd: projectDir,
    workerName: "rssspool-test-worker",
    bucketName: "rssspool-test-bucket",
    hostname: "podcast.example.com",
    accountId: "acc-1",
    feedUrl: customInputs.feedUrl,
    rawConfig: customInputs.rawConfig,
    customCss: customInputs.customCss,
    baseCss: customInputs.baseCss,
    version: "1.0.0",
  });
  assert.notEqual(customBundle.buildId, bundle.buildId);
  try {
    const mf = await createMiniflareFromPrebuilt(customBundle, "prebuilt-verify-secret-token");
    try {
      const pubRes = await mf.dispatchFetch("https://podcast.example.com/publish", {
        method: "POST",
        headers: {
          authorization: "Bearer prebuilt-verify-secret-token",
          "x-rssspool-build-id": customBundle.buildId,
        },
      });
      assert.equal(pubRes.status, 200, await pubRes.text());

      const homeHtml = await (await mf.dispatchFetch("https://podcast.example.com/")).text();
      assert.match(homeHtml, /Show &quot;Quotes&quot; &amp; &lt;Tags&gt;/);
      assert.match(homeHtml, /<small>LIVE<\/small>/);

      const cssBody = await (await mf.dispatchFetch("https://podcast.example.com/style.css")).text();
      assert.match(cssBody, /#117733/);
      assert.match(cssBody, /letter-spacing: 0\.04em;/);
      assert.ok(cssBody.includes('content: "quote `tick` ${x}";'));
    } finally {
      await mf.dispose();
    }
  } finally {
    await customBundle.cleanup();
  }
  assert.ok(!(await readdir(projectDir)).some((entry) => entry.startsWith(".rssspool-build-")));
});

test("doctor は読み取り専用で設定不正・未認証・権限不足・R2 未有効化・正常状態を診断し未確認事項も示す", async (t) => {
  const { projectDir, secretDir } = await setupProject(t);
  const env = { RSSSPOOL_SECRET_DIR: secretDir };

  {
    const mock = createMockCloudflare({ authenticated: false });
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /Not authenticated/);
    assert.match(out.text(), /Not verified by read-only check:/);
    assert.ok(!mock.state.calls.some((c) => c.args[0] === "auth" && c.args[1] === "login"));
    assert.ok(!mock.state.calls.some((c) => c.args[0] === "deploy"));
    assert.ok(!mock.state.calls.some((c) => c.args.includes("create")));
  }

  {
    const mock = createMockCloudflare({
      errors: {
        "r2 buckets list": { statusCode: 403, code: 10042, message: "Please enable R2 through the Cloudflare Dashboard." },
      },
    });
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /R2 is not enabled/);
    assert.match(err.text(), /Cloudflare Dashboard/);
  }

  {
    const mock = createMockCloudflare({
      errors: {
        "zones list": { statusCode: 403, message: "Forbidden: missing Zone:Read permission" },
      },
    });
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /Zone:Read/);
  }

  {
    await writeFile(join(projectDir, "rssspool.json"), '{"accentColor":"not-a-color"}\n', "utf8");
    const mock = createMockCloudflare();
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /accentColor/);
    await writeFile(join(projectDir, "rssspool.json"), "{}\n", "utf8");
  }

  {
    const mock = createMockCloudflare();
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /\[OK  \] R2 is available/);
    assert.match(out.text(), /Write permissions/);
    assert.match(out.text(), /Free plan quota/);
  }
});

test("対話 deploy は未認証からログイン・アカウント選択・費用案内・中止と承認を正しく扱う", async (t) => {
  const { projectDir, secretDir } = await setupProject(t);
  const env = { RSSSPOOL_SECRET_DIR: secretDir };

  {
    const mock = createMockCloudflare({
      authenticated: false,
      accounts: [
        { id: "acc-1", name: "Personal" },
        { id: "acc-2", name: "Podcast Org" },
      ],
      zones: [{ id: "zone-2", name: "podcast.test", status: "active" }],
    });
    const tty = createTtyPair(["yes", "2", "show", "no"]);
    const err = createCapture();
    const code = await runCli(["deploy"], {
      cwd: projectDir,
      env,
      stdin: tty.stdin,
      stdout: tty.stdout,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(tty.text(), /Cost and billing notice:/);
    assert.match(tty.text(), /developers\.cloudflare\.com\/r2\/pricing/);
    assert.match(tty.text(), /Podcast Org \(acc-2\)/);
    assert.match(tty.text(), /https:\/\/show\.podcast\.test/);
    assert.match(err.text(), /Deployment cancelled/);
    assert.equal(mock.state.buckets.size, 0);
    assert.equal(mock.state.workers.size, 0);
  }

  {
    const mock = createMockCloudflare({
      authenticated: false,
      accounts: [
        { id: "acc-1", name: "Personal" },
        { id: "acc-2", name: "Podcast Org" },
      ],
      zones: [{ id: "zone-2", name: "podcast.test", status: "active" }],
    });
    const tty = createTtyPair(["yes", "2", "show", "yes"]);
    const err = createCapture();
    const requests = [];
    const code = await runCli(["deploy"], {
      cwd: projectDir,
      env,
      stdin: tty.stdin,
      stdout: tty.stdout,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock, (url, init, buildId) => {
        requests.push({ url, init });
        return new Response("公開しました。", {
          status: 200,
          headers: { "x-rssspool-build-id": buildId },
        });
      }),
    });
    assert.equal(code, 0, err.text());
    assert.equal(mock.state.buckets.size, 1);
    assert.equal(mock.state.workers.size, 1);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "https://show.podcast.test/publish");
    assert.equal(requests[0].init.redirect, "manual");
    assert.equal(requests[0].init.headers["x-rssspool-build-id"], mock.state.lastBuildId);
    const deployedState = await readDeployState(projectDir);
    assert.equal(deployedState.status, "valid");
    assert.equal(deployedState.state.hostname, "show.podcast.test");
    assert.equal(deployedState.state.accountId, "acc-2");
    assert.equal(deployedState.state.stage, "complete");
    assert.ok(deployedState.state.workerId);
    assert.ok(deployedState.state.customDomainId);

    const trusted = await readTrustedTarget(deployedState.state.projectId, env);
    assert.equal(trusted.hostname, "show.podcast.test");
    assert.equal(trusted.workerId, deployedState.state.workerId);

    const storedSecret = await readLocalPublishSecret(deployedState.state, env);
    assert.ok(storedSecret && storedSecret.length >= 32);
    assert.equal(requests[0].init.headers.authorization, `Bearer ${storedSecret}`);
    assert.ok(!tty.text().includes(storedSecret));
    assert.ok(!err.text().includes(storedSecret));
    const stateFileText = await readFile(deployedState.path, "utf8");
    assert.ok(!stateFileText.includes(storedSecret));
    for (const call of mock.state.calls) {
      assert.ok(!call.args.join(" ").includes(storedSecret));
    }
  }
});

test("非対話 deploy は環境変数・承認・衝突検査を厳格に行い、--yes でも衝突を上書きしない", async (t) => {
  const { projectDir, secretDir } = await setupProject(t);
  const apiToken = "cf-secret-api-token-123456";
  const baseEnv = {
    CLOUDFLARE_API_TOKEN: apiToken,
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
    CI: "1",
  };

  {
    const mock = createMockCloudflare();
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env: baseEnv,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /--yes/);
    assert.equal(mock.state.buckets.size, 0);
  }

  {
    const mock = createMockCloudflare();
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env: { CLOUDFLARE_API_TOKEN: apiToken, RSSSPOOL_SECRET_DIR: secretDir, CI: "1" },
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /CLOUDFLARE_ACCOUNT_ID/);
  }

  {
    const mock = createMockCloudflare({
      zones: [{ id: "zone-1", name: "other.org", status: "active" }],
    });
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env: baseEnv,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /does not belong to any active Cloudflare zone/);
    assert.equal(mock.state.buckets.size, 0);
  }

  const derived = deriveResourceNames("podcast.example.com");
  const conflictScenarios = [
    {
      label: "DNS conflict",
      setup: { dnsRecords: [{ id: "dns-1", type: "CNAME", name: "podcast.example.com", content: "other.example.net" }] },
      pattern: /DNS conflict/,
    },
    {
      label: "Worker conflict",
      setup: { workers: [{ id: "ext-worker", name: derived.workerName }] },
      pattern: /Worker conflict/,
    },
    {
      label: "Other Worker owns custom domain",
      setup: {
        workers: [{
          id: "other-worker-id",
          name: "other-service",
          references: { domains: [{ id: "cd-1", hostname: "podcast.example.com", zone_id: "zone-1" }] },
        }],
      },
      pattern: /Custom domain conflict/,
    },
    {
      label: "R2 bucket conflict",
      setup: { buckets: [{ name: derived.bucketName, creation_date: "2025-01-01T00:00:00.000Z" }] },
      pattern: /R2 bucket conflict/,
    },
    {
      label: "DO namespace conflict",
      setup: { doNamespaces: [{ id: "ns-1", script: derived.workerName, class: "Publisher", use_sqlite: true }] },
      pattern: /Durable Object namespace conflict/,
    },
  ];

  for (const scenario of conflictScenarios) {
    const mock = createMockCloudflare(scenario.setup);
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env: baseEnv,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0, scenario.label);
    assert.match(err.text(), scenario.pattern, scenario.label);
    assert.ok(!mock.state.calls.some((c) => c.args[0] === "deploy"));
    assert.ok(!mock.state.calls.some((c) => c.args[0] === "r2" && c.args[2] === "create"));
  }
});

test("途中失敗の記録と再開、同一版の再デプロイ、秘密ローテーションと環境入力を正しく扱う", async (t) => {
  const { projectDir, secretDir } = await setupProject(t, {
    config: { title: "Original Title" },
    css: "body { color: #111; }\n",
  });
  const apiToken = "cf-secret-api-token-999999";
  const env = {
    CLOUDFLARE_API_TOKEN: apiToken,
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
    CI: "1",
  };

  let failFirstDeploy = true;
  const mock = createMockCloudflare({
    errors: {
      deploy: () => {
        if (failFirstDeploy) {
          failFirstDeploy = false;
          return { code: 1, stdout: "", stderr: JSON.stringify({ error: { statusCode: 500, message: "Temporary upload error" } }) };
        }
        return null;
      },
    },
  });

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /stage "deploy_worker"/);
    assert.match(err.text(), /R2 bucket:/);
    const partialState = await readDeployState(projectDir);
    assert.equal(partialState.status, "valid");
    assert.equal(partialState.state.r2Created, true);
    assert.ok(partialState.state.r2CreationDate);
    assert.equal(partialState.state.workerDeployed, false);
    assert.equal(partialState.state.secretRegistered, false);
    assert.equal(await readLocalPublishSecret(partialState.state, env), null);
  }

  const r2CreateCountAfterFail = mock.state.calls.filter((c) => c.args[0] === "r2" && c.args[2] === "create").length;
  assert.equal(r2CreateCountAfterFail, 1);

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock),
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /Publication complete: https:\/\/podcast\.example\.com\//);
    assert.deepEqual(mock.state.lastTriggersConfig, [{ type: "scheduled", schedule: "*/15 * * * *" }]);
    assert.ok(mock.state.calls.some((call) => call.args[0] === "workers" && call.args[1] === "triggers" && call.args[2] === "deploy" && !call.args.includes("--dry-run")));
    const r2CreateCountAfterResume = mock.state.calls.filter((c) => c.args[0] === "r2" && c.args[2] === "create").length;
    assert.equal(r2CreateCountAfterResume, 1);
  }

  const stateAfterFirst = await readDeployState(projectDir);
  const firstToken = await readLocalPublishSecret(stateAfterFirst.state, env);
  assert.ok(firstToken);

  await writeFile(join(projectDir, "custom.css"), "body { color: #222; }\n", "utf8");
  {
    const out = createCapture();
    const err = createCapture();
    const deployCallsBefore = mock.state.calls.filter((c) => c.args[0] === "deploy").length;
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock, (_, init, buildId) => {
        assert.equal(init.headers.authorization, `Bearer ${firstToken}`);
        return new Response("公開しました。", { status: 200, headers: { "x-rssspool-build-id": buildId } });
      }),
    });
    assert.equal(code, 0, err.text());
    const deployCall = mock.state.calls.filter((c) => c.args[0] === "deploy")[deployCallsBefore];
    assert.ok(!deployCall.args.includes("--secrets-file"));
    assert.ok(mock.state.lastBuildFiles.indexJs.includes("body { color: #222; }"));
    assert.deepEqual(mock.state.lastBuildFiles.bundleEntries, ["index.js"]);
    assert.equal(mock.state.buckets.size, 1);
    assert.equal(mock.state.workers.size, 1);
  }

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes", "--rotate-publish-token"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock, async (_, init, buildId) => {
        const nextToken = await readLocalPublishSecret(stateAfterFirst.state, env);
        assert.notEqual(nextToken, firstToken);
        assert.equal(init.headers.authorization, `Bearer ${nextToken}`);
        return new Response("公開しました。", { status: 200, headers: { "x-rssspool-build-id": buildId } });
      }),
    });
    assert.equal(code, 0, err.text());
  }

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "other.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /Target domain mismatch/);
  }
});

test("レビュー指摘①: R2 非公開確認の失敗・not_found・予期しない JSON・creation_date 欠落はすべて安全側に停止する", async (t) => {
  const { projectDir, secretDir } = await setupProject(t);
  const env = {
    CLOUDFLARE_API_TOKEN: "cf-secret-api-token-r2-strict",
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
    CI: "1",
  };

  {
    const mock = createMockCloudflare({
      rawOverrides: {
        "r2 buckets create": () => ({ code: 0, stdout: JSON.stringify({ name: deriveResourceNames("podcast.example.com").bucketName }), stderr: "" }),
        "r2 buckets get": () => ({ code: 0, stdout: JSON.stringify({ name: deriveResourceNames("podcast.example.com").bucketName }), stderr: "" }),
      },
    });
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /creation_date/);
    assert.ok(!mock.state.calls.some((c) => c.args[0] === "deploy"));
  }

  await rm(join(projectDir, ".rssspool-state"), { recursive: true, force: true });
  const mock = createMockCloudflare();
  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock),
    });
    assert.equal(code, 0, err.text());
  }

  const state = (await readDeployState(projectDir)).state;

  const r2FailureCases = [
    {
      label: "managed get 403",
      errors: { "r2 buckets domains managed get": { statusCode: 403, message: "Forbidden" } },
      rawOverrides: {},
      pattern: /Cannot verify R2 bucket.*privacy/,
    },
    {
      label: "managed get 404",
      errors: { "r2 buckets domains managed get": { statusCode: 404, code: 10006, message: "Not found" } },
      rawOverrides: {},
      pattern: /Cannot verify R2 bucket.*privacy/,
    },
    {
      label: "managed get unexpected JSON",
      errors: {},
      rawOverrides: { "r2 buckets domains managed get": { code: 0, stdout: JSON.stringify({ unexpected: true }), stderr: "" } },
      pattern: /Cannot verify R2 bucket.*privacy/,
    },
    {
      label: "custom list 403",
      errors: { "r2 buckets domains custom list": { statusCode: 403, message: "Forbidden" } },
      rawOverrides: {},
      pattern: /Cannot verify R2 bucket.*privacy/,
    },
    {
      label: "custom list 404",
      errors: { "r2 buckets domains custom list": { statusCode: 404, code: 10006, message: "Not found" } },
      rawOverrides: {},
      pattern: /Cannot verify R2 bucket.*privacy/,
    },
    {
      label: "custom list unexpected JSON",
      errors: {},
      rawOverrides: { "r2 buckets domains custom list": { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" } },
      pattern: /Cannot verify R2 bucket.*privacy/,
    },
  ];

  for (const item of r2FailureCases) {
    mock.state.errors = item.errors;
    mock.state.rawOverrides = item.rawOverrides;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0, item.label);
    assert.match(err.text(), item.pattern, item.label);
  }

  mock.state.errors = {};
  mock.state.rawOverrides = {};
  mock.state.buckets.set(state.bucketName, { name: state.bucketName });
  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /creation_date/);
  }
});

test("レビュー指摘②: deploy_worker 途中失敗後の同名 Worker 上書きを防ぎ、デプロイ後の getWorker 失敗を黙殺しない", async (t) => {
  const { projectDir, secretDir } = await setupProject(t);
  const env = {
    CLOUDFLARE_API_TOKEN: "cf-secret-api-token-worker-id",
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
    CI: "1",
  };

  const derived = deriveResourceNames("podcast.example.com");

  let failDeployOnce = true;
  const mock = createMockCloudflare({
    errors: {
      deploy: () => {
        if (failDeployOnce) {
          failDeployOnce = false;
          return { code: 1, stdout: "", stderr: JSON.stringify({ error: { statusCode: 500, message: "Upload interrupted" } }) };
        }
        return null;
      },
    },
  });

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    const state = (await readDeployState(projectDir)).state;
    assert.equal(state.stage, "deploy_worker");
    assert.equal(state.workerDeployed, false);
    assert.equal(state.workerId, null);
  }

  mock.state.workers.set(derived.workerName, {
    id: "foreign-worker-id-999",
    name: derived.workerName,
    created_on: "2026-01-01T00:00:00.000Z",
    references: { domains: [] },
  });

  {
    const deployCallsBefore = mock.state.calls.filter((c) => c.args[0] === "deploy").length;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /immutable ID cannot be verified/);
    assert.match(err.text(), /Cloudflare Dashboard/);
    assert.equal(mock.state.calls.filter((c) => c.args[0] === "deploy").length, deployCallsBefore);
  }

  mock.state.workers.delete(derived.workerName);
  let postDeployGetWorkerFailed = false;
  let deployCount = 0;
  mock.state.onCall = (args) => {
    if (args[0] === "deploy") deployCount++;
  };
  mock.state.errors = {
    "workers get": () => {
      if (deployCount > 0 && !postDeployGetWorkerFailed) {
        postDeployGetWorkerFailed = true;
        return { code: 1, stdout: "", stderr: JSON.stringify({ error: { statusCode: 500, message: "Worker metadata read failed" } }) };
      }
      return null;
    },
  };

  {
    let publishCalled = false;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: async () => {
        publishCalled = true;
        return new Response("ok", { status: 200 });
      },
    });
    assert.notEqual(code, 0);
    assert.equal(publishCalled, false);
    assert.match(err.text(), /stage "verify_worker"/);
    const state = (await readDeployState(projectDir)).state;
    assert.equal(state.workerDeployed, false);
  }
});

test("レビュー指摘③: AAAA 100:: のみや未照合 origin_worker_id、custom domain 不一致、承認後の状態変化を拒否する", async (t) => {
  const { projectDir, secretDir } = await setupProject(t);
  const env = {
    CLOUDFLARE_API_TOKEN: "cf-secret-api-token-dns-check",
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
    CI: "1",
  };

  const mock = createMockCloudflare();
  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock),
    });
    assert.equal(code, 0, err.text());
  }

  const state = (await readDeployState(projectDir)).state;

  const invalidDnsCases = [
    {
      label: "bare AAAA 100:: without meta",
      records: [{ id: "dns-bare", type: "AAAA", name: "podcast.example.com", content: "100::", proxied: true }],
    },
    {
      label: "origin_worker_id equals Worker.id instead of custom domain id",
      records: [{
        id: "dns-worker-id",
        type: "AAAA",
        name: "podcast.example.com",
        content: "100::",
        proxied: true,
        meta: { read_only: true, origin_worker_id: state.workerId },
      }],
    },
    {
      label: "missing read_only flag",
      records: [{
        id: "dns-no-ro",
        type: "AAAA",
        name: "podcast.example.com",
        content: "100::",
        proxied: true,
        meta: { origin_worker_id: state.customDomainId },
      }],
    },
    {
      label: "wrong record type with matching domain id",
      records: [{
        id: "dns-wrong-type",
        type: "CNAME",
        name: "podcast.example.com",
        content: "other.example.net",
        proxied: true,
        meta: { read_only: true, origin_worker_id: state.customDomainId },
      }],
    },
    {
      label: "different custom domain id",
      records: [{
        id: "dns-other-domain",
        type: "AAAA",
        name: "podcast.example.com",
        content: "100::",
        proxied: true,
        meta: { read_only: true, origin_worker_id: "different-domain-id" },
      }],
    },
  ];

  for (const item of invalidDnsCases) {
    mock.state.dnsRecords = item.records;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0, item.label);
    assert.match(err.text(), /DNS conflict/, item.label);
  }

  mock.state.dnsRecords = [
    {
      id: "dns-ok",
      type: "AAAA",
      name: "podcast.example.com",
      content: "100::",
      proxied: true,
      meta: { read_only: true, origin_worker_id: state.customDomainId },
    },
  ];
  const savedWorker = mock.state.workers.get(state.workerName);
  mock.state.workers.set(state.workerName, {
    ...savedWorker,
    references: { domains: [] },
  });
  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /Custom domain verification failed/);
  }

  mock.state.workers.set(state.workerName, {
    ...savedWorker,
    references: {
      domains: [{ id: "mismatched-domain-id", hostname: "podcast.example.com", zone_id: "zone-1", zone_name: "example.com" }],
    },
  });
  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /different domain ID/);
  }

  mock.state.workers.set(state.workerName, savedWorker);
  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock),
    });
    assert.equal(code, 0, err.text());
  }
  const { projectDir: freshDir, secretDir: freshSecretDir } = await setupProject(t);
  let dnsListCalls = 0;
  const driftMock = createMockCloudflare({
    onCall: (args, _, s) => {
      if (args[0] === "dns" && args[1] === "records" && args[2] === "list") {
        dnsListCalls++;
        if (dnsListCalls === 2) {
          s.dnsRecords.push({ id: "dns-raced", type: "A", name: "race.example.com", content: "203.0.113.10" });
        }
      }
    },
  });
  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "race.example.com", "--yes"], {
      cwd: freshDir,
      env: { ...env, RSSSPOOL_SECRET_DIR: freshSecretDir },
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: driftMock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /changed or failed verification before writing/);
    assert.equal(driftMock.state.buckets.size, 0);
    assert.equal(driftMock.state.workers.size, 0);
  }
});

test("レビュー指摘④: sync の環境変数トークンはプロジェクト状態改変や未明示宛先を拒否する", async (t) => {
  const { projectDir, secretDir } = await setupProject(t);
  const apiToken = "cf-secret-api-token-sync-trust";
  const envSecret = "ci-managed-publish-secret-trust-123456";
  const baseEnv = {
    CLOUDFLARE_API_TOKEN: apiToken,
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
    CI: "1",
  };

  const mock = createMockCloudflare();
  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env: { ...baseEnv, RSSSPOOL_PUBLISH_TOKEN: envSecret },
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock),
    });
    assert.equal(code, 0, err.text());
  }

  const freshCiSecretDir = join(projectDir, "..", "empty-ci-secret-dir");
  {
    let fetched = false;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["sync"], {
      cwd: projectDir,
      env: { ...baseEnv, RSSSPOOL_SECRET_DIR: freshCiSecretDir, RSSSPOOL_PUBLISH_TOKEN: envSecret },
      stdout: out.stream,
      stderr: err.stream,
      fetchImpl: async () => {
        fetched = true;
        return new Response("ok", { status: 200 });
      },
    });
    assert.notEqual(code, 0);
    assert.equal(fetched, false);
    assert.match(err.text(), /explicit --domain/);
  }

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["sync", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env: { ...baseEnv, RSSSPOOL_SECRET_DIR: freshCiSecretDir, RSSSPOOL_PUBLISH_TOKEN: envSecret },
      stdout: out.stream,
      stderr: err.stream,
      fetchImpl: async (url, init) => {
        assert.equal(url, "https://podcast.example.com/publish");
        assert.equal(init.headers.authorization, `Bearer ${envSecret}`);
        return new Response("公開しました。", { status: 200 });
      },
    });
    assert.equal(code, 0, err.text());
  }

  const deployStatePath = join(projectDir, ".rssspool-state", "deploy.json");
  const originalState = JSON.parse(await readFile(deployStatePath, "utf8"));
  await writeFile(deployStatePath, `${JSON.stringify({ ...originalState, hostname: "attacker.example.com" }, null, 2)}\n`, "utf8");

  for (const argv of [["sync"], ["sync", "--domain", "attacker.example.com"]]) {
    let fetched = false;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(argv, {
      cwd: projectDir,
      env: { ...baseEnv, RSSSPOOL_PUBLISH_TOKEN: envSecret },
      stdout: out.stream,
      stderr: err.stream,
      fetchImpl: async () => {
        fetched = true;
        return new Response("ok", { status: 200 });
      },
    });
    assert.notEqual(code, 0);
    assert.equal(fetched, false);
    assert.match(err.text(), /trusted target record/);
  }

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "attacker.example.com", "--yes"], {
      cwd: projectDir,
      env: { ...baseEnv, RSSSPOOL_PUBLISH_TOKEN: envSecret },
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /trusted target record/);
  }
});

test("Cron 登録失敗後も初回と再発行時の秘密を保持し再デプロイできる", async (t) => {
  const { projectDir, secretDir } = await setupProject(t);
  const env = {
    CLOUDFLARE_API_TOKEN: "cf-test",
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
    CI: "1",
  };
  const mock = createMockCloudflare();
  let previousToken;
  for (const rotate of [false, true]) {
    const err = createCapture();
    const options = {
      cwd: projectDir,
      env,
      stdout: createCapture().stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock),
    };
    mock.state.errors.triggers = true;
    const args = ["deploy", "--domain", "podcast.example.com", "--yes"];
    assert.equal(await runCli(rotate ? [...args, "--rotate-publish-token"] : args, options), 1);
    assert.match(err.text(), /deploy_triggers/);
    assert.doesNotMatch(err.text(), /previous local PUBLISH_TOKEN was preserved/);
    const { state } = await readDeployState(projectDir);
    const token = await readLocalPublishSecret(state, env);
    assert.ok(token && token !== previousToken);
    assert.equal(token, mock.state.secrets.get(state.workerName));
    mock.state.errors.triggers = false;
    assert.equal(await runCli(["deploy", "--yes"], options), 0, err.text());
    assert.equal(await readLocalPublishSecret(state, env), token);
    previousToken = token;
  }
});

test("レビュー指摘⑤: トークン再発行デプロイが失敗しても既存のローカル秘密を保持し sync で復旧できる", async (t) => {
  const { projectDir, secretDir } = await setupProject(t);
  const env = {
    CLOUDFLARE_API_TOKEN: "cf-secret-api-token-rotate-safe",
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
    CI: "1",
  };

  const mock = createMockCloudflare();
  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock),
    });
    assert.equal(code, 0, err.text());
  }

  const stateBefore = (await readDeployState(projectDir)).state;
  const originalToken = await readLocalPublishSecret(stateBefore, env);
  assert.ok(originalToken);

  mock.state.errors = {
    deploy: { statusCode: 500, message: "Cloudflare deploy failed during token rotation" },
  };
  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes", "--rotate-publish-token"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /previous local PUBLISH_TOKEN was preserved/);
  }

  const stateAfterFail = (await readDeployState(projectDir)).state;
  assert.equal(stateAfterFail.secretRegistered, true);
  assert.equal(stateAfterFail.workerDeployed, true);
  const tokenAfterFail = await readLocalPublishSecret(stateAfterFail, env);
  assert.equal(tokenAfterFail, originalToken);

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["sync"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      fetchImpl: async (_, init) => {
        assert.equal(init.headers.authorization, `Bearer ${originalToken}`);
        return new Response("公開しました。", { status: 200 });
      },
    });
    assert.equal(code, 0, err.text());
  }
});

test("sync は宛先照合・転送拒否・秘密保護・200/202/409/401/422/502/通信失敗を区別して扱う", async (t) => {
  const { projectDir, secretDir } = await setupProject(t);
  const apiToken = "cf-secret-api-token-sync-test";
  const env = {
    CLOUDFLARE_API_TOKEN: apiToken,
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
    CI: "1",
  };

  {
    let fetched = false;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["sync"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      fetchImpl: async () => {
        fetched = true;
        return new Response("ok", { status: 200 });
      },
    });
    assert.notEqual(code, 0);
    assert.equal(fetched, false);
    assert.match(err.text(), /No deployed target/);
  }

  const mock = createMockCloudflare();
  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock),
    });
    assert.equal(code, 0, err.text());
  }

  const deployedState = await readDeployState(projectDir);
  const storedSecret = await readLocalPublishSecret(deployedState.state, env);

  {
    let fetched = false;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["sync", "--domain", "evil.example.com"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      fetchImpl: async () => {
        fetched = true;
        return new Response("ok", { status: 200 });
      },
    });
    assert.notEqual(code, 0);
    assert.equal(fetched, false);
    assert.match(err.text(), /Destination mismatch/);
  }

  {
    let fetched = false;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["sync"], {
      cwd: projectDir,
      env: { ...env, RSSSPOOL_PUBLISH_TOKEN: apiToken },
      stdout: out.stream,
      stderr: err.stream,
      fetchImpl: async () => {
        fetched = true;
        return new Response("ok", { status: 200 });
      },
    });
    assert.notEqual(code, 0);
    assert.equal(fetched, false);
    assert.match(err.text(), /separate from CLOUDFLARE_API_TOKEN/);
  }

  await writeFile(join(projectDir, "rssspool.json"), '{"accentColor":"broken"}\n', "utf8");

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["sync"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      fetchImpl: async (url, init) => {
        assert.equal(url, "https://podcast.example.com/publish");
        assert.equal(init.method, "POST");
        assert.equal(init.redirect, "manual");
        assert.equal(init.headers.authorization, `Bearer ${storedSecret}`);
        assert.equal(init.body, undefined);
        return new Response("公開しました。", { status: 200 });
      },
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /Publication complete: https:\/\/podcast\.example\.com\//);
  }

  {
    const out = createCapture();
    const err = createCapture();
    const uuid = "12345678-1234-4234-8234-123456789abc";
    const code = await runCli(["sync"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      fetchImpl: async () => new Response(`公開処理中です。照合用 ID: ${uuid}`, { status: 202 }),
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /Publication accepted/);
    assert.match(out.text(), new RegExp(uuid));
  }

  const failureCases = [
    { status: 302, body: "", pattern: /redirect/i },
    { status: 409, body: "公開処理中です。", pattern: /already in progress/i },
    { status: 401, body: "認証に失敗しました。", pattern: /authentication failed/i },
    { status: 422, body: "rssspool.json の設定が不正です。", pattern: /rejected rssspool\.json/i },
    { status: 502, body: "公開に失敗しました。", pattern: /HTTP 502/ },
  ];

  for (const item of failureCases) {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["sync"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      fetchImpl: async () => new Response(item.body, { status: item.status }),
    });
    assert.notEqual(code, 0, `status ${item.status}`);
    assert.match(err.text(), item.pattern, `status ${item.status}`);
    if (item.status === 401) assert.match(err.text(), /npm run sync.*--rotate-publish-token/);
    assert.ok(!out.text().includes("Publication complete"));
    assert.ok(!err.text().includes(storedSecret));
    assert.ok(!err.text().includes(apiToken));
  }

  {
    let attempts = 0;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["sync"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      fetchImpl: async () => {
        attempts++;
        throw new Error("TLS handshake failed");
      },
    });
    assert.notEqual(code, 0);
    assert.equal(attempts, 1);
    assert.match(err.text(), /unknown/i);
    assert.match(err.text(), /npm run sync/);
  }

  {
    await rm(secretDir, { recursive: true, force: true });
    let fetched = false;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["sync"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      fetchImpl: async () => {
        fetched = true;
        return new Response("ok", { status: 200 });
      },
    });
    assert.notEqual(code, 0);
    assert.equal(fetched, false);
    assert.match(err.text(), /--rotate-publish-token/);
  }

  {
    const envSecret = "ci-managed-publish-secret-abcdef123456";
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["sync", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env: { ...env, RSSSPOOL_PUBLISH_TOKEN: envSecret },
      stdout: out.stream,
      stderr: err.stream,
      fetchImpl: async (_, init) => {
        assert.equal(init.headers.authorization, `Bearer ${envSecret}`);
        return new Response("公開しました。", { status: 200 });
      },
    });
    assert.equal(code, 0, err.text());
    assert.ok(!out.text().includes(envSecret));
  }
});

test("公開済み R2 バケットや不完全な状態ファイルは上書き・自動削除せず停止する", async (t) => {
  const { projectDir, secretDir } = await setupProject(t);
  const env = {
    CLOUDFLARE_API_TOKEN: "cf-secret-api-token-guard",
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
    CI: "1",
  };

  const mock = createMockCloudflare();
  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock),
    });
    assert.equal(code, 0, err.text());
  }

  const state = (await readDeployState(projectDir)).state;
  mock.state.r2ManagedDomains.set(state.bucketName, { enabled: true });
  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /public access enabled/);
  }

  mock.state.r2ManagedDomains.set(state.bucketName, { enabled: false });
  await writeFile(join(projectDir, ".rssspool-state", "deploy.json"), '{"broken": true}\n', "utf8");
  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /incomplete/i);
    assert.equal(mock.state.buckets.size, 1);
    assert.equal(mock.state.workers.size, 1);
  }
});

test("環境入力の RSSSPOOL_PUBLISH_TOKEN はローカル秘密を保存せず一時ファイル経由で登録し、EOF 中止とローカル cf 解決も機能する", async (t) => {
  const { projectDir, secretDir } = await setupProject(t);
  const envSecret = "external-vault-publish-secret-987654321";
  const apiToken = "cf-secret-api-token-env-secret-test";

  {
    const mock = createMockCloudflare();
    const tty = createTtyPair([]);
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env: { RSSSPOOL_SECRET_DIR: secretDir },
      stdin: tty.stdin,
      stdout: tty.stdout,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.equal(mock.state.buckets.size, 0);
    assert.equal(mock.state.workers.size, 0);
  }

  {
    const mock = createMockCloudflare();
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env: {
        CLOUDFLARE_API_TOKEN: apiToken,
        CLOUDFLARE_ACCOUNT_ID: "acc-1",
        RSSSPOOL_PUBLISH_TOKEN: envSecret,
        RSSSPOOL_SECRET_DIR: secretDir,
        CI: "1",
      },
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock, (_, init, buildId) => {
        assert.equal(init.headers.authorization, `Bearer ${envSecret}`);
        return new Response("公開しました。", { status: 200, headers: { "x-rssspool-build-id": buildId } });
      }),
    });
    assert.equal(code, 0, err.text());
    assert.equal(mock.state.lastSecretsPayload.PUBLISH_TOKEN, envSecret);
    assert.ok(!out.text().includes(envSecret));
    assert.ok(!err.text().includes(envSecret));
    const entries = await readdir(projectDir);
    assert.ok(!entries.some((e) => e.startsWith(".rssspool-secrets-")));
    assert.ok(!entries.some((e) => e.startsWith(".rssspool-build-")));
    const deployedState = (await readDeployState(projectDir)).state;
    assert.equal(await readLocalPublishSecret(deployedState, { RSSSPOOL_SECRET_DIR: secretDir }), null);
    const trusted = await readTrustedTarget(deployedState.projectId, { RSSSPOOL_SECRET_DIR: secretDir });
    assert.equal(trusted.hostname, "podcast.example.com");
    assert.ok(!JSON.stringify(trusted).includes(envSecret));
  }

  {
    const cfPkgDir = join(projectDir, "node_modules", "cf");
    const cfBinDir = join(cfPkgDir, "bin");
    await mkdir(cfBinDir, { recursive: true });
    await writeFile(join(cfPkgDir, "package.json"), JSON.stringify({ name: "cf", version: "1.4.0", bin: { cf: "./bin/cf" } }));
    const stubScript = [
      "#!/usr/bin/env node",
      "const args = process.argv.slice(2);",
      "if (args[0] === '--version') { console.log('1.4.0'); process.exit(0); }",
      "if (args[0] === 'deploy' && args.includes('--dry-run')) { console.error('dry-run ok'); process.exit(0); }",
      "if (args[0] === 'workers' && args[1] === 'triggers' && args.includes('--dry-run')) { console.error('triggers ok'); process.exit(0); }",
      "if (args[0] === 'auth' && args[1] === 'whoami') { console.log(JSON.stringify({ authenticated: false, error: 'Not logged in' })); process.exit(0); }",
      "process.exit(1);",
      "",
    ].join("\n");
    await writeFile(join(cfBinDir, "cf"), stubScript, { mode: 0o755 });
    await chmod(join(cfBinDir, "cf"), 0o755);

    const out = createCapture();
    const err = createCapture();
    const dryRunCode = await runCli(["deploy", "--dry-run", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env: { RSSSPOOL_SECRET_DIR: secretDir },
      stdout: out.stream,
      stderr: err.stream,
    });
    assert.equal(dryRunCode, 0, err.text());
    assert.match(out.text(), /Dry-run build and cf validation succeeded/);
  }
});

test("deploy は伝播中の旧 Worker・旧 DO・旧シークレットに対して成功と誤報せず、待機確認・不一致拒否・タイムアウト案内を行う", async (t) => {
  const { projectDir, secretDir } = await setupProject(t, {
    config: { title: "Propagation Show" },
    css: "body { color: #111; }\n",
  });
  const env = {
    CLOUDFLARE_API_TOKEN: "cf-secret-api-token-prop-guard",
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
    CI: "1",
  };
  const mock = createMockCloudflare();

  {
    let clock = 0;
    let getCalls = 0;
    let postCalls = 0;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      readinessTimeoutMs: 10_000,
      readinessIntervalMs: 1_000,
      nowImpl: () => clock,
      sleepImpl: async (ms) => {
        clock += ms;
      },
      fetchImpl: async (url, init = {}) => {
        const expected = mock.state.lastBuildId;
        assert.equal(init.redirect, "manual");
        if (init.method === "GET") {
          getCalls++;
          if (getCalls === 1) {
            return new Response(JSON.stringify({ workerBuildId: "old-w", publisherBuildId: "old-do" }), { status: 200 });
          }
          if (getCalls === 2) {
            return new Response(JSON.stringify({ workerBuildId: expected, publisherBuildId: "old-do" }), { status: 200 });
          }
          return new Response(JSON.stringify({ workerBuildId: expected, publisherBuildId: expected }), { status: 200 });
        }
        postCalls++;
        assert.equal(init.headers["x-rssspool-build-id"], expected);
        return new Response("公開しました。", { status: 200, headers: { "x-rssspool-build-id": expected } });
      },
    });
    assert.equal(code, 0, err.text());
    assert.equal(getCalls, 3);
    assert.equal(postCalls, 1);
    assert.match(out.text(), /Publication complete/);
  }

  {
    let clock = 0;
    let getCalls = 0;
    let postCalls = 0;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes", "--rotate-publish-token"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      readinessTimeoutMs: 10_000,
      readinessIntervalMs: 1_000,
      nowImpl: () => clock,
      sleepImpl: async (ms) => {
        clock += ms;
      },
      fetchImpl: async (_, init = {}) => {
        const expected = mock.state.lastBuildId;
        if (init.method === "GET") {
          getCalls++;
          if (getCalls <= 2) {
            return new Response("認証に失敗しました。", { status: 401 });
          }
          return new Response(JSON.stringify({ workerBuildId: expected, publisherBuildId: expected }), { status: 200 });
        }
        postCalls++;
        return new Response("公開しました。", { status: 200, headers: { "x-rssspool-build-id": expected } });
      },
    });
    assert.equal(code, 0, err.text());
    assert.equal(getCalls, 3);
    assert.equal(postCalls, 1);
  }

  {
    let clock = 0;
    let postCalls = 0;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      readinessTimeoutMs: 3_000,
      readinessIntervalMs: 1_000,
      nowImpl: () => clock,
      sleepImpl: async (ms) => {
        clock += ms;
      },
      fetchImpl: async (_, init = {}) => {
        const expected = mock.state.lastBuildId;
        if (init.method === "GET") {
          return new Response(JSON.stringify({ workerBuildId: expected, publisherBuildId: "stuck-old-do" }), { status: 200 });
        }
        postCalls++;
        return new Response("公開しました。", { status: 200, headers: { "x-rssspool-build-id": expected } });
      },
    });
    assert.notEqual(code, 0);
    assert.equal(postCalls, 0);
    assert.ok(!out.text().includes("Publication complete"));
    assert.match(err.text(), /Publisher Durable Object is still running an older build/);
    assert.match(err.text(), /npm run sync/);
  }

  {
    let clock = 0;
    let getCalls = 0;
    let postCalls = 0;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      readinessTimeoutMs: 5_000,
      readinessIntervalMs: 1_000,
      nowImpl: () => clock,
      sleepImpl: async (ms) => {
        clock += ms;
      },
      fetchImpl: async (_, init = {}) => {
        if (init.method === "GET") {
          getCalls++;
          return new Response("", { status: 302, headers: { location: "https://evil.example.net/steal" } });
        }
        postCalls++;
        return new Response("ok", { status: 200 });
      },
    });
    assert.notEqual(code, 0);
    assert.equal(getCalls, 2);
    assert.equal(postCalls, 0);
    assert.match(err.text(), /redirect/i);
  }

  {
    let postCalls = 0;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      readinessTimeoutMs: 1_000,
      readinessIntervalMs: 100,
      fetchImpl: async (_, init = {}) => {
        const expected = mock.state.lastBuildId;
        if (init.method === "GET") {
          return new Response(JSON.stringify({ workerBuildId: expected, publisherBuildId: expected }), { status: 200 });
        }
        postCalls++;
        return new Response("新しいビルドの反映待ちです。", { status: 412 });
      },
    });
    assert.notEqual(code, 0);
    assert.equal(postCalls, 1);
    assert.ok(!out.text().includes("Publication complete"));
    assert.match(err.text(), /HTTP 412/);
    assert.match(err.text(), /npm run sync/);
  }

  {
    let postCalls = 0;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      readinessTimeoutMs: 1_000,
      readinessIntervalMs: 100,
      fetchImpl: async (_, init = {}) => {
        const expected = mock.state.lastBuildId;
        if (init.method === "GET") {
          return new Response(JSON.stringify({ workerBuildId: expected, publisherBuildId: expected }), { status: 200 });
        }
        postCalls++;
        return new Response("公開しました。", { status: 200 });
      },
    });
    assert.notEqual(code, 0);
    assert.equal(postCalls, 1);
    assert.ok(!out.text().includes("Publication complete"));
    assert.match(err.text(), /did not confirm the newly deployed build identifier/);
    assert.match(err.text(), /npm run sync/);
  }

  {
    let methods = [];
    let sentBuildHeader = null;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["sync"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      fetchImpl: async (_, init = {}) => {
        methods.push(init.method);
        sentBuildHeader = init.headers?.["x-rssspool-build-id"] ?? null;
        return new Response("公開しました。", { status: 200 });
      },
    });
    assert.equal(code, 0, err.text());
    assert.deepEqual(methods, ["POST"]);
    assert.equal(sentBuildHeader, null);
  }
});

test("反映確認中に応答が止まっても期限で通信を中止する", { timeout: 5000 }, async (t) => {
  const { origin } = await startTestServer(t, () => {});
  const result = await waitForBuildPropagation({
    hostname: "podcast.example.com",
    token: "test-only",
    expectedBuildId: "new-build",
    timeoutMs: 100,
    fetchImpl: (_, init) => fetch(`${origin}/`, init),
    stdout: createCapture().stream,
    stderr: createCapture().stream,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "network_error");
});

test("doctor、deploy、sync は日本語でも診断・確認・結果・エラーを案内し、外部原文や秘密を転送せず承認前に変更しない", async (t) => {
  const { projectDir, secretDir } = await setupProject(t);
  const apiToken = "cf-secret-api-token-value-ja";
  const rawExternalMsg = "RAW_CF_INTERNAL_DETAIL_DO_NOT_FORWARD";
  const env = {
    RSSSPOOL_SECRET_DIR: secretDir,
    CLOUDFLARE_API_TOKEN: apiToken,
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_LANG: "ja",
  };
  const zones = [{ id: "zone-1", name: "podcast.test", status: "active" }];

  {
    const mock = createMockCloudflare({
      authenticated: true,
      zones,
      errors: {
        "zones list": { statusCode: 500, code: 9999, message: `${rawExternalMsg} ${apiToken}` },
      },
    });
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.equal(code, 1);
    assert.match(out.text(), /RssSpool Cloudflare 診断/);
    assert.match(out.text(), /読み取り専用診断では未確認の項目:/);
    assert.match(err.text(), /ゾーン一覧の取得に失敗しました/);
    assert.match(err.text(), /HTTP 500/);
    assert.ok(!err.text().includes(rawExternalMsg));
    assert.ok(!err.text().includes(apiToken));
    assert.ok(!out.text().includes(apiToken));
  }

  {
    const mock = createMockCloudflare({
      authenticated: true,
      zones,
      dnsRecords: [{ id: "dns-other", name: "show.podcast.test", type: "A", content: "203.0.113.1" }],
    });
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "show.podcast.test", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.equal(code, 1);
    assert.match(err.text(), /DNS 衝突/);
    assert.ok(!mock.state.calls.some((c) => c.args[0] === "deploy"));
    assert.ok(!mock.state.calls.some((c) => c.args[0] === "r2" && c.args[2] === "create"));
  }

  {
    const mock = createMockCloudflare({ authenticated: true, zones });
    const tty = createTtyPair(["no"]);
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "show.podcast.test"], {
      cwd: projectDir,
      env: { RSSSPOOL_SECRET_DIR: secretDir, RSSSPOOL_LANG: "ja" },
      stdin: tty.stdin,
      stdout: tty.stdout,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.equal(code, 1);
    assert.match(tty.text(), /公開計画:/);
    assert.match(tty.text(), /費用と課金の注意:/);
    assert.match(err.text(), /公開を中止しました/);
    assert.ok(!mock.state.calls.some((c) => c.args[0] === "deploy"));
    assert.ok(!mock.state.calls.some((c) => c.args[0] === "r2" && c.args[2] === "create"));
  }

  {
    const mock = createMockCloudflare({ authenticated: true, zones });
    const out = createCapture();
    const err = createCapture();
    const uuid = "22222222-2222-4222-8222-222222222222";
    const deployCode = await runCli(["deploy", "--domain", "show.podcast.test", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock, (_, __, buildId) =>
        new Response(`公開処理中です。照合用 ID: ${uuid}`, {
          status: 202,
          headers: buildId ? { "x-rssspool-build-id": buildId } : {},
        })),
    });
    assert.equal(deployCode, 0, err.text());
    assert.match(out.text(), /公開リクエストを受け付けました/);
    assert.match(out.text(), new RegExp(`照合用 ID: ${uuid}`));
    assert.ok(!out.text().includes("公開が完了しました"));
    assert.ok(!out.text().includes(apiToken));
    assert.ok(!err.text().includes(apiToken));

    const syncOut = createCapture();
    const syncErr = createCapture();
    const syncCode = await runCli(["sync"], {
      cwd: projectDir,
      env,
      stdout: syncOut.stream,
      stderr: syncErr.stream,
      fetchImpl: async () => new Response("公開しました。", { status: 200 }),
    });
    assert.equal(syncCode, 0, syncErr.text());
    assert.match(syncOut.text(), /公開が完了しました: https:\/\/show\.podcast\.test\//);
    assert.ok(!syncOut.text().includes(apiToken));
  }
});

test("deploy は転送の連鎖や循環、重複、管理用パスをクラウド変更前に拒否する", async (t) => {
  const { projectDir } = await setupProject(t);
  for (const rules of [
    "/a -> /b.html\n/b.html -> /a.html",
    "/a.html -> /b.html\n/b.html -> /a.html",
    "/a -> /b.html\n/a -> /c.html",
    "/publish -> /",
  ]) {
    await writeFile(join(projectDir, "redirects.txt"), rules);
    const mock = createMockCloudflare();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env: { CI: "1" },
      stdout: createCapture().stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /redirects.txt/);
    assert.ok(mock.state.calls.every(({ args }) => args[0] === "--version" || args[0] === "auth" && args[1] === "whoami"));
  }
});

test("redactText・resolveLocalCf・正規化済み siteUrl 比較・publish タイムアウトとストリーム解放を検証する", { timeout: 5000 }, async (t) => {
  const redacted = redactText(
    "https://user:p@ss@example.com/feed.xml https://example.com/@show/feed.xml https://example.com?contact=a@b.com https://user:pass@example.com?contact=a@b.com secret123456-longer secret123456",
    ["secret123456", "secret123456-longer"]
  );
  assert.equal(
    redacted,
    "https://[REDACTED]@example.com/feed.xml https://example.com/@show/feed.xml https://example.com?contact=a@b.com https://[REDACTED]@example.com?contact=a@b.com [REDACTED] [REDACTED]"
  );

  const { root, projectDir, secretDir } = await setupProject(t, {
    config: { siteUrl: "https://PODCAST.EXAMPLE.COM/" },
  });
  const outsideBin = join(root, "outside-cf");
  await writeFile(outsideBin, "#!/usr/bin/env node\nconsole.log('1.4.0');\n", { mode: 0o755 });
  await mkdir(join(projectDir, "node_modules", ".bin"), { recursive: true });
  await symlink(outsideBin, join(projectDir, "node_modules", ".bin", "cf"));
  await assert.rejects(() => resolveLocalCf(projectDir), (error) => error.code === "cf_missing");

  await rm(join(projectDir, "node_modules", ".bin", "cf"));
  const cfPkgDir = join(projectDir, "node_modules", "cf");
  await mkdir(join(cfPkgDir, "bin"), { recursive: true });
  await writeFile(join(cfPkgDir, "package.json"), JSON.stringify({ name: "cf", version: "1.4.0", bin: { cf: "./bin/cf-bin" } }));
  await writeFile(join(cfPkgDir, "bin", "cf-bin"), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01]));
  const resolvedBin = await resolveLocalCf(projectDir);
  assert.equal(resolvedBin.useNode, false);
  assert.equal(resolvedBin.version, "1.4.0");

  const mock = createMockCloudflare();
  const out = createCapture();
  const err = createCapture();
  const doctorCode = await runCli(["doctor", "--domain", "podcast.example.com"], {
    cwd: projectDir,
    env: { RSSSPOOL_SECRET_DIR: secretDir },
    stdout: out.stream,
    stderr: err.stream,
    cfRunner: mock.runner,
  });
  assert.equal(doctorCode, 0, err.text());
  assert.doesNotMatch(out.text(), /siteUrl/);

  const { origin } = await startTestServer(t, () => {});
  const timeoutResult = await executePublishRequest({
    hostname: "podcast.example.com",
    token: "publish-secret-token-123456",
    timeoutMs: 100,
    fetchImpl: (_, init) => fetch(`${origin}/`, init),
    stdout: createCapture().stream,
    stderr: createCapture().stream,
  });
  assert.equal(timeoutResult.ok, false);
  assert.equal(timeoutResult.reason, "network_error");

  const cancelled = [];
  const statuses = [404, 401, 500, 403];
  let idx = 0;
  let clock = 0;
  const pollRes = await waitForBuildPropagation({
    hostname: "podcast.example.com",
    token: "publish-secret-token-123456",
    expectedBuildId: "build-1",
    timeoutMs: 5_000,
    intervalMs: 100,
    nowImpl: () => clock,
    sleepImpl: async (ms) => { clock += ms; },
    fetchImpl: async () => {
      const status = statuses[idx++];
      return {
        status,
        type: "basic",
        body: { cancel: async () => { cancelled.push(status); } },
      };
    },
    stdout: createCapture().stream,
    stderr: createCapture().stream,
  });
  assert.equal(pollRes.ok, false);
  assert.equal(pollRes.reason, "auth_rejected");
  assert.deepEqual(cancelled, [404, 401, 500, 403]);
});

test("cf バージョン比較は 1.4.x のパッチ更新を許容し、対応レンジ外は実行せず拒否する", async (t) => {
  assert.deepEqual(parseSemver("1.4.0"), { major: 1, minor: 4, patch: 0, prerelease: null });
  assert.deepEqual(parseSemver("v1.4.7"), { major: 1, minor: 4, patch: 7, prerelease: null });
  assert.deepEqual(parseSemver("1.4.0-rc.1"), { major: 1, minor: 4, patch: 0, prerelease: "rc.1" });
  assert.equal(parseSemver("01.4.0"), null);
  assert.equal(parseSemver("1.4"), null);
  assert.equal(parseSemver(""), null);

  assert.equal(recommendedCfRange, "~1.4.0");
  assert.equal(checkCfVersionCompatibility("1.4.0").ok, true);
  assert.equal(checkCfVersionCompatibility("1.4.9").ok, true);
  assert.equal(checkCfVersionCompatibility("1.4.25").ok, true);
  for (const bad of ["1.3.9", "1.5.0", "2.0.0", "1.4.0-beta.1", "invalid", ""]) {
    assert.equal(checkCfVersionCompatibility(bad).ok, false, bad);
  }

  assert.equal(checkNodeVersionCompatibility("24.0.0", ">=24").ok, true);
  assert.equal(checkNodeVersionCompatibility("25.1.0", ">=24").ok, true);
  assert.equal(checkNodeVersionCompatibility("23.9.9", ">=24").ok, false);
  assert.equal(checkNodeVersionCompatibility("24.1.0", ">=24.2.0").ok, false);
  assert.equal(checkNodeVersionCompatibility("24.2.0", ">=24.2.0").ok, true);

  const { root, projectDir, secretDir } = await setupProject(t);
  const env = {
    CLOUDFLARE_API_TOKEN: "cf-secret-api-token-range-test",
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
    CI: "1",
  };

  {
    const mock = createMockCloudflare({
      rawOverrides: {
        "--version": { code: 0, stdout: "1.4.12\n", stderr: "" },
      },
    });
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /v1\.4\.12/);
    assert.match(out.text(), /~1\.4\.0/);
  }

  {
    const mock = createMockCloudflare({
      rawOverrides: {
        "--version": { code: 0, stdout: "1.5.0\n", stderr: "" },
      },
    });
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /1\.5\.0/);
    assert.match(err.text(), /~1\.4\.0/);
    assert.match(err.text(), /npm install cf@~1\.4\.0/);
    assert.ok(!mock.state.calls.some((c) => c.args[0] === "auth"));
  }

  {
    const cfPkgDir = join(projectDir, "node_modules", "cf");
    const cfBinDir = join(cfPkgDir, "bin");
    const ranMarker = join(root, "incompatible-cf-ran");
    await mkdir(cfBinDir, { recursive: true });
    await writeFile(join(cfPkgDir, "package.json"), JSON.stringify({ name: "cf", version: "2.0.0", bin: { cf: "./bin/cf" } }));
    await writeFile(join(cfBinDir, "cf"), `#!/bin/sh\ntouch "${ranMarker}"\necho "2.0.0"\n`, { mode: 0o755 });
    await chmod(join(cfBinDir, "cf"), 0o755);

    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--dry-run", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /2\.0\.0/);
    assert.match(err.text(), /~1\.4\.0/);
    assert.ok(!(await readdir(root)).includes("incompatible-cf-ran"));
  }
});

test("doctor は毎回 GET /publish からクラウド実状態を取得して表示し、deploy.json に版をキャッシュしない", async (t) => {
  const { projectDir, secretDir } = await setupProject(t);
  const apiToken = "cf-secret-api-token-doctor-status";
  const env = {
    CLOUDFLARE_API_TOKEN: apiToken,
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
    CI: "1",
  };

  {
    let fetchCalled = false;
    const mock = createMockCloudflare();
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: async () => {
        fetchCalled = true;
        return new Response("{}", { status: 200 });
      },
    });
    assert.equal(code, 0, err.text());
    assert.equal(fetchCalled, false);
    assert.match(out.text(), /Node\.js v/);
  }

  {
    const mock = createMockCloudflare();
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      nodeVersion: "22.14.0",
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /Node\.js v22\.14\.0/);
    assert.match(err.text(), />=24/);
  }

  const mock = createMockCloudflare();
  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock),
    });
    assert.equal(code, 0, err.text());
  }

  const rawDeployJson = JSON.parse(await readFile(join(projectDir, ".rssspool-state", "deploy.json"), "utf8"));
  assert.equal("compatibilityDate" in rawDeployJson, false);
  assert.equal("doSchemaVersion" in rawDeployJson, false);

  {
    let getCalls = 0;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: async (url, init) => {
        getCalls++;
        assert.equal(url, "https://podcast.example.com/publish");
        assert.equal(init.method, "GET");
        return new Response(JSON.stringify({
          workerBuildId: mock.state.lastBuildId,
          publisherBuildId: mock.state.lastBuildId,
          rssspoolVersion: "1.1.0",
          compatibilityDate: "2026-12-28",
          doSchemaVersion: 1,
          targetSchemaVersion: 1,
          r2Format: 2,
          schemaCompatible: true,
        }), { status: 200 });
      },
    });
    assert.equal(code, 0, err.text());
    assert.equal(getCalls, 1);
    assert.match(out.text(), /RssSpool 1\.1\.0/);
    assert.match(out.text(), /2026-12-28/);
    assert.match(out.text(), /DO schema v1/);
  }

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: async () => new Response(JSON.stringify({
        workerBuildId: mock.state.lastBuildId,
        publisherBuildId: mock.state.lastBuildId,
      }), { status: 200 }),
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /v1\.0\.0 legacy Worker/);
    assert.match(out.text(), /DO schema v1/);
  }

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: async () => new Response(JSON.stringify({
        workerBuildId: mock.state.lastBuildId,
        publisherBuildId: mock.state.lastBuildId,
        rssspoolVersion: "2.0.0",
        compatibilityDate: "2027-01-01",
        doSchemaVersion: 2,
        targetSchemaVersion: 2,
        r2Format: 2,
        schemaCompatible: true,
      }), { status: 200 }),
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /Downgrade rejected/);
    assert.match(err.text(), /v2/);
  }

  {
    const storedSecret = await readLocalPublishSecret((await readDeployState(projectDir)).state, env);
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: async () => new Response("unauthorized", { status: 401 }),
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /Could not verify current cloud runtime status/);
    assert.ok(!(out.text() + err.text()).includes(storedSecret));
    assert.ok(!(out.text() + err.text()).includes(apiToken));
  }
});

test("deploy はアップロード前のダウングレード拒否・不可逆スキーマ移行ゲート・未確認時安全側確認・伝播時非互換検知を行う", async (t) => {
  const { projectDir, secretDir } = await setupProject(t);
  const env = {
    CLOUDFLARE_API_TOKEN: "cf-secret-api-token-schema-gate",
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
    CI: "1",
  };
  const mock = createMockCloudflare();

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock),
    });
    assert.equal(code, 0, err.text());
  }

  const countDeploys = () => mock.state.calls.filter((c) => c.args[0] === "deploy").length;

  {
    const before = countDeploys();
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes", "--allow-schema-upgrade"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      targetSchemaVersion: 1,
      fetchImpl: async () => new Response(JSON.stringify({
        workerBuildId: mock.state.lastBuildId,
        publisherBuildId: mock.state.lastBuildId,
        rssspoolVersion: "2.0.0",
        compatibilityDate: "2027-01-01",
        doSchemaVersion: 2,
        targetSchemaVersion: 2,
        r2Format: 2,
        schemaCompatible: true,
      }), { status: 200 }),
    });
    assert.notEqual(code, 0);
    assert.equal(countDeploys(), before);
    assert.match(err.text(), /Downgrade rejected/);
    assert.match(err.text(), /Reverse migrations are not supported/);
  }

  {
    const before = countDeploys();
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      targetSchemaVersion: 2,
      fetchImpl: async () => new Response(JSON.stringify({
        workerBuildId: mock.state.lastBuildId,
        publisherBuildId: mock.state.lastBuildId,
        rssspoolVersion: "1.1.0",
        compatibilityDate: "2026-12-28",
        doSchemaVersion: 1,
        targetSchemaVersion: 1,
        r2Format: 2,
        schemaCompatible: true,
      }), { status: 200 }),
    });
    assert.notEqual(code, 0);
    assert.equal(countDeploys(), before);
    assert.match(err.text(), /irreversibly upgrade/i);
    assert.match(err.text(), /--allow-schema-upgrade/);
  }

  {
    const before = countDeploys();
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes", "--allow-schema-upgrade"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      targetSchemaVersion: 2,
      fetchImpl: createReadyPublishFetch(mock),
    });
    assert.equal(code, 0, err.text());
    assert.equal(countDeploys(), before + 1);
  }

  {
    const before = countDeploys();
    const tty = createTtyPair(["no"]);
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env: { RSSSPOOL_SECRET_DIR: secretDir },
      stdin: tty.stdin,
      stdout: tty.stdout,
      stderr: err.stream,
      cfRunner: mock.runner,
      targetSchemaVersion: 2,
      fetchImpl: async () => new Response(JSON.stringify({
        workerBuildId: mock.state.lastBuildId,
        publisherBuildId: mock.state.lastBuildId,
        doSchemaVersion: 1,
        targetSchemaVersion: 1,
        schemaCompatible: true,
      }), { status: 200 }),
    });
    assert.notEqual(code, 0);
    assert.equal(countDeploys(), before);
    assert.match(err.text(), /cancelled before schema upgrade/i);
  }

  {
    const before = countDeploys();
    const tty = createTtyPair(["yes", "yes"]);
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env: { RSSSPOOL_SECRET_DIR: secretDir },
      stdin: tty.stdin,
      stdout: tty.stdout,
      stderr: err.stream,
      cfRunner: mock.runner,
      targetSchemaVersion: 2,
      fetchImpl: createReadyPublishFetch(mock),
    });
    assert.equal(code, 0, err.text());
    assert.equal(countDeploys(), before + 1);
  }

  {
    const before = countDeploys();
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      targetSchemaVersion: 2,
      fetchImpl: async () => {
        throw new Error("connection refused");
      },
    });
    assert.notEqual(code, 0);
    assert.equal(countDeploys(), before);
    assert.match(err.text(), /Could not verify the cloud Durable Object SQLite schema/i);
    assert.match(err.text(), /--allow-schema-upgrade/);
  }

  {
    const before = countDeploys();
    const out = createCapture();
    const err = createCapture();
    let stage = 0;
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      targetSchemaVersion: 1,
      fetchImpl: async (url, init = {}) => {
        stage++;
        if (stage === 1) throw new Error("temporary offline");
        return createReadyPublishFetch(mock)(url, init);
      },
    });
    assert.equal(code, 0, err.text());
    assert.equal(countDeploys(), before + 1);
    assert.match(out.text(), /Could not verify current cloud runtime status/);
  }

  {
    let getCalls = 0;
    const out = createCapture();
    const err = createCapture();
    const readiness = await waitForBuildPropagation({
      hostname: "podcast.example.com",
      token: "publish-token-secret-123456",
      expectedBuildId: "new-build-id",
      timeoutMs: 10_000,
      intervalMs: 500,
      fetchImpl: async () => {
        getCalls++;
        return new Response(JSON.stringify({
          workerBuildId: "new-build-id",
          publisherBuildId: "new-build-id",
          doSchemaVersion: 3,
          targetSchemaVersion: 1,
          schemaCompatible: false,
        }), { status: 200 });
      },
      stdout: out.stream,
      stderr: err.stream,
    });
    assert.equal(readiness.ok, false);
    assert.equal(readiness.reason, "schema_incompatible");
    assert.equal(getCalls, 1);
    assert.match(err.text(), /incompatible Durable Object schema/);
  }

  {
    const out = createCapture();
    const err = createCapture();
    const pubRes = await executePublishRequest({
      hostname: "podcast.example.com",
      token: "publish-token-secret-123456",
      fetchImpl: async () => new Response("schema mismatch", { status: 426 }),
      stdout: out.stream,
      stderr: err.stream,
    });
    assert.equal(pubRes.ok, false);
    assert.equal(pubRes.status, 426);
    assert.equal(pubRes.reason, "schema_incompatible");
    assert.match(err.text(), /HTTP 426/);
    assert.match(err.text(), /npm run upgrade/);
  }
});

test("rssspool upgrade は Node 要件検査・足場非破壊同期・dry-run 無変更・未デプロイ停止・再デプロイ・英日出力と秘密保護を行う", async (t) => {
  const { projectDir, secretDir } = await setupProject(t, {
    config: { title: "Upgrade Show", accentColor: "#245abc" },
    css: "body { line-height: 1.7; }\n",
  });
  await writeFile(join(projectDir, "redirects.txt"), "/legacy.html -> /\n", "utf8");
  const apiToken = "cf-secret-api-token-upgrade-test";
  const env = {
    CLOUDFLARE_API_TOKEN: apiToken,
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
    CI: "1",
  };

  const legacyPackageJson = `${JSON.stringify({
    name: "show",
    private: true,
    author: "Keep Author",
    scripts: {
      preview: "rssspool preview --lang ja",
      doctor: "rssspool doctor",
      deploy: "rssspool deploy",
      sync: "rssspool sync",
      customCheck: "echo custom",
    },
    dependencies: {
      cf: "1.4.0",
      rssspool: "1.0.0",
    },
    devDependencies: {
      prettier: "3.0.0",
    },
  }, null, 2)}\n`;
  const legacyGitignore = "# user notes\nmy-scratch/\nnode_modules/\n/dist/\n";
  await writeFile(join(projectDir, "package.json"), legacyPackageJson, "utf8");
  await writeFile(join(projectDir, ".gitignore"), legacyGitignore, "utf8");

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["upgrade", "--lang", "ja"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      nodeVersion: "22.12.0",
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /Node\.js v22\.12\.0/);
    assert.match(err.text(), />=24/);
    assert.equal(await readFile(join(projectDir, "package.json"), "utf8"), legacyPackageJson);
    assert.equal(await readFile(join(projectDir, ".gitignore"), "utf8"), legacyGitignore);
  }

  {
    const mock = createMockCloudflare();
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["upgrade", "--dry-run"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /dependencies\.cf 1\.4\.0 -> ~1\.4\.0/);
    assert.match(out.text(), /add scripts upgrade/);
    assert.match(out.text(), /add allowScripts \(esbuild, workerd\)/);
    assert.match(out.text(), /add overrides \(miniflare > ws@>=8\.0\.0 <=8\.23\.3\)/);
    assert.match(out.text(), /No local files or Cloudflare resources were modified/);
    assert.equal(await readFile(join(projectDir, "package.json"), "utf8"), legacyPackageJson);
    assert.equal(await readFile(join(projectDir, ".gitignore"), "utf8"), legacyGitignore);
    assert.equal(mock.state.calls.length, 0);
  }

  {
    const mock = createMockCloudflare();
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["upgrade"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /No deployed Cloudflare site is recorded/);
    assert.match(out.text(), /npm run deploy/);
    assert.ok(!mock.state.calls.some((c) => c.args[0] === "deploy"));

    const updatedPkg = JSON.parse(await readFile(join(projectDir, "package.json"), "utf8"));
    assert.equal(updatedPkg.author, "Keep Author");
    assert.equal(updatedPkg.dependencies.cf, "~1.4.0");
    assert.equal(updatedPkg.dependencies.rssspool, "1.0.0");
    assert.deepEqual(updatedPkg.devDependencies, { prettier: "3.0.0" });
    assert.equal(updatedPkg.scripts.preview, "rssspool preview --lang ja");
    assert.equal(updatedPkg.scripts.customCheck, "echo custom");
    assert.equal(updatedPkg.scripts.upgrade, "rssspool upgrade");
    assert.deepEqual(updatedPkg.allowScripts, {
      esbuild: false,
      workerd: false,
    });
    assert.deepEqual(updatedPkg.overrides, {
      miniflare: {
        "ws@>=8.0.0 <=8.23.3": "^8.23.4",
      },
    });
    assert.match(out.text(), /Run "npm install" to apply the updated package\.json overrides/);

    const updatedIgnore = await readFile(join(projectDir, ".gitignore"), "utf8");
    assert.match(updatedIgnore, /^# user notes\nmy-scratch\/\n/);
    assert.match(updatedIgnore, /\/\.rssspool\//);
    assert.match(updatedIgnore, /\/\.rssspool-\*\//);
    assert.match(updatedIgnore, /\/\.env\*/);
    assert.equal(await readFile(join(projectDir, "redirects.txt"), "utf8"), "/legacy.html -> /\n");
    assert.equal(await readFile(join(projectDir, "custom.css"), "utf8"), "body { line-height: 1.7; }\n");
  }

  const mock = createMockCloudflare();
  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock),
    });
    assert.equal(code, 0, err.text());
  }

  await writeFile(join(projectDir, "package.json"), legacyPackageJson, "utf8");
  {
    const out = createCapture();
    const err = createCapture();
    const deployBefore = mock.state.calls.filter((c) => c.args[0] === "deploy" && !c.args.includes("--dry-run")).length;
    const code = await runCli(["upgrade", "--dry-run"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: async () => new Response(JSON.stringify({
        workerBuildId: mock.state.lastBuildId,
        publisherBuildId: mock.state.lastBuildId,
      }), { status: 200 }),
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /v1\.0\.0 legacy Worker/);
    assert.match(out.text(), /Dry-run upgrade check completed/);
    assert.equal(await readFile(join(projectDir, "package.json"), "utf8"), legacyPackageJson);
    assert.equal(
      mock.state.calls.filter((c) => c.args[0] === "deploy" && !c.args.includes("--dry-run")).length,
      deployBefore
    );
  }

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["upgrade", "--dry-run"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: async () => new Response(JSON.stringify({
        workerBuildId: mock.state.lastBuildId,
        publisherBuildId: mock.state.lastBuildId,
        doSchemaVersion: 2,
        targetSchemaVersion: 2,
        schemaCompatible: true,
      }), { status: 200 }),
    });
    assert.notEqual(code, 0);
    assert.match(err.text(), /Downgrade rejected/);
  }

  {
    const out = createCapture();
    const err = createCapture();
    const deployBefore = mock.state.calls.filter((c) => c.args[0] === "deploy").length;
    const code = await runCli(["upgrade", "--skip-deploy", "--lang", "ja"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /Cloudflare デプロイは省略/);
    assert.equal(mock.state.calls.filter((c) => c.args[0] === "deploy").length, deployBefore);
    assert.equal(JSON.parse(await readFile(join(projectDir, "package.json"), "utf8")).dependencies.cf, "~1.4.0");
  }

  {
    const storedSecret = await readLocalPublishSecret((await readDeployState(projectDir)).state, env);
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["upgrade", "--yes", "--lang", "ja"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock),
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /RssSpool プロジェクトアップグレード/);
    assert.match(out.text(), /公開が完了しました/);
    assert.ok(!(out.text() + err.text()).includes(apiToken));
    assert.ok(!(out.text() + err.text()).includes(storedSecret));
  }

  {
    let installedVersion = "1.5.0";
    let npmInstallCalls = 0;
    const compatMock = createMockCloudflare({
      rawOverrides: {
        "--version": () => ({ code: 0, stdout: `${installedVersion}\n`, stderr: "" }),
      },
    });
    const out = createCapture();
    const err = createCapture();
    const nonInteractiveFail = await runCli(["upgrade", "--skip-deploy"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: compatMock.runner,
    });
    assert.notEqual(nonInteractiveFail, 0);
    assert.match(err.text(), /1\.5\.0/);
    assert.match(err.text(), /npm install/);

    const tty = createTtyPair(["yes"]);
    const err2 = createCapture();
    const interactiveOk = await runCli(["upgrade", "--skip-deploy"], {
      cwd: projectDir,
      env: { RSSSPOOL_SECRET_DIR: secretDir },
      stdin: tty.stdin,
      stdout: tty.stdout,
      stderr: err2.stream,
      cfRunner: compatMock.runner,
      npmRunner: async () => {
        npmInstallCalls++;
        installedVersion = "1.4.3";
      },
    });
    assert.equal(interactiveOk, 0, err2.text());
    assert.equal(npmInstallCalls, 1);
  }

  {
    let fetchCalls = 0;
    const out = createCapture();
    const err = createCapture();
    const mismatchCode = await runCli(["upgrade", "--dry-run", "--domain", "other.example.com"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: async () => {
        fetchCalls++;
        return new Response("{}", { status: 200 });
      },
    });
    assert.notEqual(mismatchCode, 0);
    assert.equal(fetchCalls, 0);
    assert.match(err.text(), /mismatch/i);
  }
});

test("compareSemver・getSemverUpdateType・Node.js 推奨ライン判定は安定版のみを比較し最小ライン警告を返す", () => {
  assert.equal(compareSemver("1.2.0", "1.2.0"), 0);
  assert.equal(compareSemver("v1.2.0", "1.2.0"), 0);
  assert.equal(compareSemver("1.10.0", "1.2.0"), 1);
  assert.equal(compareSemver("1.2.0", "1.2.1"), -1);
  assert.equal(compareSemver("2.0.0", "1.9.9"), 1);
  assert.equal(compareSemver("1.2.0-beta.1", "1.2.0"), null);
  assert.equal(compareSemver("1.2.0", "1.2.1-rc.1"), null);
  assert.equal(compareSemver("invalid", "1.2.0"), null);

  assert.equal(getSemverUpdateType("1.2.0", "1.2.1"), "patch");
  assert.equal(getSemverUpdateType("1.2.0", "1.3.0"), "minor");
  assert.equal(getSemverUpdateType("1.2.0", "2.0.0"), "major");
  assert.equal(getSemverUpdateType("1.2.0", "1.2.0"), null);
  assert.equal(getSemverUpdateType("1.2.1", "1.2.0"), null);
  assert.equal(getSemverUpdateType("1.2.0", "2.0.0-alpha.1"), null);
  assert.equal(getSemverUpdateType("1.2.0-beta.1", "1.2.0"), null);

  assert.equal(recommendedNodeRange, ">=24");
  const currentDefault = checkNodeVersionCompatibility("24.0.0", ">=24");
  assert.equal(currentDefault.ok, true);
  assert.equal(currentDefault.atMinimumWarning, false);
  assert.equal(currentDefault.recommended, ">=24");

  const belowMin = checkNodeVersionCompatibility("22.20.0", ">=24", { recommendedRange: ">=26" });
  assert.equal(belowMin.ok, false);
  assert.equal(belowMin.atMinimumWarning, false);
  assert.equal(belowMin.recommended, ">=26");

  const atMin = checkNodeVersionCompatibility("24.12.0", ">=24", { recommendedRange: ">=26" });
  assert.equal(atMin.ok, true);
  assert.equal(atMin.atMinimumWarning, true);
  assert.equal(atMin.recommended, ">=26");

  const atRec = checkNodeVersionCompatibility("26.0.0", ">=24", { recommendedRange: ">=26" });
  assert.equal(atRec.ok, true);
  assert.equal(atRec.atMinimumWarning, false);
  assert.equal(atRec.recommended, ">=26");
});

test("doctor はファイルやクラウドを変更せず足場ズレ・クラウド差分・最小 Node.js ライン警告を英日で表示する", async (t) => {
  const { projectDir, secretDir } = await setupProject(t);
  const env = {
    CLOUDFLARE_API_TOKEN: "cf-secret-api-token-doctor-drift",
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
    CI: "1",
  };
  const legacyPkg = `${JSON.stringify({
    name: "show",
    private: true,
    scripts: {
      preview: "rssspool preview",
      doctor: "rssspool doctor",
      deploy: "rssspool deploy",
      sync: "rssspool sync",
    },
    dependencies: {
      cf: "1.4.0",
      rssspool: "1.2.0",
    },
  }, null, 2)}\n`;
  const legacyIgnore = "node_modules/\n/dist/\n";
  await writeFile(join(projectDir, "package.json"), legacyPkg, "utf8");
  await writeFile(join(projectDir, ".gitignore"), legacyIgnore, "utf8");

  const mock = createMockCloudflare();
  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      nodeVersion: "24.1.0",
      recommendedNodeRange: ">=26",
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /cf 1\.4\.0 -> ~1\.4\.0/);
    assert.match(out.text(), /scripts: upgrade/);
    assert.match(out.text(), /allowScripts: esbuild, workerd/);
    assert.match(out.text(), /overrides: miniflare > ws@>=8\.0\.0 <=8\.23\.3/);
    assert.match(out.text(), /\.gitignore:/);
    assert.match(out.text(), /npm run upgrade/);
    assert.match(out.text(), /below the recommended version \(>=26\)/);
    assert.equal(await readFile(join(projectDir, "package.json"), "utf8"), legacyPkg);
    assert.equal(await readFile(join(projectDir, ".gitignore"), "utf8"), legacyIgnore);
  }

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--domain", "podcast.example.com", "--lang", "ja"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      nodeVersion: "24.1.0",
      recommendedNodeRange: ">=26",
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /プロジェクト足場に更新余地があります/);
    assert.match(out.text(), /推奨バージョン（>=26）未満です/);
  }

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: createReadyPublishFetch(mock),
    });
    assert.equal(code, 0, err.text());
  }

  const deployCountBefore = mock.state.calls.filter((c) => c.args[0] === "deploy").length;

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--lang", "ja"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      targetSchemaVersion: 2,
      fetchImpl: async () => new Response(JSON.stringify({
        workerBuildId: mock.state.lastBuildId,
        publisherBuildId: mock.state.lastBuildId,
        rssspoolVersion: "1.1.0",
        compatibilityDate: "2026-01-01",
        doSchemaVersion: 1,
        targetSchemaVersion: 1,
        r2Format: 2,
        schemaCompatible: true,
      }), { status: 200 }),
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /クラウドの RssSpool（v1\.1\.0）がローカル/);
    assert.match(out.text(), /compatibility_date（2026-01-01）がローカルビルド/);
    assert.match(out.text(), /不可逆な Durable Object SQLite スキーマ移行（v1 -> v2）/);
    assert.match(out.text(), /--allow-schema-upgrade/);
    assert.equal(mock.state.calls.filter((c) => c.args[0] === "deploy").length, deployCountBefore);
    assert.equal(await readFile(join(projectDir, "package.json"), "utf8"), legacyPkg);
  }

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: async () => new Response(JSON.stringify({
        workerBuildId: mock.state.lastBuildId,
        publisherBuildId: mock.state.lastBuildId,
        rssspoolVersion: "9.9.9",
        compatibilityDate: workerCompatibilityDate,
        doSchemaVersion: 1,
        targetSchemaVersion: 1,
        r2Format: 2,
        schemaCompatible: true,
      }), { status: 200 }),
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /newer RssSpool version \(v9\.9\.9\)/);
  }

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      fetchImpl: async () => new Response(JSON.stringify({
        workerBuildId: mock.state.lastBuildId,
        publisherBuildId: mock.state.lastBuildId,
      }), { status: 200 }),
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /legacy v1\.0\.0/);
  }

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["deploy", "--domain", "podcast.example.com", "--yes"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      targetSchemaVersion: 2,
      fetchImpl: async () => new Response(JSON.stringify({
        workerBuildId: mock.state.lastBuildId,
        publisherBuildId: mock.state.lastBuildId,
        rssspoolVersion: "1.1.0",
        compatibilityDate: "2026-01-01",
        doSchemaVersion: 1,
        targetSchemaVersion: 1,
        r2Format: 2,
        schemaCompatible: true,
      }), { status: 200 }),
    });
    assert.equal(code, 1);
    assert.doesNotMatch(out.text(), /Redeploy with "npm run upgrade" to apply/);
    assert.doesNotMatch(out.text(), /Next upgrade includes an irreversible/);
  }
});

test("checkLatestRssSpoolVersion と doctor は非致命・抑止可能な更新通知を行い、他コマンドからは通信しない", async (t) => {
  const pkgVersion = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")).version;

  {
    const result = await checkLatestRssSpoolVersion({
      currentVersion: "1.2.0",
      fetchImpl: async (url, init) => {
        assert.equal(url, "https://registry.npmjs.org/rssspool/latest");
        assert.equal(init.method, "GET");
        assert.equal(init.redirect, "manual");
        assert.ok(init.signal);
        return new Response(JSON.stringify({ version: "1.2.3" }), { status: 200 });
      },
    });
    assert.deepEqual(result, { status: "update_available", latest: "1.2.3", updateType: "patch" });
  }

  {
    const result = await checkLatestRssSpoolVersion({
      currentVersion: "1.2.0",
      fetchImpl: async () => new Response(JSON.stringify({ version: "1.3.0" }), { status: 200 }),
    });
    assert.deepEqual(result, { status: "update_available", latest: "1.3.0", updateType: "minor" });
  }

  {
    const result = await checkLatestRssSpoolVersion({
      currentVersion: "1.2.0",
      fetchImpl: async () => new Response(JSON.stringify({ version: "2.0.0" }), { status: 200 }),
    });
    assert.deepEqual(result, { status: "update_available", latest: "2.0.0", updateType: "major" });
  }

  for (const ignored of ["1.2.0", "1.1.0", "2.0.0-beta.1"]) {
    const result = await checkLatestRssSpoolVersion({
      currentVersion: "1.2.0",
      fetchImpl: async () => new Response(JSON.stringify({ version: ignored }), { status: 200 }),
    });
    assert.equal(result.status, "up_to_date", ignored);
  }

  for (const [factory, expectCancel] of [
    [() => ({ status: 302, type: "default" }), true],
    [() => ({ status: 500, type: "default" }), true],
    [() => new Response("not-json", { status: 200 }), false],
    [() => new Response(JSON.stringify({ version: "not-a-semver" }), { status: 200 }), false],
    [() => Promise.reject(new Error("network down")), false],
  ]) {
    let cancelled = false;
    const result = await checkLatestRssSpoolVersion({
      currentVersion: "1.2.0",
      fetchImpl: async () => {
        const res = await factory();
        if (expectCancel) {
          return {
            ...res,
            body: {
              cancel: async () => {
                cancelled = true;
              },
            },
          };
        }
        return res;
      },
    });
    assert.equal(result.status, "unavailable");
    assert.equal(cancelled, expectCancel);
  }

  {
    let cancelled = false;
    const result = await checkLatestRssSpoolVersion({
      currentVersion: "1.2.0",
      fetchImpl: async () => ({
        status: 302,
        type: "opaqueredirect",
        body: { cancel: async () => { cancelled = true; } },
      }),
    });
    assert.equal(result.status, "unavailable");
    assert.equal(result.reason, "redirect");
    assert.equal(cancelled, true);
  }

  {
    const { origin } = await startTestServer(t, () => {});
    const result = await checkLatestRssSpoolVersion({
      currentVersion: "1.2.0",
      registryUrl: `${origin}/latest`,
      timeoutMs: 50,
    });
    assert.equal(result.status, "unavailable");
  }

  {
    let calls = 0;
    const countedFetch = async () => {
      calls++;
      return new Response(JSON.stringify({ version: "1.9.0" }), { status: 200 });
    };
    for (const opts of [
      { disabled: true },
      { env: { CI: "1" } },
      { env: { RSSSPOOL_NO_UPDATE_CHECK: "1" } },
      { env: { RSSSPOOL_NO_UPDATE_CHECK: "true" } },
      { env: { NO_UPDATE_NOTIFIER: "YES" } },
    ]) {
      const result = await checkLatestRssSpoolVersion({ currentVersion: "1.2.0", fetchImpl: countedFetch, ...opts });
      assert.equal(result.status, "skipped");
    }
    assert.equal(calls, 0);

    const enabled = await checkLatestRssSpoolVersion({
      currentVersion: "1.2.0",
      env: { RSSSPOOL_NO_UPDATE_CHECK: "0" },
      fetchImpl: countedFetch,
    });
    assert.equal(enabled.status, "update_available");
    assert.equal(calls, 1);
  }

  const { projectDir, secretDir } = await setupProject(t);
  const env = {
    CLOUDFLARE_API_TOKEN: "cf-secret-api-token-update-check",
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
  };
  const mock = createMockCloudflare();

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      registryFetchImpl: async () => new Response(JSON.stringify({ version: "1.9.0" }), { status: 200 }),
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), new RegExp(`current v${pkgVersion.replaceAll(".", "\\.")} -> latest v1\\.9\\.0`));
    assert.match(out.text(), /npm install rssspool@latest && npx rssspool upgrade/);
  }

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--domain", "podcast.example.com", "--lang", "ja"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      registryFetchImpl: async () => new Response(JSON.stringify({ version: "2.0.0" }), { status: 200 }),
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /新しいメジャーバージョン/);
    assert.match(out.text(), /CHANGELOG_ja\.md/);
  }

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      registryFetchImpl: async () => {
        throw new Error("offline");
      },
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /Latest npm version check/);
  }

  {
    let registryCalls = 0;
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--domain", "podcast.example.com", "--no-update-check"], {
      cwd: projectDir,
      env,
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: mock.runner,
      registryFetchImpl: async () => {
        registryCalls++;
        return new Response(JSON.stringify({ version: "9.9.9" }), { status: 200 });
      },
    });
    assert.equal(code, 0, err.text());
    assert.equal(registryCalls, 0);
  }

  {
    await writeFile(join(projectDir, ".gitignore"), "node_modules/\n", "utf8");
    const unauthMock = createMockCloudflare({ authenticated: false });
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env: { RSSSPOOL_SECRET_DIR: secretDir },
      stdout: out.stream,
      stderr: err.stream,
      cfRunner: unauthMock.runner,
      registryFetchImpl: async () => new Response(JSON.stringify({ version: "1.9.0" }), { status: 200 }),
    });
    assert.notEqual(code, 0);
    assert.match(out.text(), /Node\.js v/);
    assert.match(out.text(), /Project scaffolding has available updates/);
    assert.match(out.text(), /latest v1\.9\.0/);
    assert.ok(!unauthMock.state.calls.some((c) => c.args[0] === "auth" && c.args[1] === "login"));
  }

  {
    const out = createCapture();
    const err = createCapture();
    const code = await runCli(["doctor", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env: { RSSSPOOL_SECRET_DIR: secretDir },
      stdout: out.stream,
      stderr: err.stream,
      registryFetchImpl: async () => new Response(JSON.stringify({ version: "1.9.0" }), { status: 200 }),
    });
    assert.notEqual(code, 0);
    assert.match(out.text(), /Node\.js v/);
    assert.match(out.text(), /Project scaffolding has available updates/);
    assert.match(out.text(), /latest v1\.9\.0/);
  }

  {
    let registryCalls = 0;
    const registryFetchImpl = async () => {
      registryCalls++;
      return new Response(JSON.stringify({ version: "9.9.9" }), { status: 200 });
    };
    const { origin } = await startTestServer(t, (_, response) => {
      response.statusCode = 200;
      response.end(`<rss version="2.0"><channel><title>S</title><item><guid>g1</guid><title>T</title><pubDate>Thu, 01 Jan 2026 00:00:00 GMT</pubDate><enclosure url="https://example.org/1.mp3"/></item></channel></rss>`);
    });
    await writeFile(join(projectDir, "rssspool.feed.json"), JSON.stringify({ rssUrl: `${origin}/feed.xml` }));

    const previewCode = await runCli(["preview"], {
      cwd: projectDir,
      env,
      stdout: createCapture().stream,
      stderr: createCapture().stream,
      registryFetchImpl,
    });
    assert.equal(previewCode, 0);

    await runCli(["sync"], {
      cwd: projectDir,
      env,
      stdout: createCapture().stream,
      stderr: createCapture().stream,
      registryFetchImpl,
    });

    const upgradeCode = await runCli(["upgrade", "--dry-run"], {
      cwd: projectDir,
      env,
      stdout: createCapture().stream,
      stderr: createCapture().stream,
      cfRunner: mock.runner,
      registryFetchImpl,
    });
    assert.equal(upgradeCode, 0);

    const deployCode = await runCli(["deploy", "--dry-run", "--domain", "podcast.example.com"], {
      cwd: projectDir,
      env,
      stdout: createCapture().stream,
      stderr: createCapture().stream,
      cfRunner: mock.runner,
      registryFetchImpl,
    });
    assert.equal(deployCode, 0);
    assert.equal(registryCalls, 0);
  }
});

test("upgrade と doctor は既存の allowScripts・overrides・不正型フィールドを尊重し、未設定分のみ非破壊同期する", async (t) => {
  const { projectDir, secretDir } = await setupProject(t);
  const env = {
    CLOUDFLARE_API_TOKEN: "cf_token_npm_defaults_test_1234567890",
    CLOUDFLARE_ACCOUNT_ID: "acc-1",
    RSSSPOOL_SECRET_DIR: secretDir,
    LANG: "en_US.UTF-8",
  };
  const mock = createMockCloudflare();

  {
    const pkg = JSON.parse(await readFile(join(projectDir, "package.json"), "utf8"));
    pkg.allowScripts = { "esbuild@0.28.2": true, customPkg: true };
    delete pkg.overrides;
    await writeFile(join(projectDir, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`, "utf8");

    const doctorOut = createCapture();
    const doctorErr = createCapture();
    const doctorCode = await runCli(["doctor", "--domain", "podcast.example.com", "--no-update-check"], {
      cwd: projectDir,
      env,
      stdout: doctorOut.stream,
      stderr: doctorErr.stream,
      cfRunner: mock.runner,
    });
    assert.equal(doctorCode, 0, doctorErr.text());
    assert.match(doctorOut.text(), /allowScripts: workerd/);
    assert.doesNotMatch(doctorOut.text(), /allowScripts:.*esbuild/);
    assert.match(doctorOut.text(), /overrides: miniflare > ws@>=8\.0\.0 <=8\.23\.3/);

    const upgradeOut = createCapture();
    const upgradeErr = createCapture();
    const upgradeCode = await runCli(["upgrade", "--skip-deploy", "--lang", "ja"], {
      cwd: projectDir,
      env,
      stdout: upgradeOut.stream,
      stderr: upgradeErr.stream,
      cfRunner: mock.runner,
    });
    assert.equal(upgradeCode, 0, upgradeErr.text());
    assert.match(upgradeOut.text(), /allowScripts を追加 \(workerd\)/);
    assert.match(upgradeOut.text(), /overrides を追加 \(miniflare > ws@>=8\.0\.0 <=8\.23\.3\)/);
    assert.match(upgradeOut.text(), /node_modules と package-lock\.json へ反映するには "npm install"/);

    const updatedPkg = JSON.parse(await readFile(join(projectDir, "package.json"), "utf8"));
    assert.deepEqual(updatedPkg.allowScripts, {
      "esbuild@0.28.2": true,
      customPkg: true,
      workerd: false,
    });
    assert.deepEqual(updatedPkg.overrides, {
      miniflare: {
        "ws@>=8.0.0 <=8.23.3": "^8.23.4",
      },
    });
  }

  {
    const pkg = JSON.parse(await readFile(join(projectDir, "package.json"), "utf8"));
    pkg.allowScripts = { esbuild: true, "workerd@1.20261217.1": true };
    pkg.overrides = { ws: "^8.23.4" };
    const before = `${JSON.stringify(pkg, null, 2)}\n`;
    await writeFile(join(projectDir, "package.json"), before, "utf8");

    const upgradeOut = createCapture();
    const upgradeErr = createCapture();
    const upgradeCode = await runCli(["upgrade", "--skip-deploy"], {
      cwd: projectDir,
      env,
      stdout: upgradeOut.stream,
      stderr: upgradeErr.stream,
      cfRunner: mock.runner,
    });
    assert.equal(upgradeCode, 0, upgradeErr.text());
    assert.match(upgradeOut.text(), /already up to date/);
    assert.doesNotMatch(upgradeOut.text(), /Run "npm install" to apply/);
    assert.equal(await readFile(join(projectDir, "package.json"), "utf8"), before);
  }

  {
    const pkg = JSON.parse(await readFile(join(projectDir, "package.json"), "utf8"));
    pkg.allowScripts = ["not-an-object"];
    pkg.overrides = { miniflare: "5.20261217.1" };
    const before = `${JSON.stringify(pkg, null, 2)}\n`;
    await writeFile(join(projectDir, "package.json"), before, "utf8");

    const upgradeOut = createCapture();
    const upgradeErr = createCapture();
    const upgradeCode = await runCli(["upgrade", "--skip-deploy"], {
      cwd: projectDir,
      env,
      stdout: upgradeOut.stream,
      stderr: upgradeErr.stream,
      cfRunner: mock.runner,
    });
    assert.equal(upgradeCode, 0, upgradeErr.text());
    assert.equal(await readFile(join(projectDir, "package.json"), "utf8"), before);
  }

  {
    const pkg = JSON.parse(await readFile(join(projectDir, "package.json"), "utf8"));
    delete pkg.overrides;
    await writeFile(join(projectDir, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`, "utf8");

    let installedVersion = "1.5.0";
    const compatMock = createMockCloudflare({
      rawOverrides: {
        "--version": () => ({ code: 0, stdout: `${installedVersion}\n`, stderr: "" }),
      },
    });
    const tty = createTtyPair([]);
    const err = createCapture();
    const code = await runCli(["upgrade", "--skip-deploy", "--yes"], {
      cwd: projectDir,
      env,
      stdin: tty.stdin,
      stdout: tty.stdout,
      stderr: err.stream,
      cfRunner: compatMock.runner,
      npmRunner: async () => {
        installedVersion = "1.4.2";
      },
    });
    assert.equal(code, 0, err.text());
    assert.doesNotMatch(tty.text(), /Run "npm install" to apply the updated package\.json overrides/);
  }
});
