import { DurableObject } from "cloudflare:workers";
import { fetchFeed } from "./feed.js";
import { pages } from "./site.js";
import css from "./style.css";

export class Publisher extends DurableObject {
  publishing = false;

  async publish() {
    if (this.publishing) return 409;
    this.publishing = true;
    try {
      const show = await fetchFeed(this.env.RSS_URL);
      const version = crypto.randomUUID();
      const bucket = this.env.SITE;
      for (const { path, content } of pages(show)) {
        await bucket.put(`${version}/${path}`, content);
      }
      await bucket.put(`${version}/style.css`, css);
      await bucket.put("current", version);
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
    if (status === 200) return reply(200, "公開しました。");
  } catch {
    console.error(JSON.stringify({ event: "publisher_rpc_failed" }));
  }
  return reply(502, "公開に失敗しました。");
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/publish" && request.method === "POST") return publish(request, env);
    if (request.method === "GET" || request.method === "HEAD") return serve(request, env.SITE, pathname);
    return reply(404, "Not Found");
  },
};
