import { copyFile, mkdir, mkdtemp, readdir, rename, rm, writeFile } from "node:fs/promises";
import { fetchFeed } from "./feed.js";
import { pages } from "./site.js";

async function generate(url) {
  const show = await fetchFeed(url);
  const work = await mkdtemp(".rssspool-");
  const next = `${work}/site`;
  const previous = `${work}/previous`;
  try {
    await mkdir(`${next}/episodes`, { recursive: true });
    await copyFile(new URL("./style.css", import.meta.url), `${next}/style.css`);
    for (const page of pages(show)) {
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
    console.log(`${show.title}（${show.episodes.length} 件）: dist/index.html`);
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
