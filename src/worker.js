import { DurableObject } from "cloudflare:workers";
import { requestFeed, mergeEpisodes } from "./feed.js";
import { appearance, episodePage, indexPage } from "./site.js";
import css from "./style.css";
import config from "../rssspool.json";
import custom from "../custom.css";

const batchSize = 20;

function logPublication(event, job, stage, extra = {}) {
  const { version, position, total } = job ?? {};
  const message = JSON.stringify({ event, version, stage, position, total, ...extra });
  if (event === "publication_failed" || event === "invalid_site_settings") console.error(message);
  else console.log(message);
}

export class Publisher extends DurableObject {
  publishing = false;
  config = config;
  custom = custom;
  format = 1;
  url = this.env.RSS_URL;

  constructor(ctx, env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS episodes (id TEXT PRIMARY KEY, data TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS feed (id INTEGER PRIMARY KEY, data TEXT NOT NULL, validators TEXT NOT NULL, pending INTEGER NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS published_style (id INTEGER PRIMARY KEY, hash BLOB NOT NULL)");
    sql.exec(`CREATE TABLE IF NOT EXISTS publication (
      id INTEGER PRIMARY KEY, version TEXT NOT NULL, phase TEXT NOT NULL,
      position INTEGER NOT NULL, total INTEGER NOT NULL, hash BLOB NOT NULL,
      format INTEGER NOT NULL, url TEXT NOT NULL)`);
  }

  #start(total, hash) {
    return this.ctx.storage.sql.exec(
      "INSERT OR REPLACE INTO publication VALUES (1, ?, 'index', 0, ?, ?, ?, ?) RETURNING *",
      crypto.randomUUID(), total, hash, this.format, this.url
    ).one();
  }

  async #sync(force, styleHash) {
    const storage = this.ctx.storage;
    const sql = storage.sql;
    const previous = sql.exec("SELECT * FROM feed WHERE id = 1").toArray()[0];
    const styleChanged = !sql.exec("SELECT 1 FROM published_style WHERE id = 1 AND hash = ?", styleHash).toArray().length;
    const validators = previous && JSON.parse(previous.validators);
    const url = this.url;
    const result = await requestFeed(url, !force && validators?.url === url ? validators : undefined);
    if (!result && !previous.pending && !styleChanged) return null;

    const saved = new Map(sql.exec("SELECT id, data FROM episodes").toArray().map(row => [row.id, row.data]));
    const archive = previous ? JSON.parse(previous.data) : { order: [] };
    const history = archive.order.map(id => JSON.parse(saved.get(id)));
    if (!result) {
      const job = storage.transactionSync(() => {
        sql.exec("UPDATE feed SET pending = 1 WHERE id = 1");
        return this.#start(history.length, styleHash);
      });
      return { job, show: { ...archive.info, episodes: history } };
    }

    const { episodes, ...info } = result.show;
    const merged = mergeEpisodes(episodes, history);
    const data = JSON.stringify({ info, order: merged.map(({ id }) => id) });
    const checks = JSON.stringify(result.validators);
    let pending = force || styleChanged || previous?.pending || previous?.data !== data;
    return storage.transactionSync(() => {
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
      if (!pending) return null;
      return { job: this.#start(merged.length, styleHash), show: { ...info, episodes: merged } };
    });
  }

  #finish(job) {
    const storage = this.ctx.storage;
    storage.transactionSync(() => {
      storage.sql.exec("INSERT OR REPLACE INTO published_style VALUES (1, ?)", job.hash);
      storage.sql.exec("UPDATE feed SET pending = 0 WHERE id = 1");
      storage.sql.exec("DELETE FROM publication");
    });
    logPublication("publication_completed", job, "complete");
    return 200;
  }

  async #save(job, show, theme) {
    const sql = this.ctx.storage.sql;
    const { version } = job;
    const bucket = this.env.SITE;
    const { info, order } = JSON.parse(sql.exec("SELECT data FROM feed WHERE id = 1").one().data);
    const readEpisode = id => JSON.parse(sql.exec("SELECT data FROM episodes WHERE id = ?", id).one().data);
    if (job.phase === "index") {
      show ??= { ...info, episodes: order.map(readEpisode) };
      const index = indexPage(show, theme);
      await bucket.put(`${version}/${index.path}`, index.content);
      job.phase = "css";
      await bucket.put(`${version}/style.css`, theme.css);
      sql.exec("UPDATE publication SET phase = 'episodes'");
      job.phase = "episodes";
    }
    const end = Math.min(job.position + batchSize, job.total);
    for (let i = job.position; i < end; i++) {
      const episode = show ? show.episodes[i] : readEpisode(order[i]);
      const page = episodePage(info, episode, theme);
      await bucket.put(`${version}/${page.path}`, page.content);
    }
    job.position = end;
    job.phase = end === job.total ? "switch" : "episodes";
    sql.exec("UPDATE publication SET position = ?, phase = ?", end, job.phase);
  }

  publish(force = true) {
    return this.#run(force ? "manual" : "cron");
  }

  async alarm() {
    await this.#run("alarm");
  }

  async #run(trigger) {
    if (this.publishing) return 409;
    this.publishing = true;
    let job;
    let stage = "load";
    try {
      const storage = this.ctx.storage;
      const sql = storage.sql;
      job = sql.exec("SELECT * FROM publication").toArray()[0];
      if (!job && trigger === "alarm") return 204;
      if (trigger !== "alarm" && await storage.getAlarm() !== null) await storage.deleteAlarm();
      stage = "current_read";
      if (job?.phase === "switch") {
        const current = await this.env.SITE.get("current");
        if (await current?.text() === job.version) return this.#finish(job);
      }
      let theme;
      try {
        theme = appearance(this.config, css, this.custom);
      } catch (error) {
        const field = error.message.includes("未知の項目") ? "unknown" : error.message;
        logPublication("invalid_site_settings", job, "settings", { field });
        return 422;
      }
      const hash = await digest(JSON.stringify(theme));
      let show;
      stage = "sync";
      const previous = job;
      if (!job || job.url !== this.url || job.phase === "obsolete") {
        if (job) sql.exec("UPDATE publication SET phase = 'obsolete'");
        const synced = await this.#sync(trigger === "manual" || !!job, hash);
        if (!synced) return 204;
        ({ show, job } = synced);
      } else if (job.format !== this.format || !crypto.subtle.timingSafeEqual(job.hash, hash)) {
        job = this.#start(job.total, hash);
      }
      if (previous && previous.version !== job.version) {
        logPublication("publication_restarted", job, job.phase, {
          previous: previous.version,
          reason: previous.url !== this.url || previous.phase === "obsolete" ? "source"
            : previous.format !== this.format ? "format" : "appearance",
        });
      }
      stage = "save";
      if (job.phase !== "switch") {
        await this.#save(job, show, theme);
        if (job.phase !== "switch") {
          stage = "alarm";
          await storage.setAlarm(Date.now() + 1000);
          logPublication("publication_accepted", job, job.phase);
          return { status: 202, version: job.version };
        }
      }
      stage = "switch";
      await storage.sync();
      await this.env.SITE.put("current", job.version);
      return this.#finish(job);
    } catch {
      logPublication("publication_failed", job, stage === "save" ? job.phase : stage);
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
    if (status.status === 202) {
      return reply(202, `公開処理中です。公開サイトと Worker のログで完了を確認してください。照合用 ID: ${status.version}`);
    }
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
      if (status === 200 || status.status === 202 || status === 204 || status === 409) return;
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
