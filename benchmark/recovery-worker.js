import { DurableObject } from "cloudflare:workers";

const paths = ["style.css", "index.html", "episodes/index.html", "episodes/episode-00000/index.html"];

function content(run, version, path) {
  if (path === "style.css") return `body{--version:${version};color:${version === "old" ? "black" : "purple"}}`;
  return `<!doctype html><html><head><link rel="stylesheet" href="/site/${run}/v/${version}/style.css"></head><body data-version="${version}">${path}</body></html>`;
}

export class RecoveryBenchmark extends DurableObject {
  async start(run, version, failFetch) {
    const response = failFetch ? new Response("Synthetic RSS failure", { status: 503 }) : new Response("<rss>synthetic</rss>");
    if (!response.ok) return { started: false, status: response.status };
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS pending (position INTEGER PRIMARY KEY, version TEXT NOT NULL, path TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0)");
    sql.exec("CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    sql.exec("INSERT OR REPLACE INTO metadata VALUES (?, ?)", "run", run);
    sql.exec("INSERT OR REPLACE INTO metadata VALUES (?, ?)", "pending-published", "0");
    sql.exec("DELETE FROM pending");
    for (const [position, path] of paths.entries()) {
      sql.exec("INSERT INTO pending (position, version, path) VALUES (?, ?, ?)", position, version, path);
    }
    return { started: true, version, total: paths.length };
  }

  async step(run, failAfterWrite) {
    const sql = this.ctx.storage.sql;
    const item = sql.exec("SELECT position, version, path FROM pending WHERE done = 0 ORDER BY position LIMIT 1").toArray()[0];
    if (!item) return { done: true };
    await this.env.SITE.put(`${run}/versions/${item.version}/${item.path}`, content(run, item.version, item.path));
    if (failAfterWrite) return { interrupted: true, path: item.path };
    sql.exec("UPDATE pending SET done = 1 WHERE position = ?", item.position);
    const remaining = sql.exec("SELECT COUNT(*) AS count FROM pending WHERE done = 0").toArray()[0].count;
    return { done: false, path: item.path, remaining };
  }

  async publish(run) {
    const sql = this.ctx.storage.sql;
    const pending = sql.exec("SELECT version, done FROM pending ORDER BY position").toArray();
    if (pending.length !== paths.length || pending.some((item) => item.done !== 1)) return { published: false };
    const version = pending[0].version;
    const published = sql.exec("SELECT value FROM metadata WHERE key = ?", "pending-published").toArray()[0]?.value;
    if (published !== "1") {
      await this.env.SITE.put(`${run}/current.json`, JSON.stringify({ version }));
      sql.exec("INSERT OR REPLACE INTO metadata VALUES (?, ?)", "pending-published", "1");
    }
    return { published: true, version };
  }

  async schedule() {
    await this.ctx.storage.setAlarm(Date.now() + 5_000);
  }

  async stopAlarm() {
    await this.ctx.storage.deleteAlarm();
  }

  async status() {
    const rows = this.ctx.storage.sql.exec("SELECT position, path, done FROM pending ORDER BY position").toArray();
    const rssStatus = this.ctx.storage.sql.exec("SELECT value FROM metadata WHERE key = ?", "rss-status").toArray()[0]?.value ?? null;
    return { rows, rssStatus, alarmScheduled: (await this.ctx.storage.getAlarm()) !== null };
  }

  async cron() {
    const response = new Response(null, { status: 304 });
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO metadata VALUES (?, ?)", "rss-status", String(response.status));
    return await this.resume();
  }

  async resume() {
    const run = this.ctx.storage.sql.exec("SELECT value FROM metadata WHERE key = ?", "run").toArray()[0]?.value;
    if (!run) return { resumed: false };
    const item = await this.step(run, false);
    if (item.done || item.remaining === 0) {
      await this.publish(run);
      return { resumed: true, completed: true };
    }
    await this.schedule();
    return { resumed: true, completed: false };
  }

  async alarm() {
    await this.resume();
  }
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(env.RECOVERY.getByName("cron-recovery").cron());
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    const site = /^\/site\/([a-z0-9-]{1,64})\/(.*)$/.exec(url.pathname);
    const run = site ? site[1] : url.searchParams.get("run");
    if (!run || !/^[a-z0-9-]{1,64}$/.test(run)) return new Response("Invalid run", { status: 400 });
    if (request.method === "POST") {
      const object = env.RECOVERY.getByName(run);
      if (url.pathname === "/start") {
        const version = url.searchParams.get("version");
        if (!["old", "new"].includes(version)) return new Response("Invalid version", { status: 400 });
        return Response.json(await object.start(run, version, url.searchParams.get("fail") === "fetch"));
      }
      if (url.pathname === "/step") return Response.json(await object.step(run, url.searchParams.get("fail") === "after-write"));
      if (url.pathname === "/publish") return Response.json(await object.publish(run));
      if (url.pathname === "/schedule") {
        await object.schedule();
        return Response.json({ scheduled: true });
      }
      if (url.pathname === "/stop-alarm") {
        await object.stopAlarm();
        return Response.json({ stopped: true });
      }
      if (url.pathname === "/status") return Response.json(await object.status());
    }
    if (site) {
      let path = site[2];
      let version;
      const direct = /^v\/(old|new)\/(.*)$/.exec(path);
      if (direct) {
        version = direct[1];
        path = direct[2];
      } else {
        const current = await env.SITE.get(`${run}/current.json`);
        if (!current) return new Response("Not found", { status: 404 });
        version = (await current.json()).version;
      }
      if (!path || path.endsWith("/")) path += "index.html";
      const object = await env.SITE.get(`${run}/versions/${version}/${path}`);
      const type = path.endsWith(".css") ? "text/css" : "text/html; charset=utf-8";
      return object ? new Response(object.body, { headers: { "content-type": type } }) : new Response("Not found", { status: 404 });
    }
    return new Response("Not found", { status: 404 });
  },
};
