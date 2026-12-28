import { DurableObject } from "cloudflare:workers";
import { feed, image } from "./fixtures.js";
import { parseFeed } from "./parse-feed.js";

function document(body) {
  return `<!doctype html>${String(<html lang="ja"><head><meta charSet="utf-8" /><title>Synthetic podcast</title></head><body>{body}</body></html>)}`;
}

export class PublicationBenchmark extends DurableObject {
  async renderAll(run, count) {
    const initialization = await this.initialize(count);
    const batches = [];
    let nextOffset = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (nextOffset < count) {
        const offset = nextOffset;
        nextOffset += 20;
        batches.push(await this.renderBatch(run, offset, 20));
      }
    }));
    return {
      initialization,
      batches: batches.length,
      episodes: batches.reduce((sum, batch) => sum + batch.episodes, 0),
      puts: batches.reduce((sum, batch) => sum + batch.puts, 0),
    };
  }

  async initialize(count) {
    const xml = feed(count);
    const parseStart = performance.now();
    const episodes = parseFeed(xml);
    const parseMs = performance.now() - parseStart;
    const saveStart = performance.now();
    const sql = this.ctx.storage.sql;
    let rowsRead = 0;
    let rowsWritten = 0;
    const execute = (query, ...bindings) => {
      const cursor = sql.exec(query, ...bindings);
      const rows = cursor.toArray();
      rowsRead += cursor.rowsRead;
      rowsWritten += cursor.rowsWritten;
      return rows;
    };
    execute("CREATE TABLE IF NOT EXISTS episode (guid TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL, audio_url TEXT NOT NULL, image_url TEXT NOT NULL)");
    execute("DELETE FROM episode");
    for (const episode of episodes) {
      execute("INSERT INTO episode VALUES (?, ?, ?, ?, ?)", episode.guid, episode.title, episode.description, episode.audioUrl, episode.imageUrl);
    }
    return {
      inputBytes: new TextEncoder().encode(xml).length,
      episodes: episodes.length,
      parseMs,
      saveMs: performance.now() - saveStart,
      rowsRead,
      rowsWritten,
      cpuMs: null,
      memoryBytes: null,
    };
  }

  async renderBatch(run, offset, limit) {
    const cursor = this.ctx.storage.sql.exec("SELECT guid, title, description, audio_url, image_url FROM episode ORDER BY guid LIMIT ? OFFSET ?", limit, offset);
    const episodes = cursor.toArray();
    let renderMs = 0;
    let writeMs = 0;
    let puts = 0;
    const put = async (path, contents) => {
      const start = performance.now();
      await this.env.SITE.put(`${run}/${path}`, contents);
      writeMs += performance.now() - start;
      puts++;
    };
    if (offset === 0) {
      const start = performance.now();
      const listCursor = this.ctx.storage.sql.exec("SELECT guid, title FROM episode ORDER BY guid");
      const allEpisodes = listCursor.toArray();
      const top = document(<main><h1>Synthetic podcast</h1><a href={`/site/${run}/episodes/`}>Episodes</a></main>);
      const listing = document(<main><h1>Episodes</h1><ul>{allEpisodes.map((episode) => <li><a href={`/site/${run}/episodes/${episode.guid}/`}>{episode.title}</a></li>)}</ul></main>);
      const sharedImage = image("/images/shared.svg");
      renderMs += performance.now() - start;
      await put("index.html", top);
      await put("episodes/index.html", listing);
      await put("images/shared.svg", sharedImage);
      return await this.writeEpisodes(run, episodes, { renderMs, writeMs, puts, rowsRead: cursor.rowsRead + listCursor.rowsRead, rowsWritten: cursor.rowsWritten + listCursor.rowsWritten });
    }
    return await this.writeEpisodes(run, episodes, { renderMs, writeMs, puts, rowsRead: cursor.rowsRead, rowsWritten: cursor.rowsWritten });
  }

  async writeEpisodes(run, episodes, stats) {
    for (const episode of episodes) {
      const start = performance.now();
      const imagePath = new URL(episode.image_url).pathname;
      const html = document(<main><h1>{episode.title}</h1><p>{episode.description}</p><img src={`/site/${run}${imagePath}`} /><audio controls src={episode.audio_url} /></main>);
      const picture = image(imagePath);
      stats.renderMs += performance.now() - start;
      const writeStart = performance.now();
      await this.env.SITE.put(`${run}/episodes/${episode.guid}/index.html`, html);
      stats.puts++;
      if (imagePath !== "/images/shared.svg") {
        await this.env.SITE.put(`${run}/${imagePath.slice(1)}`, picture);
        stats.puts++;
      }
      stats.writeMs += performance.now() - writeStart;
    }
    return { episodes: episodes.length, ...stats };
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const site = /^\/site\/([a-z0-9-]{1,64})\/(.*)$/.exec(url.pathname);
    const run = site ? site[1] : url.searchParams.get("run");
    if (!run || !/^[a-z0-9-]{1,64}$/.test(run)) return new Response("Invalid run", { status: 400 });
    const object = env.PUBLICATION.getByName(run);
    if (url.pathname === "/all" && request.method === "POST") {
      const count = Number(url.searchParams.get("count"));
      if (![100, 1000, 5000].includes(count)) return new Response("Invalid count", { status: 400 });
      return Response.json(await object.renderAll(run, count));
    }
    if (url.pathname === "/initialize" && request.method === "POST") {
      const count = Number(url.searchParams.get("count"));
      if (![100, 1000, 5000].includes(count)) return new Response("Invalid count", { status: 400 });
      return Response.json(await object.initialize(count));
    }
    if (url.pathname === "/batch" && request.method === "POST") {
      const offset = Number(url.searchParams.get("offset"));
      if (!Number.isInteger(offset) || offset < 0 || offset > 5000) return new Response("Invalid offset", { status: 400 });
      return Response.json(await object.renderBatch(run, offset, 20));
    }
    if (url.pathname === "/objects") {
      const options = { prefix: `${run}/` };
      const cursor = url.searchParams.get("cursor");
      if (cursor) options.cursor = cursor;
      const result = await env.SITE.list(options);
      return Response.json({ keys: result.objects.map((item) => item.key), truncated: result.truncated, cursor: result.truncated ? result.cursor : null });
    }
    if (site) {
      const path = site[2].endsWith("/") || !site[2] ? `${site[2]}index.html` : site[2];
      const key = `${run}/${path}`;
      const result = await env.SITE.get(key);
      const type = path.endsWith(".svg") ? "image/svg+xml" : "text/html; charset=utf-8";
      return result ? new Response(result.body, { headers: { "content-type": type } }) : new Response("Not found", { status: 404 });
    }
    return new Response("Not found", { status: 404 });
  },
};
