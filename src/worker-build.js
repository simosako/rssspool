import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { validateRssUrl } from "./generate.js";
import { AppError } from "./i18n.js";
import { parseRedirectsText, validateRedirects } from "./naming.js";
import { appearance } from "./site.js";

export const workerCompatibilityDate = "2026-12-28";
export const workerCronSchedule = "*/15 * * * *";
export const durableObjectClassName = "Publisher";
export const durableObjectInstanceName = "show";

async function readRequiredFile(filePath, label) {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new AppError("generate_file_not_found", { label });
    }
    throw error;
  }
}

export async function readProjectFeedUrl(cwd = process.cwd()) {
  const filePath = join(cwd, "rssspool.feed.json");
  let raw;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new AppError("project_feed_missing");
    }
    throw error;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AppError("project_feed_invalid_json");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AppError("project_feed_not_object");
  }
  for (const key of Object.keys(parsed)) {
    if (key !== "rssUrl") {
      throw new AppError("project_feed_unknown_key", { field: key });
    }
  }
  if (typeof parsed.rssUrl !== "string" || !parsed.rssUrl) {
    throw new AppError("project_feed_invalid_url");
  }
  return validateRssUrl(parsed.rssUrl);
}

async function readOptionalFile(filePath) {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

export async function loadValidatedProjectInputs(cwd = process.cwd()) {
  const [feedUrl, configRaw, customCss, baseCss, redirectsText] = await Promise.all([
    readProjectFeedUrl(cwd),
    readRequiredFile(join(cwd, "rssspool.json"), "rssspool.json"),
    readRequiredFile(join(cwd, "custom.css"), "custom.css"),
    readFile(new URL("./style.css", import.meta.url), "utf8"),
    readOptionalFile(join(cwd, "redirects.txt")),
  ]);
  let rawConfig;
  try {
    rawConfig = JSON.parse(configRaw);
  } catch {
    throw new AppError("generate_invalid_json", { label: "rssspool.json" });
  }
  if (!rawConfig || typeof rawConfig !== "object" || Array.isArray(rawConfig)) {
    throw new AppError("config_not_object");
  }
  const theme = appearance(rawConfig, baseCss, customCss);
  validateRedirects(parseRedirectsText(redirectsText), new Set());
  return { feedUrl, rawConfig, customCss, baseCss, redirectsText, theme };
}

export async function buildWorkerBundle({
  cwd = process.cwd(),
  workerName,
  bucketName,
  hostname,
  accountId,
  feedUrl,
  rawConfig,
  customCss,
  baseCss,
  redirectsText = "",
  version,
  buildId = randomUUID(),
}) {
  const buildDir = await mkdtemp(join(cwd, ".rssspool-build-"));
  const cleanup = () => rm(buildDir, { recursive: true, force: true });
  try {
    const outputRoot = join(buildDir, ".cloudflare", "output", "v1");
    const workerDir = join(outputRoot, "workers", "default");
    const bundleDir = join(workerDir, "bundle");
    await mkdir(bundleDir, { recursive: true });

    const rootConfig = {
      producer: { name: "rssspool", version },
      ...(accountId ? { settings: { accountId } } : {}),
      buildContext: { isPreview: false },
    };

    const workerConfig = {
      name: workerName,
      compatibilityDate: workerCompatibilityDate,
      workersDev: false,
      previewUrls: false,
      domains: [hostname],
      triggers: [{ type: "scheduled", schedule: workerCronSchedule }],
      observability: { enabled: true, traces: { enabled: true } },
      env: {
        RSS_URL: { type: "text", value: feedUrl },
        PUBLISHER: {
          type: "durable-object",
          worker: workerName,
          exportName: durableObjectClassName,
        },
        SITE: { type: "r2", name: bucketName },
      },
      exports: {
        [durableObjectClassName]: {
          type: "durable-object",
          state: "created",
          storage: "sqlite",
        },
      },
      manifest: {
        type: "complete",
        mainModule: "index.js",
        modules: {
          "index.js": { type: "esm" },
        },
      },
    };

    await Promise.all([
      writeFile(join(outputRoot, "config.json"), `${JSON.stringify(rootConfig, null, 2)}\n`, "utf8"),
      writeFile(join(workerDir, "worker.config.json"), `${JSON.stringify(workerConfig, null, 2)}\n`, "utf8"),
      writeFile(join(buildDir, "style.css"), baseCss, "utf8"),
      writeFile(join(buildDir, "custom.css"), customCss, "utf8"),
      writeFile(join(buildDir, "site-config.json"), `${JSON.stringify(rawConfig, null, 2)}\n`, "utf8"),
      writeFile(join(buildDir, "site-redirects.txt"), redirectsText, "utf8"),
    ]);

    const workerCorePath = fileURLToPath(new URL("./worker-core.js", import.meta.url));
    const entrySource = [
      'import css from "./style.css";',
      'import config from "./site-config.json";',
      'import custom from "./custom.css";',
      'import redirects from "./site-redirects.txt";',
      `import { createPublisher, createWorker } from ${JSON.stringify(workerCorePath)};`,
      `const buildId = ${JSON.stringify(buildId)};`,
      "export const Publisher = createPublisher({ config, custom, css, redirects, buildId });",
      "export default createWorker({ buildId });",
      "",
    ].join("\n");

    const entryPath = join(buildDir, "entry.mjs");
    await writeFile(entryPath, entrySource, "utf8");

    await build({
      entryPoints: [entryPath],
      outfile: join(bundleDir, "index.js"),
      bundle: true,
      format: "esm",
      platform: "neutral",
      mainFields: ["module", "main"],
      conditions: ["workerd", "worker", "browser", "module", "import"],
      external: ["cloudflare:workers"],
      loader: {
        ".css": "text",
        ".json": "json",
        ".txt": "text",
      },
      minify: false,
      logLevel: "silent",
    });

    return { buildDir, outputRoot, bundleDir, workerConfig, buildId, cleanup };
  } catch (error) {
    await cleanup().catch(() => {});
    throw error;
  }
}
