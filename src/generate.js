import { realpathSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchFeed } from "./feed.js";
import { appearance, pages, visibleEpisodes } from "./site.js";

export function validateRssUrl(value) {
  if (typeof value !== "string" || !value) {
    throw new Error("Invalid RSS URL. Provide a public http:// or https:// URL.");
  }
  if (/[\s\\\p{Cc}]/u.test(value) || !/^https?:\/\/[^/?#]/i.test(value)) {
    throw new Error("Invalid RSS URL. Provide a public http:// or https:// URL.");
  }
  const afterScheme = value.slice(value.indexOf("://") + 3);
  const authorityEnd = afterScheme.search(/[/?#]/);
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  if (authority.includes("@")) {
    throw new Error("RSS URL must not include credentials.");
  }
  if (!URL.canParse(value)) {
    throw new Error("Invalid RSS URL. Provide a public http:// or https:// URL.");
  }
  const url = new URL(value);
  if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password || !url.hostname) {
    throw new Error("Invalid RSS URL. Provide a public http:// or https:// URL.");
  }
  return url.href;
}

async function readProjectFile(filePath, label) {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      throw new Error(`${label}: File not found.`);
    }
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
    throw new Error("Existing dist is not a managed directory. Move or remove it before generating.");
  }
  const entries = await readdir(distDir);
  if (entries.length && !entries.includes(".rssspool")) {
    throw new Error("Existing dist/ contains unmanaged files. Move or remove it before generating.");
  }
  return entries;
}

export async function generateSite(url, { cwd = process.cwd() } = {}) {
  const feedUrl = validateRssUrl(url);
  const [json, base, custom] = await Promise.all([
    readProjectFile(join(cwd, "rssspool.json"), "rssspool.json"),
    readFile(new URL("./style.css", import.meta.url), "utf8"),
    readProjectFile(join(cwd, "custom.css"), "custom.css"),
  ]);
  let config;
  try {
    config = JSON.parse(json);
  } catch {
    throw new Error("rssspool.json: Invalid JSON format.");
  }
  const theme = appearance(config, base, custom);
  const distDir = join(cwd, "dist");
  await inspectOutputDirectory(distDir);
  const show = await fetchFeed(feedUrl);
  const work = await mkdtemp(join(cwd, ".rssspool-"));
  const next = join(work, "site");
  const previous = join(work, "previous");
  try {
    await mkdir(join(next, "episodes"), { recursive: true });
    await writeFile(join(next, "style.css"), theme.css);
    for (const page of pages(show, theme)) {
      await writeFile(join(next, page.path), page.content);
    }
    await writeFile(join(next, ".rssspool"), "");
    const existing = await inspectOutputDirectory(distDir);
    if (existing) await rename(distDir, previous);
    try {
      await rename(next, distDir);
    } catch (error) {
      if (existing) await rename(previous, distDir);
      throw error;
    }
    await rm(previous, { recursive: true, force: true });
    const visible = visibleEpisodes(show.episodes, theme.hiddenEpisodes);
    return {
      title: theme.title ?? show.title,
      episodeCount: visible.length,
      outputPath: join(distDir, "index.html"),
    };
  } finally {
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
