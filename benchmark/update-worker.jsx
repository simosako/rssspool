import { DurableObject } from "cloudflare:workers";
import { feed } from "./fixtures.js";
import { parseFeed } from "./parse-feed.js";

const scenarios = ["initial", "unchanged", "addition", "description", "shrink", "css"];

function inputFor(scenario) {
  const expanded = ["addition", "description", "shrink", "css"].includes(scenario);
  let xml = feed(expanded ? 101 : 100);
  if (["description", "shrink", "css"].includes(scenario)) {
    xml = xml.replace("Synthetic description 7", "Revised description 7");
  }
  if (["shrink", "css"].includes(scenario)) {
    xml = xml.replace(/<item><guid>episode-00000<\/guid>.*?<\/item>/, "");
  }
  return xml;
}

function page(run, body) {
  return `<!doctype html>${String(<html><head><link rel="stylesheet" href={`/site/${run}/style.css`} /></head><body>{body}</body></html>)}`;
}

export class UpdateBenchmark extends DurableObject {
  async sync(run, scenario) {
    if (!scenarios.includes(scenario)) throw new Error("Invalid scenario");
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS episode (guid TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL, audio TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const input = parseFeed(inputFor(scenario));
    const previous = sql.exec("SELECT guid, title, description, audio FROM episode ORDER BY guid").toArray();
    const previousById = new Map(previous.map((episode) => [episode.guid, episode]));
    const writes = [];
    const put = async (path, value) => {
      await this.env.SITE.put(`${run}/${path}`, value);
      writes.push(path);
    };
    let added = false;
    for (const episode of input) {
      const old = previousById.get(episode.guid);
      if (old && old.title === episode.title && old.description === episode.description && old.audio === episode.audioUrl) continue;
      if (!old) added = true;
      const html = page(run, <main><h1>{episode.title}</h1><p>{episode.description}</p><audio controls src={episode.audioUrl} /></main>);
      await put(`episodes/${episode.guid}/index.html`, html);
      sql.exec("INSERT OR REPLACE INTO episode VALUES (?, ?, ?, ?)", episode.guid, episode.title, episode.description, episode.audioUrl);
    }
    const all = sql.exec("SELECT guid, title FROM episode ORDER BY guid").toArray();
    if (previous.length === 0) await put("index.html", page(run, <main><a href={`/site/${run}/episodes/`}>Episodes</a></main>));
    if (added) {
      await put("episodes/index.html", page(run, <main><ul>{all.map((item) => <li><a href={`/site/${run}/episodes/${item.guid}/`}>{item.title}</a></li>)}</ul></main>));
    }
    const css = scenario === "css" ? "body{color:rebeccapurple}" : "body{color:black}";
    const oldCss = sql.exec("SELECT value FROM setting WHERE key = ?", "css").toArray()[0]?.value;
    if (oldCss !== css) {
      await put("style.css", css);
      sql.exec("INSERT OR REPLACE INTO setting VALUES (?, ?)", "css", css);
    }
    return { scenario, inputCount: input.length, retainedCount: all.length, retainedFirst: all.some((item) => item.guid === "episode-00000"), writes };
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const site = /^\/site\/([a-z0-9-]{1,64})\/(.*)$/.exec(url.pathname);
    const run = site ? site[1] : url.searchParams.get("run");
    if (!run || !/^[a-z0-9-]{1,64}$/.test(run)) return new Response("Invalid run", { status: 400 });
    if (url.pathname === "/sync" && request.method === "POST") {
      const scenario = url.searchParams.get("scenario");
      if (!scenarios.includes(scenario)) return new Response("Invalid scenario", { status: 400 });
      return Response.json(await env.UPDATE.getByName(run).sync(run, scenario));
    }
    if (site) {
      const path = !site[2] || site[2].endsWith("/") ? `${site[2]}index.html` : site[2];
      const object = await env.SITE.get(`${run}/${path}`);
      const type = path.endsWith(".css") ? "text/css" : "text/html; charset=utf-8";
      return object ? new Response(object.body, { headers: { "content-type": type } }) : new Response("Not found", { status: 404 });
    }
    return new Response("Not found", { status: 404 });
  },
};
