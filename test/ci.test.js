import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  ciDependabotRelativePath,
  ciGitignoreLines,
  ciWorkflowRelativePath,
  computeGitignoreUpdate,
  renderDependabotConfig,
  renderGitHubWorkflow,
  runCiInit,
  validateCiProvider,
} from "../src/ci.js";
import { projectGitignoreLines } from "../src/commands.js";
import { createCapture } from "./helpers.js";

const execFileAsync = promisify(execFile);

async function createSampleProject(cwd, { withState = null, gitignore = `${projectGitignoreLines.join("\n")}\n` } = {}) {
  await writeFile(join(cwd, "package.json"), JSON.stringify({ name: "my-show", private: true }, null, 2) + "\n", "utf8");
  await writeFile(join(cwd, "rssspool.feed.json"), JSON.stringify({ rssUrl: "https://example.com/feed.xml" }, null, 2) + "\n", "utf8");
  await writeFile(join(cwd, "rssspool.json"), "{}\n", "utf8");
  await writeFile(join(cwd, "custom.css"), "\n", "utf8");
  if (gitignore !== null) {
    await writeFile(join(cwd, ".gitignore"), gitignore, "utf8");
  }
  if (withState !== null) {
    await mkdir(join(cwd, ".rssspool-state"), { recursive: true });
    const raw = typeof withState === "string" ? withState : `${JSON.stringify(withState, null, 2)}\n`;
    await writeFile(join(cwd, ".rssspool-state", "deploy.json"), raw, "utf8");
  }
}

function validState(overrides = {}) {
  return {
    schemaVersion: 1,
    projectId: "11111111-2222-4333-8444-555555555555",
    accountId: "0123456789abcdef0123456789abcdef",
    accountName: "Test Account",
    zoneId: "zone-1",
    zoneName: "example.com",
    hostname: "podcast.example.com",
    workerName: "rssspool-podcast-example-com-12345678",
    bucketName: "rssspool-podcast-example-com-12345678",
    stage: "completed",
    ...overrides,
  };
}

test("renderGitHubWorkflow は最小権限・Private Repo 必須・安全な入力受け渡しを満たす", () => {
  const workflow = renderGitHubWorkflow({
    domain: "Podcast.Example.COM",
    accountId: "0123456789abcdef0123456789abcdef",
  });

  assert.match(workflow, /^permissions:\n  contents: read$/m);
  assert.match(workflow, /^concurrency:\n  group: rssspool-deploy\n  cancel-in-progress: false$/m);
  assert.match(workflow, /^  RSSSPOOL_DOMAIN: "podcast\.example\.com"$/m);
  assert.match(workflow, /^  CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef"$/m);

  const privateGuardIdx = workflow.indexOf("github.event.repository.private != true");
  const checkoutIdx = workflow.indexOf("actions/checkout@v4");
  const secretsIdx = workflow.indexOf("secrets.CLOUDFLARE_API_TOKEN");
  assert.ok(privateGuardIdx > 0);
  assert.ok(checkoutIdx > privateGuardIdx);
  assert.ok(secretsIdx > checkoutIdx);

  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /actions\/setup-node@v4/);
  assert.match(workflow, /node-version: "24"/);
  assert.match(workflow, /cache: npm/);
  assert.match(workflow, /run: npm ci/);

  const prStepStart = workflow.indexOf("- name: Verify pull request");
  const runOpStart = workflow.indexOf("- name: Run RssSpool operation");
  const prSection = workflow.slice(prStepStart, runOpStart);
  assert.match(prSection, /github\.event_name == 'pull_request'/);
  assert.match(prSection, /npm run preview/);
  assert.match(prSection, /npm run deploy -- --dry-run --domain "\$\{RSSSPOOL_DOMAIN:-preview\.example\.com\}"/);
  assert.ok(!prSection.includes("secrets."));

  const runOpSection = workflow.slice(runOpStart);
  const runBodyStart = runOpSection.indexOf("run: |");
  const runBody = runOpSection.slice(runBodyStart);
  assert.match(runOpSection, /RSSSPOOL_ACTION: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.action \|\| 'deploy' \}\}/);
  assert.match(runOpSection, /RSSSPOOL_ALLOW_SCHEMA_UPGRADE: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.allow_schema_upgrade \|\| false \}\}/);
  assert.match(runBody, /if \[ "\$RSSSPOOL_ACTION" != "sync" \] && \[ -z "\$\{CLOUDFLARE_API_TOKEN:-\}" \]/);
  assert.match(runBody, /if \[ "\$RSSSPOOL_ACTION" != "doctor" \] && \[ -z "\$\{RSSSPOOL_PUBLISH_TOKEN:-\}" \]/);
  assert.ok(!runBody.includes("${{"));
  assert.ok(!runBody.includes("github.event.inputs"));
  assert.match(runBody, /npm run deploy -- --domain "\$RSSSPOOL_DOMAIN" --yes --allow-schema-upgrade/);
  assert.match(runBody, /npm run deploy -- --domain "\$RSSSPOOL_DOMAIN" --yes\b/);
  assert.match(runBody, /npm run upgrade -- --domain "\$RSSSPOOL_DOMAIN" --yes --allow-schema-upgrade/);
  assert.match(runBody, /npm run sync -- --domain "\$RSSSPOOL_DOMAIN"/);
  assert.match(runBody, /npm run doctor -- --domain "\$RSSSPOOL_DOMAIN"/);

  const emptyWorkflow = renderGitHubWorkflow();
  assert.match(emptyWorkflow, /^  RSSSPOOL_DOMAIN: ""$/m);
  assert.match(emptyWorkflow, /^  CLOUDFLARE_ACCOUNT_ID: ""$/m);

  for (const badDomain of [
    'example.com"\n  FOO: bar',
    "https://podcast.example.com",
    "podcast.example.com; id",
    "$(whoami).example.com",
    "podcast example.com",
  ]) {
    assert.throws(() => renderGitHubWorkflow({ domain: badDomain }), /RSSSPOOL_DOMAIN/);
  }
  for (const badAccount of [
    'abc"\n  FOO: bar',
    "acc id",
    "acc:123",
    "$(id)",
    "a".repeat(65),
  ]) {
    assert.throws(() => renderGitHubWorkflow({ accountId: badAccount }), /CLOUDFLARE_ACCOUNT_ID/);
  }
  assert.throws(() => validateCiProvider("gitlab"), /github/);
  assert.equal(validateCiProvider("github"), "github");
});

test("renderDependabotConfig は rssspool と cf のグループ更新と github-actions 週次更新を含む", () => {
  const dependabot = renderDependabotConfig();
  assert.match(dependabot, /^version: 2$/m);
  assert.match(dependabot, /package-ecosystem: "npm"/);
  assert.match(dependabot, /rssspool-runtime:/);
  assert.match(dependabot, /- "rssspool"/);
  assert.match(dependabot, /- "cf"/);
  assert.match(dependabot, /package-ecosystem: "github-actions"/);
  assert.equal((dependabot.match(/interval: "weekly"/g) ?? []).length, 2);
});

test("computeGitignoreUpdate と一時 Git リポジトリでの git check-ignore 挙動", async (t) => {
  const initial = `${projectGitignoreLines.join("\n")}\n# custom entry\n*.bak\n`;
  const first = computeGitignoreUpdate(initial);
  assert.equal(first.changed, true);
  assert.deepEqual(first.addedLines, [...ciGitignoreLines]);
  assert.ok(first.nextContent.startsWith(initial));

  const second = computeGitignoreUpdate(first.nextContent);
  assert.equal(second.changed, false);
  assert.equal(second.nextContent, null);

  const overridden = `${first.nextContent}\n/.rssspool-*/\n`;
  const reapplied = computeGitignoreUpdate(overridden);
  assert.equal(reapplied.changed, true);
  assert.ok(reapplied.nextContent.endsWith(`${ciGitignoreLines.join("\n")}\n`));

  const wrongOrder = `${projectGitignoreLines.join("\n")}\n!/.rssspool-state/deploy.json\n!/.rssspool-state/\n/.rssspool-state/*\n`;
  assert.equal(computeGitignoreUpdate(wrongOrder).changed, true);

  const withoutTrailingNewline = "/.rssspool-*/";
  const appended = computeGitignoreUpdate(withoutTrailingNewline);
  assert.equal(appended.nextContent, `/.rssspool-*/\n${ciGitignoreLines.join("\n")}\n`);

  const empty = computeGitignoreUpdate("");
  assert.equal(empty.nextContent, `${ciGitignoreLines.join("\n")}\n`);

  const repoDir = await mkdtemp(join(tmpdir(), "rssspool-ci-gitignore-"));
  t.after(() => rm(repoDir, { recursive: true, force: true }));
  await createSampleProject(repoDir, { withState: validState(), gitignore: first.nextContent });
  await execFileAsync("git", ["init"], { cwd: repoDir });

  const isIgnored = async (relPath) => {
    try {
      await execFileAsync("git", ["check-ignore", "--quiet", "--no-index", relPath], { cwd: repoDir });
      return true;
    } catch (error) {
      if (error.code === 1) return false;
      throw error;
    }
  };

  assert.equal(await isIgnored(".rssspool-state/deploy.json"), false);
  assert.equal(await isIgnored(".github/workflows/rssspool.yml"), false);
  assert.equal(await isIgnored(".github/dependabot.yml"), false);
  assert.equal(await isIgnored(".rssspool-state/other.json"), true);
  assert.equal(await isIgnored(".rssspool-state/sub/file.txt"), true);
  assert.equal(await isIgnored(".rssspool-build-123/index.js"), true);
  assert.equal(await isIgnored(".rssspool-secrets-abc/token.json"), true);
  assert.equal(await isIgnored(".rssspool/episodes.csv"), true);
  assert.equal(await isIgnored(".dev.vars"), true);
  assert.equal(await isIgnored(".env"), true);
  assert.equal(await isIgnored("dist/index.html"), true);
  assert.equal(await isIgnored("node_modules/rssspool/package.json"), true);
});

test("runCiInit は deploy.json 転記・秘密非表示・--dry-run・既存保護・--force・シンボリックリンク拒否を守る", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "rssspool-ci-run-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const secretDir = join(root, "secrets");
  await mkdir(secretDir, { recursive: true });
  const state = validState();
  const secretValue = "publish-token-secret-should-never-print-987654";
  await writeFile(join(secretDir, `${state.projectId}.json`), JSON.stringify({
    schemaVersion: 1,
    projectId: state.projectId,
    publishToken: secretValue,
  }), "utf8");
  const env = { RSSSPOOL_SECRET_DIR: secretDir };

  const outsideDir = join(root, "not-a-project");
  await mkdir(outsideDir);
  await assert.rejects(
    () => runCiInit({ cwd: outsideDir, env, stdout: createCapture().stream, stderr: createCapture().stream }),
    (error) => error.code === "ci_project_missing_files"
  );

  const projectDir = join(root, "podcast");
  await mkdir(projectDir);
  await createSampleProject(projectDir, { withState: state });

  const dryOut = createCapture();
  const dryErr = createCapture();
  assert.equal(await runCiInit({ cwd: projectDir, env, dryRun: true, lang: "ja", stdout: dryOut.stream, stderr: dryErr.stream }), 0);
  assert.match(dryOut.text(), /ファイルは作成・変更されていません/);
  assert.match(dryOut.text(), /podcast\.example\.com/);
  await assert.rejects(() => readFile(join(projectDir, ciWorkflowRelativePath), "utf8"), { code: "ENOENT" });
  await assert.rejects(() => readFile(join(projectDir, ciDependabotRelativePath), "utf8"), { code: "ENOENT" });
  assert.ok(!(await readFile(join(projectDir, ".gitignore"), "utf8")).includes("deploy.json"));

  const applyOut = createCapture();
  const applyErr = createCapture();
  assert.equal(await runCiInit({ cwd: projectDir, env, lang: "en", stdout: applyOut.stream, stderr: applyErr.stream }), 0);
  assert.equal(applyErr.text(), "");
  assert.match(applyOut.text(), /CLOUDFLARE_API_TOKEN/);
  assert.match(applyOut.text(), /RSSSPOOL_PUBLISH_TOKEN/);
  assert.match(applyOut.text(), /gh secret set/);
  assert.ok(applyOut.text().includes(join(secretDir, `${state.projectId}.json`)));
  assert.ok(!applyOut.text().includes(secretValue));

  const workflow = await readFile(join(projectDir, ciWorkflowRelativePath), "utf8");
  assert.match(workflow, /RSSSPOOL_DOMAIN: "podcast\.example\.com"/);
  assert.match(workflow, /CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef"/);
  const gitignoreAfter = await readFile(join(projectDir, ".gitignore"), "utf8");
  assert.ok(gitignoreAfter.includes("!/.rssspool-state/deploy.json"));

  const customWorkflow = "name: Custom\n";
  await writeFile(join(projectDir, ciWorkflowRelativePath), customWorkflow, "utf8");
  const conflictOut = createCapture();
  const conflictErr = createCapture();
  assert.equal(await runCiInit({ cwd: projectDir, env, lang: "ja", stdout: conflictOut.stream, stderr: conflictErr.stream }), 1);
  assert.match(conflictErr.text(), /--force/);
  assert.equal(await readFile(join(projectDir, ciWorkflowRelativePath), "utf8"), customWorkflow);
  assert.equal(await readFile(join(projectDir, ".gitignore"), "utf8"), gitignoreAfter);

  const conflictDryOut = createCapture();
  const conflictDryErr = createCapture();
  assert.equal(await runCiInit({ cwd: projectDir, env, dryRun: true, lang: "en", stdout: conflictDryOut.stream, stderr: conflictDryErr.stream }), 0);
  assert.match(conflictDryOut.text(), /--force/);
  assert.equal(await readFile(join(projectDir, ciWorkflowRelativePath), "utf8"), customWorkflow);

  const forceOut = createCapture();
  const forceErr = createCapture();
  assert.equal(await runCiInit({ cwd: projectDir, env, force: true, lang: "ja", stdout: forceOut.stream, stderr: forceErr.stream }), 0);
  assert.match(forceOut.text(), /PRIVATE|プライベート/);
  assert.ok(!forceOut.text().includes(secretValue));
  assert.notEqual(await readFile(join(projectDir, ciWorkflowRelativePath), "utf8"), customWorkflow);
  assert.equal(await readFile(join(projectDir, ".gitignore"), "utf8"), gitignoreAfter);

  const incompleteDir = join(root, "incomplete");
  await mkdir(incompleteDir);
  await createSampleProject(incompleteDir, { withState: "{invalid-json" });
  const incompleteOut = createCapture();
  assert.equal(await runCiInit({ cwd: incompleteDir, env, lang: "ja", stdout: incompleteOut.stream, stderr: createCapture().stream }), 0);
  assert.match(incompleteOut.text(), /不完全/);
  const incompleteWorkflow = await readFile(join(incompleteDir, ciWorkflowRelativePath), "utf8");
  assert.match(incompleteWorkflow, /RSSSPOOL_DOMAIN: ""/);
  assert.match(incompleteWorkflow, /CLOUDFLARE_ACCOUNT_ID: ""/);

  const symlinkDir = join(root, "symlink-test");
  await mkdir(symlinkDir);
  await createSampleProject(symlinkDir);
  const externalFile = join(root, "outside.yml");
  await writeFile(externalFile, "keep\n", "utf8");
  await mkdir(join(symlinkDir, ".github", "workflows"), { recursive: true });
  await symlink(externalFile, join(symlinkDir, ciWorkflowRelativePath));
  await assert.rejects(
    () => runCiInit({ cwd: symlinkDir, env, force: true, stdout: createCapture().stream, stderr: createCapture().stream }),
    (error) => error.code === "ci_symlink_target"
  );
  assert.equal(await readFile(externalFile, "utf8"), "keep\n");

  const symlinkParentDir = join(root, "symlink-parent");
  await mkdir(symlinkParentDir);
  await createSampleProject(symlinkParentDir);
  const externalDir = join(root, "ext-github");
  await mkdir(externalDir);
  await symlink(externalDir, join(symlinkParentDir, ".github"));
  await assert.rejects(
    () => runCiInit({ cwd: symlinkParentDir, env, stdout: createCapture().stream, stderr: createCapture().stream }),
    (error) => error.code === "ci_symlink_target"
  );
});
