import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { fetchFeed } from "./feed.js";
import { appearance, pages, visibleEpisodes } from "./site.js";

async function generate(url) {
  const [json, base, custom] = await Promise.all([
    readFile("rssspool.json", "utf8"),
    readFile(new URL("./style.css", import.meta.url), "utf8"),
    readFile("custom.css", "utf8"),
  ]);
  let config;
  try {
    config = JSON.parse(json);
  } catch {
    throw new Error("rssspool.json: JSON の書式を確認してください。");
  }
  const theme = appearance(config, base, custom);
  const show = await fetchFeed(url);
  const work = await mkdtemp(".rssspool-");
  const next = `${work}/site`;
  const previous = `${work}/previous`;
  try {
    await mkdir(`${next}/episodes`, { recursive: true });
    await writeFile(`${next}/style.css`, theme.css);
    for (const page of pages(show, theme)) {
      await writeFile(`${next}/${page.path}`, page.content);
    }
    await writeFile(`${next}/.rssspool`, "");
    const existing = await readdir("dist").catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (existing?.length && !existing.includes(".rssspool")) {
      throw new Error("既存の dist/ に生成元不明のファイルがあります。別の場所に移動してください。");
    }
    if (existing) await rename("dist", previous);
    try {
      await rename(next, "dist");
    } catch (error) {
      if (existing) await rename(previous, "dist");
      throw error;
    }
    await rm(previous, { recursive: true, force: true });
    const visible = visibleEpisodes(show.episodes, theme.hiddenEpisodes);
    console.log(`${theme.title ?? show.title}（${visible.length} 件）: dist/index.html`);
  } finally {
    await rm(next, { recursive: true, force: true });
    if (!(await readdir(work)).length) await rm(work, { recursive: true });
  }
}

try {
  await generate(process.argv[2]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
