import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { pinnedCfVersion, redactText } from "./cloudflare.js";
import { runDeploy, runDoctor, runSync } from "./deploy.js";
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
};

const projectGitignore = [
  "node_modules/",
  "/dist/",
  "/.rssspool/",
  "/.rssspool-*/",
  ".wrangler/",
  ".cloudflare/",
  "/.dev.vars*",
  "/.env*",
  "",
].join("\n");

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
  const valueOptions = new Set(["--rss", "--domain"]);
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
  { rss, cwd = process.cwd(), stdin = process.stdin, stdout = process.stdout, lang = defaultLanguage } = {}
) {
  if (typeof directory !== "string" || !directory.trim() || /[\p{Cc}]/u.test(directory)) {
    throw new AppError("init_invalid_directory");
  }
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
        scripts: {
          preview: "rssspool preview",
          doctor: "rssspool doctor",
          deploy: "rssspool deploy",
          sync: "rssspool sync",
        },
        dependencies: {
          cf: pinnedCfVersion,
          rssspool: version,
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
  return { targetDir, directory, version, feedUrl };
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
    readinessTimeoutMs,
    readinessIntervalMs,
    sleepImpl,
    nowImpl,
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
    if (command === "init") {
      const initHelp = cliText(lang, "help_init");
      const { values, positionals } = parseCommandArgs(rest, {
        rss: { type: "string" },
        help: { type: "boolean", short: "h" },
      });
      if (values.help) {
        writeLine(stdout, initHelp);
        return 0;
      }
      if (!positionals.length) {
        writeLine(stderr, `${cliText(lang, "cli_missing_directory")}\n\n${initHelp}`);
        return 1;
      }
      if (positionals.length > 1) {
        writeLine(stderr, `${cliText(lang, "cli_too_many_arguments")}\n\n${initHelp}`);
        return 1;
      }
      const result = await initProject(positionals[0], { rss: values.rss, cwd, stdin, stdout, lang });
      const lines = [
        cliText(lang, "init_created", { directory: result.directory }),
        "",
        cliText(lang, "init_next_steps"),
      ];
      if (result.targetDir !== resolve(cwd)) {
        lines.push(`  cd ${formatShellArg(result.directory)}`);
      }
      lines.push(
        "  npm install",
        "  npm run preview",
        "  npm run doctor",
        "  npm run deploy"
      );
      writeLine(stdout, lines.join("\n"));
      return 0;
    }
    if (command === "preview") {
      const previewHelp = cliText(lang, "help_preview");
      const { values, positionals } = parseCommandArgs(rest, {
        rss: { type: "string" },
        help: { type: "boolean", short: "h" },
      });
      if (values.help) {
        writeLine(stdout, previewHelp);
        return 0;
      }
      if (positionals.length) {
        writeLine(stderr, `${cliText(lang, "cli_unexpected_positional")}\n\n${previewHelp}`);
        return 1;
      }
      const result = await previewProject({ rss: values.rss, cwd });
      const unit = cliText(lang, result.episodeCount === 1 ? "preview_unit_one" : "preview_unit_other");
      writeLine(stdout, [
        cliText(lang, "preview_generated", { title: result.title, count: result.episodeCount, unit }),
        cliText(lang, "preview_output"),
        cliText(lang, "preview_csv", { path: result.csvPath }),
        cliText(lang, "preview_open", { url: pathToFileURL(resolve(result.outputPath)).href }),
      ].join("\n"));
      return 0;
    }
    if (command === "doctor") {
      const doctorHelp = cliText(lang, "help_doctor");
      const { values, positionals } = parseCommandArgs(rest, {
        domain: { type: "string" },
        help: { type: "boolean", short: "h" },
      });
      if (values.help) {
        writeLine(stdout, doctorHelp);
        return 0;
      }
      if (positionals.length) {
        writeLine(stderr, `${cliText(lang, "cli_unexpected_positional")}\n\n${doctorHelp}`);
        return 1;
      }
      return await runDoctor({ cwd, env, domain: values.domain, lang, stdin, stdout, stderr, cfRunner });
    }
    if (command === "deploy") {
      const deployHelp = cliText(lang, "help_deploy");
      const { values, positionals } = parseCommandArgs(rest, {
        domain: { type: "string" },
        yes: { type: "boolean" },
        "dry-run": { type: "boolean" },
        "rotate-publish-token": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      });
      if (values.help) {
        writeLine(stdout, deployHelp);
        return 0;
      }
      if (positionals.length) {
        writeLine(stderr, `${cliText(lang, "cli_unexpected_positional")}\n\n${deployHelp}`);
        return 1;
      }
      const version = await readPackageVersion();
      return await runDeploy({
        cwd,
        env,
        domain: values.domain,
        yes: Boolean(values.yes),
        dryRun: Boolean(values["dry-run"]),
        rotatePublishToken: Boolean(values["rotate-publish-token"]),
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
      });
    }
    if (command === "sync") {
      const syncHelp = cliText(lang, "help_sync");
      const { values, positionals } = parseCommandArgs(rest, {
        domain: { type: "string" },
        help: { type: "boolean", short: "h" },
      });
      if (values.help) {
        writeLine(stdout, syncHelp);
        return 0;
      }
      if (positionals.length) {
        writeLine(stderr, `${cliText(lang, "cli_unexpected_positional")}\n\n${syncHelp}`);
        return 1;
      }
      return await runSync({ cwd, env, domain: values.domain, lang, stdout, stderr, fetchImpl });
    }
    const kind = command.startsWith("-") ? "option" : "command";
    writeLine(stderr, `${formatUnknown(kind, command, lang)}\n\n${mainHelp}`);
    return 1;
  } catch (error) {
    writeLine(stderr, formatCliError(error, lang, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN], redactText));
    return 1;
  }
}
