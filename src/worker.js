import { DurableObject } from "cloudflare:workers";
import { requestFeed, mergeEpisodes } from "./feed.js";
import { appearance, pages } from "./site.js";
import css from "./style.css";
import config from "../rssspool.json";
import custom from "../custom.css";

export class Publisher extends DurableObject {
  publishing = false;
  config = config;
  custom = custom;

  constructor(ctx, env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS episodes (id TEXT PRIMARY KEY, data TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS feed (id INTEGER PRIMARY KEY, data TEXT NOT NULL, validators TEXT NOT NULL, pending INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS published_style (id INTEGER PRIMARY KEY, hash BLOB NOT NULL)");
  }

  async #sync(force, styleHash) {
    const storage = this.ctx.storage;
    const sql = storage.sql;
    const previous = sql.exec("SELECT * FROM feed WHERE id = 1").toArray()[0];
    const styleChanged = !sql.exec("SELECT 1 FROM published_style WHERE id = 1 AND hash = ?", styleHash).toArray().length;
    const validators = previous && JSON.parse(previous.validators);
    const url = this.env.RSS_URL;
    const result = await requestFeed(url, !force && validators?.url === url ? validators : undefined);
    if (!result && !previous.pending && !styleChanged) return null;

    const saved = new Map(sql.exec("SELECT id, data FROM episodes").toArray().map(row => [row.id, row.data]));
    const archive = previous ? JSON.parse(previous.data) : { order: [] };
    const history = archive.order.map(id => JSON.parse(saved.get(id)));
    if (!result) return { ...archive.info, episodes: history };

    const { episodes, ...info } = result.show;
    const merged = mergeEpisodes(episodes, history);
    const data = JSON.stringify({ info, order: merged.map(({ id }) => id) });
    const checks = JSON.stringify(result.validators);
    let pending = force || styleChanged || previous?.pending || previous?.data !== data;
    storage.transactionSync(() => {
      for (const episode of episodes) {
        const value = JSON.stringify(episode);
        if (saved.get(episode.id) !== value) {
          pending = true;
          sql.exec("INSERT OR REPLACE INTO episodes VALUES (?, ?)", episode.id, value);
        }
      }
      if (pending || checks !== previous.validators) {
        sql.exec("INSERT OR REPLACE INTO feed VALUES (1, ?, ?, ?)", data, checks, Number(pending));
      }
    });
    return pending ? { ...info, episodes: merged } : null;
  }

  async publish(force = true) {
    if (this.publishing) return 409;
    this.publishing = true;
    try {
      let theme;
      try {
        theme = appearance(this.config, css, this.custom);
      } catch (error) {
        console.error(JSON.stringify({ event: "invalid_site_settings", message: error.message }));
        return 422;
      }
      const hash = await digest(JSON.stringify(theme));
      const show = await this.#sync(force, hash);
      if (!show) return 204;
      const version = crypto.randomUUID();
      const bucket = this.env.SITE;
      for (const { path, content } of pages(show, theme)) {
        await bucket.put(`${version}/${path}`, content);
      }
      await bucket.put(`${version}/style.css`, theme.css);
      await bucket.put("current", version);
      const storage = this.ctx.storage;
      storage.transactionSync(() => {
        storage.sql.exec("INSERT OR REPLACE INTO published_style VALUES (1, ?)", hash);
        storage.sql.exec("UPDATE feed SET pending = 0 WHERE id = 1");
      });
      return 200;
    } catch {
      return 502;
    } finally {
      this.publishing = false;
    }
  }
}

function digest(value) {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
}

function reply(status, body) {
  return new Response(body, { status, headers: { "cache-control": "no-store" } });
}

async function serve(request, bucket, pathname) {
  const path = pathname === "/" ? "index.html" : pathname.slice(1);
  if (path !== "index.html" && path !== "style.css" && !/^episodes\/[a-f0-9]{32}\.html$/.test(path)) {
    return reply(404, "Not Found");
  }
  const current = await bucket.get("current");
  if (!current) return reply(404, "Not Found");
  const file = await bucket.get(`${await current.text()}/${path}`);
  if (!file) return reply(404, "Not Found");
  return new Response(request.method === "HEAD" ? null : file.body, {
    headers: {
      "content-type": path === "style.css" ? "text/css; charset=utf-8" : "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

async function publish(request, env) {
  if (!env.PUBLISH_TOKEN) return reply(503, "公開用トークンが未設定です。");
  const supplied = await digest(request.headers.get("authorization") ?? "");
  const expected = await digest(`Bearer ${env.PUBLISH_TOKEN}`);
  if (!crypto.subtle.timingSafeEqual(supplied, expected)) return reply(401, "認証に失敗しました。");
  try {
    const status = await env.PUBLISHER.getByName("show").publish();
    if (status === 409) return reply(409, "公開処理中です。");
    if (status === 422) return reply(422, "rssspool.json の設定が不正です。Worker のログを確認してください。");
    if (status === 200) return reply(200, "公開しました。");
  } catch {
    console.error(JSON.stringify({ event: "publisher_rpc_failed" }));
  }
  return reply(502, "公開に失敗しました。");
}

export default {
  async scheduled(controller, env) {
    try {
      const status = await env.PUBLISHER.getByName("show").publish(false);
      if (status === 200 || status === 204 || status === 409) return;
    } catch {
      console.error(JSON.stringify({ event: "publisher_rpc_failed" }));
    }
    throw new Error("scheduled_publication_failed");
  },

  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/publish" && request.method === "POST") return publish(request, env);
    if (request.method === "GET" || request.method === "HEAD") return serve(request, env.SITE, pathname);
    return reply(404, "Not Found");
  },
};
