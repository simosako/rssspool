import recovery from "./recovery-worker.js";
import publication from "./publication-worker.jsx";
import update from "./update-worker.jsx";
export { RecoveryBenchmark } from "./recovery-worker.js";
export { PublicationBenchmark } from "./publication-worker.jsx";
export { UpdateBenchmark } from "./update-worker.jsx";

export default {
  async fetch(request, env) {
    if (!env.BENCHMARK_TOKEN) return new Response("Unavailable", { status: 503 });
    const encoder = new TextEncoder();
    const [provided, expected] = await Promise.all([
      crypto.subtle.digest("SHA-256", encoder.encode(request.headers.get("authorization") ?? "")),
      crypto.subtle.digest("SHA-256", encoder.encode(`Bearer ${env.BENCHMARK_TOKEN}`)),
    ]);
    if (!crypto.subtle.timingSafeEqual(provided, expected)) return new Response("Unauthorized", { status: 401 });
    const url = new URL(request.url);
    const publicationRun = url.searchParams.get("run")?.startsWith("pub-") || url.pathname.startsWith("/site/pub-");
    const updateRun = url.searchParams.get("run")?.startsWith("upd-") || url.pathname.startsWith("/site/upd-");
    const response = publicationRun ? await publication.fetch(request, env) : updateRun ? await update.fetch(request, env) : await recovery.fetch(request, env);
    const headers = new Headers(response.headers);
    headers.set("cache-control", "no-store");
    return new Response(response.body, { status: response.status, headers });
  },

  async scheduled(controller, env, ctx) {
    await recovery.scheduled(controller, env, ctx);
  },
};
