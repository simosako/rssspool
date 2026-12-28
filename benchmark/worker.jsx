import { DurableObject } from "cloudflare:workers";

export class Benchmark extends DurableObject {
  async render() {
    return String(
      <html lang="ja">
        <head><title>RssSpool feasibility</title></head>
        <body><h1>RssSpool feasibility</h1></body>
      </html>
    );
  }
}

export default {
  async fetch(request, env) {
    const html = await env.BENCHMARK.getByName("local").render();
    return new Response(`<!doctype html>${html}`, {
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  },
};
