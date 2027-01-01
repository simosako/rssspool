import test from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { runCli } from "../src/commands.js";
import {
  deriveResourceNames,
  readDeployState,
  readLocalPublishSecret,
  validateHostname,
} from "../src/deploy.js";
import { buildWorkerBundle, loadValidatedProjectInputs } from "../src/worker-build.js";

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

function createTtyPair(answers) {
  const stdin = Object.assign(Readable.from(answers.map((line) => `${line}\n`)), { isTTY: true });
  let out = "";
  const stdout = Object.assign(
    new Writable({
      write(chunk, _, callback) {
        out += chunk.toString();
        callback();
      },
    }),
    { isTTY: true }
  );
  return { stdin, stdout, text: () => out };
}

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
    calls: [],
    lastBuildConfig: null,
    lastBuildFiles: null,
    lastSecretsPayload: null,
  };

  async function runner(args, options = {}) {
    state.calls.push({ args: [...args], cwd: options.cwd, env: options.env });
    const key = args.slice(0, 3).join(" ");

    for (const [pattern, errSpec] of Object.entries(state.errors)) {
      if (args.join(" ").startsWith(pattern)) {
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
      state.lastBuildConfig = workerConfig;
      state.lastBuildFiles = {
        siteConfig: JSON.parse(await readFile(join(bundleDir, "site-config.json"), "utf8")),
        customCss: await readFile(join(bundleDir, "custom.css"), "utf8"),
        indexJsSize: (await stat(join(bundleDir, "index.js"))).size,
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
        const workerId = state.workers.get(workerConfig.name)?.id ?? `worker-id-${workerConfig.name}`;
        state.workers.set(workerConfig.name, { id: workerId, name: workerConfig.name });
        const domain = workerConfig.domains[0];
        if (!state.dnsRecords.some((r) => r.name === domain)) {
          state.dnsRecords.push({
            id: `dns-${domain}`,
            type: "AAAA",
            name: domain,
            content: "100::",
            proxied: true,
            meta: { origin_worker_id: workerId },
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
      return { code: 0, stdout: "", stderr: "Triggers dry-run ok\n" };
    }
    throw new Error(`Unexpected cf command in mock: ${key} (${args.join(" ")})`);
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

test("buildWorkerBundle は node_modules を書き換えずに設定と CSS をデータモジュールとしてビルドする", async (t) => {
  const { projectDir } = await setupProject(t, {
    rss: "https://feeds.example.com/show.xml",
    config: { title: "My Show", accentColor: "#245abc", episodesPerPage: 10 },
    css: "h1 { color: navy; }\n",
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
    assert.deepEqual(workerConfig.env.RSS_URL, { type: "text", value: "https://feeds.example.com/show.xml" });
    assert.deepEqual(
      JSON.parse(await readFile(join(bundle.bundleDir, "site-config.json"), "utf8")),
      { title: "My Show", accentColor: "#245abc", episodesPerPage: 10 }
    );
    assert.equal(await readFile(join(bundle.bundleDir, "custom.css"), "utf8"), "h1 { color: navy; }\n");
    const indexJs = await readFile(join(bundle.bundleDir, "index.js"), "utf8");
    assert.match(indexJs, /cloudflare:workers/);
    assert.match(indexJs, /\.\/site-config\.json/);
    assert.match(indexJs, /\.\/custom\.css/);
  } finally {
    await bundle.cleanup();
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
      fetchImpl: async (url, init) => {
        requests.push({ url, init });
        return new Response("公開しました。", { status: 200 });
      },
    });
    assert.equal(code, 0, err.text());
    assert.equal(mock.state.buckets.size, 1);
    assert.equal(mock.state.workers.size, 1);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, "https://show.podcast.test/publish");
    assert.equal(requests[0].init.redirect, "manual");
    const deployedState = await readDeployState(projectDir);
    assert.equal(deployedState.status, "valid");
    assert.equal(deployedState.state.hostname, "show.podcast.test");
    assert.equal(deployedState.state.accountId, "acc-2");
    assert.equal(deployedState.state.stage, "complete");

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
    assert.equal(partialState.state.workerDeployed, false);
    assert.equal(partialState.state.secretRegistered, false);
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
      fetchImpl: async () => new Response("公開しました。", { status: 200 }),
    });
    assert.equal(code, 0, err.text());
    assert.match(out.text(), /Publication complete: https:\/\/podcast\.example\.com\//);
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
      fetchImpl: async (_, init) => {
        assert.equal(init.headers.authorization, `Bearer ${firstToken}`);
        return new Response("公開しました。", { status: 200 });
      },
    });
    assert.equal(code, 0, err.text());
    const deployCall = mock.state.calls.filter((c) => c.args[0] === "deploy")[deployCallsBefore];
    assert.ok(!deployCall.args.includes("--secrets-file"));
    assert.equal(mock.state.lastBuildFiles.customCss, "body { color: #222; }\n");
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
      fetchImpl: async (_, init) => {
        const nextToken = await readLocalPublishSecret(stateAfterFirst.state, env);
        assert.notEqual(nextToken, firstToken);
        assert.equal(init.headers.authorization, `Bearer ${nextToken}`);
        return new Response("公開しました。", { status: 200 });
      },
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
      fetchImpl: async () => new Response("公開しました。", { status: 200 }),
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
    const code = await runCli(["sync"], {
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
      fetchImpl: async () => new Response("公開しました。", { status: 200 }),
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

test("環境入力の RSSSPOOL_PUBLISH_TOKEN はローカル保存せず一時ファイル経由で登録し、EOF 中止とローカル cf 解決も機能する", async (t) => {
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
      fetchImpl: async (_, init) => {
        assert.equal(init.headers.authorization, `Bearer ${envSecret}`);
        return new Response("公開しました。", { status: 200 });
      },
    });
    assert.equal(code, 0, err.text());
    assert.equal(mock.state.lastSecretsPayload.PUBLISH_TOKEN, envSecret);
    assert.ok(!out.text().includes(envSecret));
    assert.ok(!err.text().includes(envSecret));
    const entries = await readdir(projectDir);
    assert.ok(!entries.some((e) => e.startsWith(".rssspool-secrets-")));
    assert.ok(!entries.some((e) => e.startsWith(".rssspool-build-")));
    let secretDirExists = true;
    try {
      await readdir(secretDir);
    } catch (error) {
      if (error.code === "ENOENT") secretDirExists = false;
      else throw error;
    }
    assert.equal(secretDirExists, false);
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
