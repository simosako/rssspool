import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hasAuthorityAt } from "./description.js";
import { fetchFeed } from "./feed.js";
import { AppError } from "./i18n.js";
import { assignEpisodePaths, generatedRedirectPaths, parseRedirectsText, validateRedirects } from "./naming.js";
import { appearance, pages, visibleEpisodes } from "./site.js";
export function validateRssUrl(value) {
  if (typeof value !== "string" || !value) {
    throw new AppError("generate_invalid_rss_url");
  }
  if (/[\s\\\p{Cc}]/u.test(value) || !/^https?:\/\/[^/?#]/i.test(value)) {
    throw new AppError("generate_invalid_rss_url");
  }
  if (hasAuthorityAt(value)) {
    throw new AppError("generate_rss_credentials");
  }
  if (!URL.canParse(value)) {
    throw new AppError("generate_invalid_rss_url");
  }
  const url = new URL(value);
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || !url.hostname) {
    throw new AppError("generate_invalid_rss_url");
  }
  return url.href;
}

async function readProjectFile(filePath, label) {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new AppError("generate_file_not_found", { label });
    }
    throw error;
  }
}

async function readOptionalProjectFile(filePath) {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return "";
    throw error;
  }
}

async function inspectOutputDirectory(distDir) {
  let stats;
  try {
    stats = await lstat(distDir);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new AppError("generate_dist_not_directory");
  }
  const entries = await readdir(distDir);
  if (entries.length && !entries.includes(".rssspool")) {
    throw new AppError("generate_dist_unmanaged");
  }
  return entries;
}

async function inspectCsvDirectory(csvDir) {
  let stats;
  try {
    stats = await lstat(csvDir);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw new AppError("csv_not_directory");
  }
  const entries = await readdir(csvDir);
  if (!entries.length) return entries;
  if (entries.some(name => name !== "episodes.csv" && name !== ".generated")) {
    throw new AppError("csv_unmanaged");
  }
  for (const name of entries) {
    const file = await lstat(join(csvDir, name));
    if (file.isSymbolicLink()) throw new AppError("csv_symlink");
    if (!file.isFile()) throw new AppError("csv_unmanaged");
  }
  if (entries.includes("episodes.csv")) {
    if (!entries.includes(".generated")) throw new AppError("csv_unmanaged");
    const expected = await readFile(join(csvDir, ".generated"), "utf8");
    const actual = csvDigest(await readFile(join(csvDir, "episodes.csv")));
    if (expected !== actual) throw new AppError("csv_unmanaged");
  }
  return entries;
}

function csvDigest(content) {
  return createHash("sha256").update(content).digest("hex");
}

function csvField(value) {
  let field = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(field)) field = `'${field}`;
  if (/[",\r\n]/.test(field)) field = `"${field.replaceAll('"', '""')}"`;
  return field;
}

function csvRows(show) {
  return show.episodes.map((episode) =>
    [
      episode.title,
      episode.date,
      `id:${episode.key}`,
      episode.path,
    ].map(csvField).join(",")
  );
}

function buildCsv(show) {
  const header = "title,pubDate,hiddenKey,path";
  return `${[header, ...csvRows(show)].join("\n")}\n`;
}

export async function loadSiteInputs(cwd = process.cwd()) {
  const [configRaw, baseCss, customCss, redirectsText] = await Promise.all([
    readProjectFile(join(cwd, "rssspool.json"), "rssspool.json"),
    readFile(new URL("./style.css", import.meta.url), "utf8"),
    readProjectFile(join(cwd, "custom.css"), "custom.css"),
    readOptionalProjectFile(join(cwd, "redirects.txt")),
  ]);
  let rawConfig;
  try {
    rawConfig = JSON.parse(configRaw);
  } catch {
    throw new AppError("generate_invalid_json", { label: "rssspool.json" });
  }
  const theme = appearance(rawConfig, baseCss, customCss);
  const redirectRules = parseRedirectsText(redirectsText);
  validateRedirects(redirectRules, new Set());
  return { rawConfig, baseCss, customCss, redirectsText, redirectRules, theme };
}

export async function generateSite(url, { cwd = process.cwd() } = {}) {
  const feedUrl = validateRssUrl(url);
  const { theme, redirectRules } = await loadSiteInputs(cwd);
  const distDir = join(cwd, "dist");
  await inspectOutputDirectory(distDir);
  const csvDir = join(cwd, ".rssspool");
  await inspectCsvDirectory(csvDir);
  const csvPath = join(csvDir, "episodes.csv");
  const show = await fetchFeed(feedUrl);
  await assignEpisodePaths(show.episodes, theme.episodeUrlPattern);
  validateRedirects(redirectRules, generatedRedirectPaths(show.episodes));
  const csvContent = buildCsv(show);
  const work = await mkdtemp(join(cwd, ".rssspool-"));
  const next = join(work, "site");
  const previous = join(work, "previous");
  const nextCsv = join(work, "csv");
  const oldCsv = join(work, "previous-csv");
  try {
    await mkdir(nextCsv);
    await writeFile(join(nextCsv, "episodes.csv"), csvContent);
    await writeFile(join(nextCsv, ".generated"), csvDigest(csvContent));
    await mkdir(join(next), { recursive: true });
    await writeFile(join(next, "style.css"), theme.css);
    for (const page of pages(show, theme)) {
      await mkdir(join(next, dirname(page.path)), { recursive: true });
      await writeFile(join(next, page.path), page.content);
    }
    await writeFile(join(next, ".rssspool"), "");
    const existing = await inspectOutputDirectory(distDir);
    const existingCsv = await inspectCsvDirectory(csvDir);
    const moves = [];
    if (existing) moves.push([distDir, previous]);
    if (existingCsv) moves.push([csvDir, oldCsv]);
    moves.push([nextCsv, csvDir], [next, distDir]);
    const completed = [];
    try {
      for (const [from, to] of moves) {
        await rename(from, to);
        completed.push([to, from]);
      }
    } catch (error) {
      for (const [from, to] of completed.reverse()) await rename(from, to).catch(() => {});
      throw error;
    }
    await rm(previous, { recursive: true, force: true });
    await rm(oldCsv, { recursive: true, force: true });
    const visible = visibleEpisodes(show.episodes, theme.hiddenEpisodes);
    return {
      title: theme.title ?? show.title,
      episodeCount: visible.length,
      outputPath: join(distDir, "index.html"),
      csvPath,
    };
  } finally {
    await rm(nextCsv, { recursive: true, force: true });
    await rm(next, { recursive: true, force: true });
    if (!(await readdir(work)).length) await rm(work, { recursive: true });
  }
}

function isDirectRun(metaUrl) {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}

if (isDirectRun(import.meta.url)) {
  try {
    const result = await generateSite(process.argv[2]);
    console.log(`${result.title}（${result.episodeCount} 件）: dist/index.html`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
