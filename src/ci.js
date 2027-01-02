import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { getSecretStoreDir, readDeployState, validateHostname } from "./deploy.js";
import { AppError, cliText, defaultLanguage } from "./i18n.js";

export const ciWorkflowRelativePath = ".github/workflows/rssspool.yml";
export const ciDependabotRelativePath = ".github/dependabot.yml";
export const ciGitignoreLines = Object.freeze([
  "!/.rssspool-state/",
  "/.rssspool-state/*",
  "!/.rssspool-state/deploy.json",
]);
export const supportedCiProviders = Object.freeze(["github"]);

const projectRequiredFiles = Object.freeze([
  "package.json",
  "rssspool.feed.json",
  "rssspool.json",
]);
const safeAccountIdPattern = /^[A-Za-z0-9_-]{1,64}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const stateResetPattern = /^\/?\.rssspool-(?:\*\/?|\*|state\/?)$/;
const stateFileReignorePattern = /^\/?\.rssspool-state\/(?:\*|deploy\.json)$/;

export function validateCiProvider(value) {
  if (typeof value !== "string" || !supportedCiProviders.includes(value)) {
    throw new AppError("init_invalid_ci", { allowed: supportedCiProviders.join(", ") });
  }
  return value;
}

function validateWorkflowEnvValues({ domain = "", accountId = "" } = {}) {
  let safeDomain = "";
  if (domain !== "") {
    try {
      safeDomain = validateHostname(domain);
    } catch {
      throw new AppError("ci_invalid_workflow_value", { field: "RSSSPOOL_DOMAIN" });
    }
  }
  let safeAccountId = "";
  if (accountId !== "") {
    if (typeof accountId !== "string" || !safeAccountIdPattern.test(accountId)) {
      throw new AppError("ci_invalid_workflow_value", { field: "CLOUDFLARE_ACCOUNT_ID" });
    }
    safeAccountId = accountId;
  }
  return { domain: safeDomain, accountId: safeAccountId };
}

export function renderGitHubWorkflow({ domain = "", accountId = "" } = {}) {
  const validated = validateWorkflowEnvValues({ domain, accountId });
  const encodedDomain = JSON.stringify(validated.domain);
  const encodedAccountId = JSON.stringify(validated.accountId);
  return [
    "name: RssSpool",
    "",
    "on:",
    "  push:",
    "    branches:",
    "      - main",
    "    paths:",
    "      - rssspool.feed.json",
    "      - rssspool.json",
    "      - custom.css",
    "      - redirects.txt",
    "      - package.json",
    "      - package-lock.json",
    "      - .rssspool-state/deploy.json",
    "      - .github/workflows/rssspool.yml",
    "  pull_request:",
    "    branches:",
    "      - main",
    "    paths:",
    "      - rssspool.feed.json",
    "      - rssspool.json",
    "      - custom.css",
    "      - redirects.txt",
    "      - package.json",
    "      - package-lock.json",
    "      - .rssspool-state/deploy.json",
    "      - .github/workflows/rssspool.yml",
    "  workflow_dispatch:",
    "    inputs:",
    "      action:",
    "        description: Operation to run",
    "        type: choice",
    "        required: true",
    "        default: deploy",
    "        options:",
    "          - deploy",
    "          - upgrade",
    "          - sync",
    "          - doctor",
    "      allow_schema_upgrade:",
    "        description: Allow irreversible Durable Object SQLite schema upgrade",
    "        type: boolean",
    "        required: false",
    "        default: false",
    "",
    "permissions:",
    "  contents: read",
    "",
    "concurrency:",
    "  group: rssspool-deploy",
    "  cancel-in-progress: false",
    "",
    "env:",
    `  RSSSPOOL_DOMAIN: ${encodedDomain}`,
    `  CLOUDFLARE_ACCOUNT_ID: ${encodedAccountId}`,
    "",
    "jobs:",
    "  rssspool:",
    "    runs-on: ubuntu-latest",
    "    timeout-minutes: 20",
    "    steps:",
    "      - name: Require private repository",
    "        if: ${{ github.event.repository.private != true }}",
    "        run: |",
    '          echo "::error::RssSpool GitHub Actions workflow requires a private repository because .rssspool-state/deploy.json contains deployment identifiers."',
    "          exit 1",
    "",
    "      - name: Checkout repository",
    "        uses: actions/checkout@v4",
    "        with:",
    "          persist-credentials: false",
    "",
    "      - name: Setup Node.js",
    "        uses: actions/setup-node@v4",
    "        with:",
    '          node-version: "24"',
    "          cache: npm",
    "",
    "      - name: Install dependencies",
    "        run: npm ci",
    "",
    "      - name: Verify pull request",
    "        if: ${{ github.event_name == 'pull_request' }}",
    "        run: |",
    "          npm run preview",
    '          npm run deploy -- --dry-run --domain "${RSSSPOOL_DOMAIN:-preview.example.com}"',
    "",
    "      - name: Run RssSpool operation",
    "        if: ${{ github.event_name == 'push' || github.event_name == 'workflow_dispatch' }}",
    "        env:",
    "          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}",
    "          RSSSPOOL_PUBLISH_TOKEN: ${{ secrets.RSSSPOOL_PUBLISH_TOKEN }}",
    "          RSSSPOOL_ACTION: ${{ github.event_name == 'workflow_dispatch' && inputs.action || 'deploy' }}",
    "          RSSSPOOL_ALLOW_SCHEMA_UPGRADE: ${{ github.event_name == 'workflow_dispatch' && inputs.allow_schema_upgrade || false }}",
    "        run: |",
    '          if [ -z "$RSSSPOOL_DOMAIN" ] || [ -z "$CLOUDFLARE_ACCOUNT_ID" ]; then',
    `            echo "::error::RSSSPOOL_DOMAIN and CLOUDFLARE_ACCOUNT_ID are not set. Complete the first local deploy and re-run 'npx rssspool ci init --force'."`,
    "            exit 1",
    "          fi",
    '          missing=""',
    '          if [ "$RSSSPOOL_ACTION" != "sync" ] && [ -z "${CLOUDFLARE_API_TOKEN:-}" ]; then',
    '            missing="${missing} CLOUDFLARE_API_TOKEN"',
    "          fi",
    '          if [ "$RSSSPOOL_ACTION" != "doctor" ] && [ -z "${RSSSPOOL_PUBLISH_TOKEN:-}" ]; then',
    '            missing="${missing} RSSSPOOL_PUBLISH_TOKEN"',
    "          fi",
    '          if [ -n "$missing" ]; then',
    '            echo "::error::Missing required GitHub Actions secret(s):${missing}"',
    "            exit 1",
    "          fi",
    '          case "$RSSSPOOL_ACTION" in',
    "            deploy)",
    "              npm run preview",
    '              if [ "$RSSSPOOL_ALLOW_SCHEMA_UPGRADE" = "true" ]; then',
    '                npm run deploy -- --domain "$RSSSPOOL_DOMAIN" --yes --allow-schema-upgrade',
    "              else",
    '                npm run deploy -- --domain "$RSSSPOOL_DOMAIN" --yes',
    "              fi",
    "              ;;",
    "            upgrade)",
    '              if [ "$RSSSPOOL_ALLOW_SCHEMA_UPGRADE" = "true" ]; then',
    '                npm run upgrade -- --domain "$RSSSPOOL_DOMAIN" --yes --allow-schema-upgrade',
    "              else",
    '                npm run upgrade -- --domain "$RSSSPOOL_DOMAIN" --yes',
    "              fi",
    "              ;;",
    "            sync)",
    '              npm run sync -- --domain "$RSSSPOOL_DOMAIN"',
    "              ;;",
    "            doctor)",
    '              npm run doctor -- --domain "$RSSSPOOL_DOMAIN"',
    "              ;;",
    "            *)",
    '              echo "::error::Unsupported action: ${RSSSPOOL_ACTION}"',
    "              exit 1",
    "              ;;",
    "          esac",
    "",
  ].join("\n");
}

export function renderDependabotConfig() {
  return [
    "version: 2",
    "updates:",
    '  - package-ecosystem: "npm"',
    '    directory: "/"',
    "    schedule:",
    '      interval: "weekly"',
    "    groups:",
    "      rssspool-runtime:",
    "        patterns:",
    '          - "rssspool"',
    '          - "cf"',
    '  - package-ecosystem: "github-actions"',
    '    directory: "/"',
    "    schedule:",
    '      interval: "weekly"',
    "",
  ].join("\n");
}

export function computeGitignoreUpdate(existingContent = "") {
  const lines = existingContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
  const unignoreDirIdx = lines.lastIndexOf(ciGitignoreLines[0]);
  const ignoreContentsIdx = lines.lastIndexOf(ciGitignoreLines[1]);
  const unignoreDeployIdx = lines.lastIndexOf(ciGitignoreLines[2]);
  const ordered =
    unignoreDirIdx >= 0 &&
    unignoreDirIdx < ignoreContentsIdx &&
    ignoreContentsIdx < unignoreDeployIdx;
  const hasLaterReset =
    ordered &&
    (lines.slice(unignoreDirIdx + 1).some((line) => stateResetPattern.test(line)) ||
      lines.slice(unignoreDeployIdx + 1).some((line) => stateFileReignorePattern.test(line)));
  if (ordered && !hasLaterReset) {
    return { changed: false, addedLines: [], nextContent: null };
  }
  const block = `${ciGitignoreLines.join("\n")}\n`;
  if (!existingContent) {
    return { changed: true, addedLines: [...ciGitignoreLines], nextContent: block };
  }
  const prefix = existingContent.endsWith("\n") ? existingContent : `${existingContent}\n`;
  return { changed: true, addedLines: [...ciGitignoreLines], nextContent: `${prefix}${block}` };
}

async function assertPathSafe(baseDir, segments, { expectDirectory = false } = {}) {
  let current = baseDir;
  for (let i = 0; i < segments.length; i++) {
    current = join(current, segments[i]);
    const relPath = segments.slice(0, i + 1).join("/");
    let stats;
    try {
      stats = await lstat(current);
    } catch (error) {
      if (error.code === "ENOENT") return { exists: false, path: join(baseDir, ...segments) };
      if (error.code === "ENOTDIR") {
        throw new AppError("ci_target_not_dir", { path: relPath });
      }
      throw error;
    }
    if (stats.isSymbolicLink()) {
      throw new AppError("ci_symlink_target", { path: relPath });
    }
    const isLast = i === segments.length - 1;
    if (!isLast || expectDirectory) {
      if (!stats.isDirectory()) {
        throw new AppError("ci_target_not_dir", { path: relPath });
      }
    } else if (!stats.isFile()) {
      throw new AppError("ci_target_not_file", { path: relPath });
    }
  }
  return { exists: true, path: current };
}

async function assertProjectRoot(cwd) {
  const missing = [];
  for (const name of projectRequiredFiles) {
    try {
      const stats = await stat(join(cwd, name));
      if (!stats.isFile()) missing.push(name);
    } catch (error) {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") {
        missing.push(name);
      } else {
        throw error;
      }
    }
  }
  if (missing.length > 0) {
    throw new AppError("ci_project_missing_files", { files: missing.join(", ") });
  }
}

async function writeTextFileAtomic(filePath, content) {
  const dir = dirname(filePath);
  const tempPath = join(dir, `.rssspool-tmp-${randomUUID()}`);
  try {
    await writeFile(tempPath, content, "utf8");
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

async function inspectSecretFile(state, env) {
  if (!state?.projectId || !uuidPattern.test(state.projectId)) {
    return { path: null, exists: false };
  }
  const secretPath = join(getSecretStoreDir(env), `${state.projectId}.json`);
  try {
    const stats = await lstat(secretPath);
    return { path: secretPath, exists: stats.isFile() && !stats.isSymbolicLink() };
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") {
      return { path: secretPath, exists: false };
    }
    throw error;
  }
}

async function resolveWorkflowTargetState(cwd, env) {
  const stateInfo = await readDeployState(cwd);
  if (stateInfo.status === "valid") {
    const { domain, accountId } = validateWorkflowEnvValues({
      domain: stateInfo.state.hostname,
      accountId: stateInfo.state.accountId,
    });
    const secret = await inspectSecretFile(stateInfo.state, env);
    return {
      status: "valid",
      domain,
      accountId,
      hasTarget: Boolean(domain && accountId),
      secretFilePath: secret.path,
      secretFileExists: secret.exists,
      incompleteReasonCode: null,
    };
  }
  return {
    status: stateInfo.status,
    domain: "",
    accountId: "",
    hasTarget: false,
    secretFilePath: null,
    secretFileExists: false,
    incompleteReasonCode: stateInfo.reasonCode ?? null,
  };
}

export async function planCiInit({
  cwd = process.cwd(),
  env = process.env,
  force = false,
  requireProject = true,
} = {}) {
  if (requireProject) {
    await assertProjectRoot(cwd);
  }
  await assertPathSafe(cwd, [".github"], { expectDirectory: true });
  await assertPathSafe(cwd, [".github", "workflows"], { expectDirectory: true });
  const workflowTarget = await assertPathSafe(cwd, [".github", "workflows", "rssspool.yml"]);
  const dependabotTarget = await assertPathSafe(cwd, [".github", "dependabot.yml"]);
  const gitignoreTarget = await assertPathSafe(cwd, [".gitignore"]);

  const targetState = await resolveWorkflowTargetState(cwd, env);
  const workflowContent = renderGitHubWorkflow({
    domain: targetState.domain,
    accountId: targetState.accountId,
  });
  const dependabotContent = renderDependabotConfig();

  const existingGitignore = gitignoreTarget.exists
    ? await readFile(gitignoreTarget.path, "utf8")
    : "";
  const gitignoreUpdate = computeGitignoreUpdate(existingGitignore);

  const conflicts = [];
  if (workflowTarget.exists && !force) conflicts.push(ciWorkflowRelativePath);
  if (dependabotTarget.exists && !force) conflicts.push(ciDependabotRelativePath);

  const files = [
    {
      relativePath: ciWorkflowRelativePath,
      path: workflowTarget.path,
      action: workflowTarget.exists ? (force ? "overwrite" : "conflict") : "create",
      content: workflowContent,
    },
    {
      relativePath: ciDependabotRelativePath,
      path: dependabotTarget.path,
      action: dependabotTarget.exists ? (force ? "overwrite" : "conflict") : "create",
      content: dependabotContent,
    },
    {
      relativePath: ".gitignore",
      path: gitignoreTarget.path,
      action: gitignoreUpdate.changed ? (gitignoreTarget.exists ? "update" : "create") : "unchanged",
      content: gitignoreUpdate.nextContent,
      addedLines: gitignoreUpdate.addedLines,
    },
  ];

  return {
    cwd,
    force,
    targetState,
    conflicts,
    files,
  };
}

export async function applyCiPlan(plan) {
  await mkdir(join(plan.cwd, ".github", "workflows"), { recursive: true });
  for (const file of plan.files) {
    if (file.action === "create" || file.action === "overwrite" || file.action === "update") {
      await writeTextFileAtomic(file.path, file.content);
    }
  }
}

export function formatCiSetupGuidance({
  lang = defaultLanguage,
  hasTarget = false,
  secretFilePath = null,
  secretFileExists = false,
  isInit = false,
} = {}) {
  const lines = [];
  if (isInit) {
    lines.push(cliText(lang, "ci_guidance_init_undeployed"));
    lines.push("");
  } else if (!hasTarget) {
    lines.push(cliText(lang, "ci_guidance_undeployed"));
    lines.push("");
  }
  lines.push(cliText(lang, "ci_guidance_private_warning"));
  lines.push("");
  lines.push(cliText(lang, "ci_guidance_steps_heading"));
  if (isInit) {
    lines.push(cliText(lang, "ci_guidance_step_init_local"));
    lines.push(cliText(lang, "ci_guidance_step_init_refresh"));
  }
  lines.push(cliText(lang, "ci_guidance_step_private_repo"));
  lines.push(cliText(lang, "ci_guidance_step_secrets"));
  if (secretFilePath) {
    lines.push(cliText(lang, secretFileExists ? "ci_guidance_secret_path_found" : "ci_guidance_secret_path_missing", {
      path: secretFilePath,
    }));
  } else {
    lines.push(cliText(lang, "ci_guidance_secret_path_generic"));
  }
  lines.push(cliText(lang, "ci_guidance_step_gh_optional"));
  lines.push(cliText(lang, "ci_guidance_guide_ref"));
  return lines;
}

function writeLine(stream, text) {
  stream.write(`${text}\n`);
}

function formatPlannedAction(lang, file) {
  const key = `ci_action_${file.action}`;
  const label = cliText(lang, key);
  if (file.relativePath === ".gitignore" && file.addedLines?.length) {
    return `  - ${file.relativePath}: ${label} (${file.addedLines.join(", ")})`;
  }
  return `  - ${file.relativePath}: ${label}`;
}

export async function runCiInit({
  cwd = process.cwd(),
  env = process.env,
  force = false,
  dryRun = false,
  lang = defaultLanguage,
  stdout = process.stdout,
  stderr = process.stderr,
  requireProject = true,
} = {}) {
  const plan = await planCiInit({ cwd, env, force, requireProject });

  writeLine(stdout, cliText(lang, "ci_heading"));
  if (plan.targetState.status === "valid") {
    writeLine(stdout, cliText(lang, "ci_state_detected", {
      domain: plan.targetState.domain,
      accountId: plan.targetState.accountId,
    }));
  } else if (plan.targetState.status === "incomplete") {
    writeLine(stdout, cliText(lang, "ci_state_incomplete_warn"));
  } else {
    writeLine(stdout, cliText(lang, "ci_state_missing_warn"));
  }

  writeLine(stdout, cliText(lang, "ci_plan_heading"));
  for (const file of plan.files) {
    writeLine(stdout, formatPlannedAction(lang, file));
  }

  if (dryRun) {
    if (plan.conflicts.length > 0) {
      writeLine(stdout, cliText(lang, "ci_dry_run_conflict_hint", { files: plan.conflicts.join(", ") }));
    }
    writeLine(stdout, cliText(lang, "ci_dry_run_complete"));
    writeLine(stdout, cliText(lang, "ci_dry_run_noop"));
    return 0;
  }

  if (plan.conflicts.length > 0) {
    writeLine(stderr, cliText(lang, "ci_existing_files_conflict", { files: plan.conflicts.join(", ") }));
    return 1;
  }

  await applyCiPlan(plan);
  writeLine(stdout, cliText(lang, "ci_applied"));
  writeLine(stdout, "");
  const guidance = formatCiSetupGuidance({
    lang,
    hasTarget: plan.targetState.hasTarget,
    secretFilePath: plan.targetState.secretFilePath,
    secretFileExists: plan.targetState.secretFileExists,
    isInit: false,
  });
  for (const line of guidance) {
    writeLine(stdout, line);
  }
  return 0;
}
