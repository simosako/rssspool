import { lstat, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { pinnedCfVersion, redactText } from "./cloudflare.js";
import { runDeploy, runDoctor, runSync } from "./deploy.js";
import { generateSite, validateRssUrl } from "./generate.js";
import { readProjectFeedUrl } from "./worker-build.js";

const mainHelp = [
  "Usage: rssspool <command> [options]",
  "",
  "Commands:",
  "  init <directory> [--rss <url>]             Create a standalone podcast site project",
  "  preview [--rss <url>]                      Generate a local static preview in dist/",
  "  doctor [--domain <hostname>]               Check local config, cf CLI, and Cloudflare prerequisites",
  "  deploy [--domain <hostname>] [--yes]       Build and deploy the Worker to Cloudflare",
  "  sync [--domain <hostname>]                 Trigger manual publication on the deployed site",
  "",
  "Options:",
  "  -h, --help                                 Show help",
  "  -v, --version                              Show package version",
].join("\n");

const initHelp = [
  "Usage: rssspool init <directory> [--rss <url>]",
  "",
  "Create a standalone podcast site project with local preview and Cloudflare deploy scripts.",
  "",
  "Options:",
  "  --rss <url>   Public HTTP(S) podcast RSS feed URL (prompted if interactive)",
  "  -h, --help    Show help",
].join("\n");

const previewHelp = [
  "Usage: rssspool preview [--rss <url>]",
  "",
  "Generate a local static site in dist/ using rssspool.json, custom.css, and rssspool.feed.json.",
  "",
  "Options:",
  "  --rss <url>   Override the RSS URL from rssspool.feed.json",
  "  -h, --help    Show help",
].join("\n");

const doctorHelp = [
  "Usage: rssspool doctor [--domain <hostname>]",
  "",
  "Run read-only diagnostics on local configuration, local cf CLI, Cloudflare auth, zone, R2, and resource conflicts.",
  "",
  "Options:",
  "  --domain <hostname>   Target custom domain hostname to verify",
  "  -h, --help            Show help",
].join("\n");

const deployHelp = [
  "Usage: rssspool deploy [--domain <hostname>] [--yes] [--dry-run] [--rotate-publish-token]",
  "",
  "Build and deploy the podcast site to Cloudflare using the project-local cf CLI.",
  "",
  "Options:",
  "  --domain <hostname>       Target custom domain hostname (e.g. podcast.example.com)",
  "  --yes                     Confirm deployment plan without interactive prompt",
  "  --dry-run                 Validate config, build Worker bundle, and run cf dry-run without cloud writes",
  "  --rotate-publish-token    Register a new PUBLISH_TOKEN after verifying target ownership",
  "  -h, --help                Show help",
].join("\n");

const syncHelp = [
  "Usage: rssspool sync [--domain <hostname>]",
  "",
  "Request authenticated manual publication on the deployed site without redeploying.",
  "",
  "Options:",
  "  --domain <hostname>   Confirm expected deployed hostname (required with RSSSPOOL_PUBLISH_TOKEN when no local trust record exists)",
  "  -h, --help            Show help",
].join("\n");

const helpMap = {
  init: initHelp,
  preview: previewHelp,
  doctor: doctorHelp,
  deploy: deployHelp,
  sync: syncHelp,
};

const projectGitignore = [
  "node_modules/",
  "/dist/",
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

function formatUnknown(kind, token) {
  const value = String(token);
  if (value.includes("://") || value.includes("@") || value.includes("=")) {
    return `Unknown ${kind}.`;
  }
  return `Unknown ${kind}: ${value}`;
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
      throw new Error("Target path is invalid because a parent path is not a directory.");
    }
    throw error;
  }
  if (stats.isSymbolicLink()) {
    throw new Error("Target path must not be a symbolic link.");
  }
  if (!stats.isDirectory()) {
    throw new Error("Target path already exists and is not a directory.");
  }
  const entries = await readdir(targetDir);
  if (entries.length > 0) {
    throw new Error("Target directory is not empty.");
  }
  return { exists: true };
}

async function promptRssUrl(stdin, stdout) {
  if (!stdin?.isTTY) {
    throw new Error("RSS URL is required. Pass --rss <url> in non-interactive mode.");
  }
  if (stdin.readableEnded || stdin.destroyed) {
    throw new Error("Initialization cancelled.");
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  const rl = createInterface({ input: stdin, output: stdout });
  rl.once("close", abort);
  rl.once("SIGINT", abort);
  try {
    const answer = await rl.question("Public RSS URL: ", { signal: controller.signal });
    const trimmed = answer.trim();
    if (!trimmed) {
      throw new Error("RSS URL is required.");
    }
    return validateRssUrl(trimmed);
  } catch (error) {
    if (error?.code === "ERR_USE_AFTER_CLOSE" || error?.name === "AbortError") {
      throw new Error("Initialization cancelled.");
    }
    throw error;
  } finally {
    rl.off("close", abort);
    rl.off("SIGINT", abort);
    rl.close();
  }
}

export async function initProject(directory, { rss, cwd = process.cwd(), stdin = process.stdin, stdout = process.stdout } = {}) {
  if (typeof directory !== "string" || !directory.trim() || /[\p{Cc}]/u.test(directory)) {
    throw new Error("Target directory must be a valid path.");
  }
  const targetDir = resolve(cwd, directory);
  await inspectInitTarget(targetDir);
  const feedUrl = rss !== undefined ? validateRssUrl(rss) : await promptRssUrl(stdin, stdout);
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
  return parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options,
  });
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
  if (!argv.length) {
    writeLine(stderr, mainHelp);
    return 1;
  }
  const [command, ...rest] = argv;
  if (command === "-h" || command === "--help") {
    writeLine(stdout, mainHelp);
    return 0;
  }
  if (command === "help") {
    if (!rest.length) {
      writeLine(stdout, mainHelp);
      return 0;
    }
    if (rest.length === 1 && Object.hasOwn(helpMap, rest[0])) {
      writeLine(stdout, helpMap[rest[0]]);
      return 0;
    }
    writeLine(stderr, `${formatUnknown("command", rest[0])}\n\n${mainHelp}`);
    return 1;
  }
  if (command === "-v" || command === "-V" || command === "--version") {
    if (rest.length) {
      writeLine(stderr, `Unexpected argument.\n\n${mainHelp}`);
      return 1;
    }
    writeLine(stdout, await readPackageVersion());
    return 0;
  }
  try {
    if (command === "init") {
      const { values, positionals } = parseCommandArgs(rest, {
        rss: { type: "string" },
        help: { type: "boolean", short: "h" },
      });
      if (values.help) {
        writeLine(stdout, initHelp);
        return 0;
      }
      if (!positionals.length) {
        writeLine(stderr, `Missing required <directory> argument.\n\n${initHelp}`);
        return 1;
      }
      if (positionals.length > 1) {
        writeLine(stderr, `Too many arguments.\n\n${initHelp}`);
        return 1;
      }
      const result = await initProject(positionals[0], { rss: values.rss, cwd, stdin, stdout });
      const lines = [
        `Created RssSpool project in ${result.directory}`,
        "",
        "Next steps:",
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
      const { values, positionals } = parseCommandArgs(rest, {
        rss: { type: "string" },
        help: { type: "boolean", short: "h" },
      });
      if (values.help) {
        writeLine(stdout, previewHelp);
        return 0;
      }
      if (positionals.length) {
        writeLine(stderr, `Unexpected positional argument.\n\n${previewHelp}`);
        return 1;
      }
      const result = await previewProject({ rss: values.rss, cwd });
      const unit = result.episodeCount === 1 ? "episode" : "episodes";
      writeLine(stdout, [
        `Generated ${result.title} (${result.episodeCount} ${unit})`,
        "Output: dist/index.html",
        `Open in browser: ${pathToFileURL(resolve(result.outputPath)).href}`,
      ].join("\n"));
      return 0;
    }
    if (command === "doctor") {
      const { values, positionals } = parseCommandArgs(rest, {
        domain: { type: "string" },
        help: { type: "boolean", short: "h" },
      });
      if (values.help) {
        writeLine(stdout, doctorHelp);
        return 0;
      }
      if (positionals.length) {
        writeLine(stderr, `Unexpected positional argument.\n\n${doctorHelp}`);
        return 1;
      }
      return await runDoctor({ cwd, env, domain: values.domain, stdin, stdout, stderr, cfRunner });
    }
    if (command === "deploy") {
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
        writeLine(stderr, `Unexpected positional argument.\n\n${deployHelp}`);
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
      const { values, positionals } = parseCommandArgs(rest, {
        domain: { type: "string" },
        help: { type: "boolean", short: "h" },
      });
      if (values.help) {
        writeLine(stdout, syncHelp);
        return 0;
      }
      if (positionals.length) {
        writeLine(stderr, `Unexpected positional argument.\n\n${syncHelp}`);
        return 1;
      }
      return await runSync({ cwd, env, domain: values.domain, stdout, stderr, fetchImpl });
    }
    const kind = command.startsWith("-") ? "option" : "command";
    writeLine(stderr, `${formatUnknown(kind, command)}\n\n${mainHelp}`);
    return 1;
  } catch (error) {
    writeLine(stderr, redactText(error.message, [env.CLOUDFLARE_API_TOKEN, env.RSSSPOOL_PUBLISH_TOKEN]));
    return 1;
  }
}
