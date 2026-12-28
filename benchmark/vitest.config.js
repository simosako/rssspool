import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  oxc: { jsx: { runtime: "automatic", importSource: "hono/jsx" } },
  plugins: [cloudflareTest({ wrangler: { configPath: "./benchmark/wrangler.recovery.jsonc" } })],
  test: { include: ["benchmark/*.workers.js"] },
});
