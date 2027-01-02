import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { applyCiPlan, formatCiSetupGuidance, planCiInit, runCiInit, validateCiProvider } from "./ci.js";
import { recommendedCfRange, redactText } from "./cloudflare.js";
import { runDeploy, runDoctor, runSync, runUpgrade } from "./deploy.js";
import { generateSite, validateRssUrl } from "./generate.js";
import {
  AppError,
  cliText,
  defaultLanguage,
  formatCliError,
  isSupportedLanguage,
  resolveCliLanguage,
} from "./i18n.js";
import { readProjectFeedUrl } from "./worker-build.js";

const helpKeyMap = {
  init: "help_init",
  preview: "help_preview",
  doctor: "help_doctor",
  deploy: "help_deploy",
  sync: "help_sync",
  upgrade: "help_upgrade",
  ci: "help_ci",
};

export const standardProjectScripts = Object.freeze({
  preview: "rssspool preview",
  doctor: "rssspool doctor",
  deploy: "rssspool deploy",
  sync: "rssspool sync",
  upgrade: "rssspool upgrade",
});

export const standardProjectAllowScripts = Object.freeze({
  esbuild: false,
  workerd: false,
});

export const standardProjectOverrides = Object.freeze({
  miniflare: Object.freeze({
    "ws@>=8.0.0 <=8.23.3": "^8.23.4",
  }),
});

export const projectGitignoreLines = Object.freeze([
  "node_modules/",
  "/dist/",
  "/.rssspool/",
  "/.rssspool-*/",
  ".wrangler/",
  ".cloudflare/",
  "/.dev.vars*",
  "/.env*",
]);

const projectGitignore = `${projectGitignoreLines.join("\n")}\n`;

function writeLine(stream, text) {
  stream.write(`${text}\n`);
}

function formatUnknown(kind, token, lang) {
  const value = String(token);
  const hasSensitive = value.includes("://") || value.includes("@") || value.includes("=");
  if (kind === "option") {
    return hasSensitive ? cliText(lang, "cli_unknown_option") : cliText(lang, "cli_unknown_option_value", { value });
  }
  return hasSensitive ? cliText(lang, "cli_unknown_command") : cliText(lang, "cli_unknown_command_value", { value });
}

function extractLangOption(argv) {
  const rest = [];
  let lang;
  let invalid = false;
  const valueOptions = new Set(["--rss", "--domain", "--ci"]);
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--") {
      rest.push(...argv.slice(i));
      break;
    }
    if (valueOptions.has(token)) {
      rest.push(token);
      if (i + 1 < argv.length) {
        rest.push(argv[i + 1]);
        i++;
      }
      continue;
    }
    if (token === "--lang") {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("-") || !isSupportedLanguage(next)) {
        invalid = true;
        if (next !== undefined && !next.startsWith("-")) i++;
        continue;
      }
      lang = next;
      i++;
      continue;
    }
    if (token.startsWith("--lang=")) {
      const value = token.slice("--lang=".length);
      if (!isSupportedLanguage(value)) {
        invalid = true;
        continue;
      }
      lang = value;
      continue;
    }
    rest.push(token);
  }
  return { lang, invalid, rest };
}

function defaultSystemLocale(env) {
  if (env !== process.env) return undefined;
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

export async function readPackageVersion() {
  const raw = await readFile(new URL("../package.json", import.meta.url), "utf8");
  return JSON.parse(raw).version;
}

function packageNameFromDirectory(targetDir) {
  const base = basename(resolve(targetDir))
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[._-]+|[._-]+$/g, "");
  return base || "rssspool-site";
}

function formatShellArg(value) {
  if (/^[A-Za-z0-9._/@-]+$/.test(value)) return value;
  return `'${value.replaceAll("'", "'\\''")}'`;
}

async function inspectInitTarget(targetDir) {
  let stats;
  try {
    stats = await lstat(targetDir);
  } catch (error) {
    if (error.code === "ENOENT") return { exists: false };
    if (error.code === "ENOTDIR") {
      throw new AppError("init_parent_not_dir");
    }
    throw error;
  }
  if (stats.isSymbolicLink()) {
    throw new AppError("init_symlink_target");
  }
  if (!stats.isDirectory()) {
    throw new AppError("init_target_not_dir");
  }
  const entries = await readdir(targetDir);
  if (entries.length > 0) {
    throw new AppError("init_target_not_empty");
  }
  return { exists: true };
}

async function promptRssUrl(stdin, stdout, lang) {
  if (!stdin?.isTTY) {
    throw new AppError("init_rss_required_noninteractive");
  }
  if (stdin.readableEnded || stdin.destroyed) {
    throw new AppError("init_cancelled");
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  const rl = createInterface({ input: stdin, output: stdout });
  rl.once("close", abort);
  rl.once("SIGINT", abort);
  try {
    const answer = await rl.question(cliText(lang, "init_prompt_rss"), { signal: controller.signal });
    const trimmed = answer.trim();
    if (!trimmed) {
      throw new AppError("init_rss_required");
    }
    return validateRssUrl(trimmed);
  } catch (error) {
    if (error?.code === "ERR_USE_AFTER_CLOSE" || error?.name === "AbortError") {
      throw new AppError("init_cancelled");
    }
    throw error;
  } finally {
    rl.off("close", abort);
    rl.off("SIGINT", abort);
    rl.close();
  }
}

export async function initProject(
  directory,
  { rss, ci, cwd = process.cwd(), env = process.env, stdin = process.stdin, stdout = process.stdout, lang = defaultLanguage } = {}
) {
  if (typeof directory !== "string" || !directory.trim() || /[\p{Cc}]/u.test(directory)) {
    throw new AppError("init_invalid_directory");
  }
  const ciProvider = ci !== undefined ? validateCiProvider(ci) : null;
  const targetDir = resolve(cwd, directory);
  await inspectInitTarget(targetDir);
  const feedUrl = rss !== undefined ? validateRssUrl(rss) : await promptRssUrl(stdin, stdout, lang);
  const target = await inspectInitTarget(targetDir);
  const version = await readPackageVersion();
  const files = [
    [
      "package.json",
      `${JSON.stringify({
        name: packageNameFromDirectory(targetDir),
        private: true,
        scripts: { ...standardProjectScripts },
        dependencies: {
          cf: recommendedCfRange,
          rssspool: version,
        },
        allowScripts: { ...standardProjectAllowScripts },
        overrides: {
          miniflare: { ...standardProjectOverrides.miniflare },
        },
      }, null, 2)}\n`,
    ],
    ["rssspool.feed.json", `${JSON.stringify({ rssUrl: feedUrl }, null, 2)}\n`],
    ["rssspool.json", "{}\n"],
    ["custom.css", "\n"],
    [".gitignore", projectGitignore],
  ];
  if (!target.exists) {
    await mkdir(targetDir, { recursive: true });
  }
  for (const [name, content] of files) {
    await writeFile(join(targetDir, name), content, { encoding: "utf8", flag: "wx" });
  }
  if (ciProvider === "github") {
    const ciPlan = await planCiInit({ cwd: targetDir, env, force: false, requireProject: true });
    await applyCiPlan(ciPlan);
  }
  return { targetDir, directory, version, feedUrl, ci: ciProvider };
}

export async function readFeedConfig(cwd = process.cwd()) {
  return readProjectFeedUrl(cwd);
}

export async function previewProject({ rss, cwd = process.cwd() } = {}) {
  const feedUrl = rss !== undefined ? validateRssUrl(rss) : await readFeedConfig(cwd);
  return generateSite(feedUrl, { cwd });
}

function parseCommandArgs(args, options) {
  try {
    return parseArgs({
      args,
      allowPositionals: true,
      strict: true,
      options,
    });
  } catch (error) {
    if (error?.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
      throw new AppError("cli_unknown_option");
    }
    throw new AppError("cli_parse_args_error");
  }
}

function parseSubcommand(rest, options, helpKey, { lang, stdout, stderr, requireSinglePositional = false }) {
  const help = cliText(lang, helpKey);
  const { values, positionals } = parseCommandArgs(rest, {
    ...options,
    help: { type: "boolean", short: "h" },
  });
  if (values.help) {
    writeLine(stdout, help);
    return { done: true, code: 0 };
  }
  if (requireSinglePositional) {
    if (!positionals.length) {
      writeLine(stderr, `${cliText(lang, "cli_missing_directory")}\n\n${help}`);
      return { done: true, code: 1 };
    }
    if (positionals.length > 1) {
      writeLine(stderr, `${cliText(lang, "cli_too_many_arguments")}\n\n${help}`);
      return { done: true, code: 1 };
    }
  } else if (positionals.length) {
    writeLine(stderr, `${cliText(lang, "cli_unexpected_positional")}\n\n${help}`);
    return { done: true, code: 1 };
  }
  return { done: false, values, positionals };
}

async function handleInitCommand(rest, { cwd, env, stdin, stdout, stderr, lang }) {
  const parsed = parseSubcommand(
    rest,
    { rss: { type: "string" }, ci: { type: "string" } },
    "help_init",
    {
      lang,
      stdout,
      stderr,
      requireSinglePositional: true,
    }
  );
  if (parsed.done) return parsed.code;
  const result = await initProject(parsed.positionals[0], {
    rss: parsed.values.rss,
    ci: parsed.values.ci,
    cwd,
    env,
    stdin,
    stdout,
    lang,
  });
  const lines = [
    cliText(lang, "init_created", { directory: result.directory }),
    "",
    cliText(lang, "init_next_steps"),
  ];
  if (result.targetDir !== resolve(cwd)) {
    lines.push(`  cd ${formatShellArg(result.directory)}`);
  }
  lines.push("  npm install", "  npm run preview", "  npm run doctor", "  npm run deploy");
  if (result.ci === "github") {
    lines.push("", ...formatCiSetupGuidance({ lang, isInit: true }));
  }
  writeLine(stdout, lines.join("\n"));
  return 0;
}

async function handleCiCommand(rest, { cwd, env, stdout, stderr, lang }) {
  const help = cliText(lang, "help_ci");
  if (!rest.length) {
    writeLine(stderr, help);
    return 1;
  }
  const [subcommand, ...subRest] = rest;
  if (subcommand === "-h" || subcommand === "--help") {
    writeLine(stdout, help);
    return 0;
  }
  if (subcommand !== "init") {
    const kind = subcommand.startsWith("-") ? "option" : "command";
    writeLine(stderr, `${formatUnknown(kind, subcommand, lang)}\n\n${help}`);
    return 1;
  }
  const parsed = parseSubcommand(
    subRest,
    {
      force: { type: "boolean" },
      "dry-run": { type: "boolean" },
    },
    "help_ci_init",
    { lang, stdout, stderr }
  );
  if (parsed.done) return parsed.code;
  return runCiInit({
    cwd,
    env,
    force: Boolean(parsed.values.force),
    dryRun: Boolean(parsed.values["dry-run"]),
    lang,
    stdout,
    stderr,
    requireProject: true,
  });
}

async function handlePreviewCommand(rest, { cwd, stdout, stderr, lang }) {
  const parsed = parseSubcommand(rest, { rss: { type: "string" } }, "help_preview", { lang, stdout, stderr });
  if (parsed.done) return parsed.code;
  const result = await previewProject({ rss: parsed.values.rss, cwd });
  const unit = cliText(lang, result.episodeCount === 1 ? "preview_unit_one" : "preview_unit_other");
  writeLine(stdout, [
    cliText(lang, "preview_generated", { title: result.title, count: result.episodeCount, unit }),
    cliText(lang, "preview_output"),
    cliText(lang, "preview_csv", { path: result.csvPath }),
    cliText(lang, "preview_open", { url: pathToFileURL(resolve(result.outputPath)).href }),
  ].join("\n"));
  return 0;
}

async function handleDoctorCommand(
  rest,
  {
    cwd,
    env,
    stdin,
    stdout,
    stderr,
    lang,
    cfRunner,
    fetchImpl,
    registryFetchImpl,
    updateCheckTimeoutMs,
    registryUrl,
    nodeVersion,
    requiredNodeRange,
    recommendedNodeRange,
    targetSchemaVersion,
  }
) {
  const parsed = parseSubcommand(
    rest,
    {
      domain: { type: "string" },
      "no-update-check": { type: "boolean" },
    },
    "help_doctor",
    { lang, stdout, stderr }
  );
  if (parsed.done) return parsed.code;
  const version = await readPackageVersion();
  return runDoctor({
    cwd,
    env,
    domain: parsed.values.domain,
    noUpdateCheck: Boolean(parsed.values["no-update-check"]),
    version,
    standardScripts: standardProjectScripts,
    standardAllowScripts: standardProjectAllowScripts,
    standardOverrides: standardProjectOverrides,
    gitignoreLines: projectGitignoreLines,
    lang,
    stdin,
    stdout,
    stderr,
    cfRunner,
    fetchImpl,
    ...(registryFetchImpl !== undefined ? { registryFetchImpl } : {}),
    ...(updateCheckTimeoutMs !== undefined ? { updateCheckTimeoutMs } : {}),
    ...(registryUrl !== undefined ? { registryUrl } : {}),
    ...(nodeVersion !== undefined ? { nodeVersion } : {}),
    ...(requiredNodeRange !== undefined ? { requiredNodeRange } : {}),
    ...(recommendedNodeRange !== undefined ? { recommendedNodeRange } : {}),
    ...(targetSchemaVersion !== undefined ? { targetSchemaVersion } : {}),
  });
}

async function handleDeployCommand(
  rest,
  {
    cwd,
    env,
    stdin,
    stdout,
    stderr,
    lang,
    cfRunner,
    fetchImpl,
    readinessTimeoutMs,
    readinessIntervalMs,
    sleepImpl,
    nowImpl,
    nodeVersion,
    requiredNodeRange,
    targetSchemaVersion,
  }
) {
  const parsed = parseSubcommand(
    rest,
    {
      domain: { type: "string" },
      yes: { type: "boolean" },
      "dry-run": { type: "boolean" },
      "allow-schema-upgrade": { type: "boolean" },
      "rotate-publish-token": { type: "boolean" },
    },
    "help_deploy",
    { lang, stdout, stderr }
  );
  if (parsed.done) return parsed.code;
  const version = await readPackageVersion();
  return runDeploy({
    cwd,
    env,
    domain: parsed.values.domain,
    yes: Boolean(parsed.values.yes),
    dryRun: Boolean(parsed.values["dry-run"]),
    allowSchemaUpgrade: Boolean(parsed.values["allow-schema-upgrade"]),
    rotatePublishToken: Boolean(parsed.values["rotate-publish-token"]),
    version,
    lang,
    stdin,
    stdout,
    stderr,
    cfRunner,
    fetchImpl,
    ...(readinessTimeoutMs !== undefined ? { readinessTimeoutMs } : {}),
    ...(readinessIntervalMs !== undefined ? { readinessIntervalMs } : {}),
    ...(sleepImpl !== undefined ? { sleepImpl } : {}),
    ...(nowImpl !== undefined ? { nowImpl } : {}),
    ...(nodeVersion !== undefined ? { nodeVersion } : {}),
    ...(requiredNodeRange !== undefined ? { requiredNodeRange } : {}),
    ...(targetSchemaVersion !== undefined ? { targetSchemaVersion } : {}),
  });
}

async function handleSyncCommand(rest, { cwd, env, stdout, stderr, lang, fetchImpl }) {
  const parsed = parseSubcommand(rest, { domain: { type: "string" } }, "help_sync", { lang, stdout, stderr });
  if (parsed.done) return parsed.code;
  return runSync({ cwd, env, domain: parsed.values.domain, lang, stdout, stderr, fetchImpl });
}

async function handleUpgradeCommand(
  rest,
  {
    cwd,
    env,
    stdin,
    stdout,
    stderr,
    lang,
    cfRunner,
    npmRunner,
    fetchImpl,
    readinessTimeoutMs,
    readinessIntervalMs,
    sleepImpl,
    nowImpl,
    nodeVersion,
    requiredNodeRange,
    targetSchemaVersion,
  }
) {
  const parsed = parseSubcommand(
    rest,
    {
      domain: { type: "string" },
      yes: { type: "boolean" },
      "dry-run": { type: "boolean" },
      "allow-schema-upgrade": { type: "boolean" },
      "rotate-publish-token": { type: "boolean" },
      "skip-deploy": { type: "boolean" },
    },
    "help_upgrade",
    { lang, stdout, stderr }
  );
  if (parsed.done) return parsed.code;
  const version = await readPackageVersion();
  return runUpgrade({
    cwd,
    env,
    domain: parsed.values.domain,
    yes: Boolean(parsed.values.yes),
    dryRun: Boolean(parsed.values["dry-run"]),
    allowSchemaUpgrade: Boolean(parsed.values["allow-schema-upgrade"]),
    rotatePublishToken: Boolean(parsed.values["rotate-publish-token"]),
    skipDeploy: Boolean(parsed.values["skip-deploy"]),
    version,
    lang,
    stdin,
    stdout,
    stderr,
    cfRunner,
    npmRunner,
    fetchImpl,
    standardScripts: standardProjectScripts,
    standardAllowScripts: standardProjectAllowScripts,
    standardOverrides: standardProjectOverrides,
    gitignoreLines: projectGitignoreLines,
    ...(readinessTimeoutMs !== undefined ? { readinessTimeoutMs } : {}),
    ...(readinessIntervalMs !== undefined ? { readinessIntervalMs } : {}),
    ...(sleepImpl !== undefined ? { sleepImpl } : {}),
    ...(nowImpl !== undefined ? { nowImpl } : {}),
    ...(nodeVersion !== undefined ? { nodeVersion } : {}),
    ...(requiredNodeRange !== undefined ? { requiredNodeRange } : {}),
    ...(targetSchemaVersion !== undefined ? { targetSchemaVersion } : {}),
  });
}

const commandHandlers = {
  init: handleInitCommand,
  preview: handlePreviewCommand,
  doctor: handleDoctorCommand,
  deploy: handleDeployCommand,
  sync: handleSyncCommand,
  upgrade: handleUpgradeCommand,
  ci: handleCiCommand,
};

export async function runCli(
  argv,
  {
    cwd = process.cwd(),
    env = process.env,
    stdin = process.stdin,
    stdout = process.stdout,
    stderr = process.stderr,
    cfRunner,
    fetchImpl,
    registryFetchImpl,
    updateCheckTimeoutMs,
    registryUrl,
    readinessTimeoutMs,
    readinessIntervalMs,
    sleepImpl,
    nowImpl,
    nodeVersion,
    requiredNodeRange,
    recommendedNodeRange,
    targetSchemaVersion,
    npmRunner,
  } = {}
) {
  const extracted = extractLangOption(argv);
  const lang = resolveCliLanguage({
    lang: extracted.invalid ? undefined : extracted.lang,
    env,
    systemLocale: defaultSystemLocale(env),
  });
  if (extracted.invalid) {
    writeLine(stderr, cliText(lang, "cli_invalid_lang"));
    return 1;
  }
  const mainHelp = cliText(lang, "help_main");
  const args = extracted.rest;
  if (!args.length) {
    writeLine(stderr, mainHelp);
    return 1;
  }
  const [command, ...rest] = args;
  if (command === "-h" || command === "--help") {
    writeLine(stdout, mainHelp);
    return 0;
  }
  if (command === "help") {
    if (!rest.length) {
      writeLine(stdout, mainHelp);
      return 0;
    }
    if (rest.length === 1 && Object.hasOwn(helpKeyMap, rest[0])) {
      writeLine(stdout, cliText(lang, helpKeyMap[rest[0]]));
      return 0;
    }
    if (rest.length === 2 && rest[0] === "ci" && rest[1] === "init") {
      writeLine(stdout, cliText(lang, "help_ci_init"));
      return 0;
    }
    writeLine(stderr, `${formatUnknown("command", rest[0], lang)}\n\n${mainHelp}`);
    return 1;
  }
  try {
    if (command === "-v" || command === "-V" || command === "--version") {
      if (rest.length) {
        writeLine(stderr, `${cliText(lang, "cli_unexpected_argument")}\n\n${mainHelp}`);
        return 1;
      }
      writeLine(stdout, await readPackageVersion());
      return 0;
    }
    if (Object.hasOwn(commandHandlers, command)) {
      return await commandHandlers[command](rest, {
        cwd,
        env,
        stdin,
        stdout,
        stderr,
        lang,
        cfRunner,
        fetchImpl,
        registryFetchImpl,
        updateCheckTimeoutMs,
        registryUrl,
        readinessTimeoutMs,
        readinessIntervalMs,
        sleepImpl,
        nowImpl,
        nodeVersion,
        requiredNodeRange,
        recommendedNodeRange,
        targetSchemaVersion,
        npmRunner,
      });
    }
    const kind = command.startsWith("-") ? "option" : "command";
    writeLine(stderr, `${formatUnknown(kind, command, lang)}\n\n${mainHelp}`);
    return 1;
  } catch (error) {
    writeLine(stderr, formatCliError(error, lang, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN], redactText));
    return 1;
  }
}
