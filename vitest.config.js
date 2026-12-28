import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.site.jsonc" } })],
  test: { include: ["workers/*.workers.js"], restoreMocks: true },
});
