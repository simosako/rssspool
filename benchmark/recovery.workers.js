import { env } from "cloudflare:workers";
import { createExecutionContext, createScheduledController, runDurableObjectAlarm, waitOnExecutionContext } from "cloudflare:test";
import { expect, it } from "vitest";
import worker from "./recovery-worker.js";
import remote from "./remote-worker.js";

it("fails closed without the secret or with invalid authorization", async () => {
  const request = new Request("https://example.invalid/start?run=test", { method: "POST" });
  expect((await remote.fetch(request, {})).status).toBe(503);
  expect((await remote.fetch(request, { BENCHMARK_TOKEN: "test-token" })).status).toBe(401);
  const authorized = new Request("https://example.invalid/unknown?run=test", { headers: { authorization: "Bearer test-token" } });
  const response = await remote.fetch(authorized, { BENCHMARK_TOKEN: "test-token" });
  expect(response.status).toBe(404);
  expect(response.headers.get("cache-control")).toBe("no-store");
});

it("resumes interrupted work via cron and alarms when the feed is unchanged", async () => {
  const run = "cron-recovery";
  const object = env.RECOVERY.getByName(run);
  await object.start(run, "old", false);
  for (let i = 0; i < 4; i++) await object.step(run, false);
  expect(await object.publish(run)).toEqual({ published: true, version: "old" });

  await object.start(run, "new", false);
  expect(await object.step(run, true)).toEqual({ interrupted: true, path: "style.css" });
  await object.schedule();
  expect((await object.status()).alarmScheduled).toBe(true);
  await object.stopAlarm();
  expect((await object.status()).alarmScheduled).toBe(false);
  expect((await object.status()).rows.every((row) => row.done === 0)).toBe(true);

  const context = createExecutionContext();
  await worker.scheduled(createScheduledController(), env, context);
  await waitOnExecutionContext(context);
  const afterCron = await object.status();
  expect(afterCron.rssStatus).toBe("304");
  expect(afterCron.rows.map((row) => row.done)).toEqual([1, 0, 0, 0]);
  expect(afterCron.alarmScheduled).toBe(true);
  expect(await (await env.SITE.get(`${run}/current.json`)).json()).toEqual({ version: "old" });

  for (let i = 0; i < 3; i++) expect(await runDurableObjectAlarm(object)).toBe(true);
  const final = await object.status();
  expect(final.rows.map((row) => row.done)).toEqual([1, 1, 1, 1]);
  expect(final.alarmScheduled).toBe(false);
  expect(await (await env.SITE.get(`${run}/current.json`)).json()).toEqual({ version: "new" });
  const objects = await env.SITE.list({ prefix: `${run}/versions/new/` });
  expect(objects.objects.map((item) => item.key).sort()).toEqual([
    `${run}/versions/new/episodes/episode-00000/index.html`,
    `${run}/versions/new/episodes/index.html`,
    `${run}/versions/new/index.html`,
    `${run}/versions/new/style.css`,
  ]);
});
